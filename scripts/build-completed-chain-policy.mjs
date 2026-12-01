// Experimental rank-only interface. It cannot be loaded as a value model.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/completed-chain-policy-20261116'),dir=join(root,'policy-core');assert.ok(!existsSync(join(dir,'manifest.json')));mkdirSync(dir,{recursive:true});
const sha=x=>createHash('sha256').update(x).digest('hex');
const modelBytes=read(join(root,'model.json')),model=JSON.parse(modelBytes),metrics=JSON.parse(read(join(root,'metrics.json')));
assert.deepEqual(model.architecture,[4096,16,1]);assert.equal(model.featureVersion,3);assert.equal(model.outputUnit,'logit');assert.equal(model.currentScoreResidual,false);assert.equal(model.valueModelCompatible,false);
assert.equal(model.objective,'conditional-completed-chain-policy-v1');
const parentDir='outputs/opening-layer-diagnostic-20261115';const manifest=JSON.parse(read(join(parentDir,'build.json')));let source=read(join(parentDir,'cores/new-diagnostic.cpp'),'utf8');const parent=source;
assert.equal(sha(source),manifest.builds.find(b=>b.arm==='new').sourceSha256);
const vec=(v,n)=>{assert.equal(v.length,n);return v.map(x=>{assert.ok(Number.isFinite(x));return x.toExponential(8)+'f';}).join(',');};
assert.equal(model.w1.length,4096);
const weights=`static constexpr float VW1[4096][16]={${model.w1.map(r=>'{'+vec(r,16)+'}').join(',')}};\nstatic constexpr float VB1[16]={${vec(model.b1,16)}};\nstatic constexpr float VW2[16]={${vec(model.w2,16)}};\n`;
const a=source.indexOf('static constexpr float VW1['),b=source.indexOf('double offlineFuture(',a);assert.ok(a>0&&b>a);source=source.slice(0,a)+weights+source.slice(b);
const replace=(a,b)=>{assert.equal(source.split(a).length,2,a.slice(0,100));source=source.replace(a,b);};
replace('static vector<Action> diagActions;',`static vector<Action> diagActions;
static int policyAcceptedPools=0,policyRejectedPools=0,policyTerminalPools=0;
static constexpr bool policyQualified=${metrics.retrospectiveImitationGatePassed?'true':'false'};
bool macroChance(const State &,const State &);`);
replace(' const double v=current+50*(offlineFuture(PublicFeatureEncoder(s,0,facts))-offlineFuture(PublicFeatureEncoder(s,1,facts)));',
 ' const double v=offlineFuture(PublicFeatureEncoder(s,0,facts))-offlineFuture(PublicFeatureEncoder(s,1,facts));');
replace('  if(diagPolicy)for(auto *slot:pool.finished)slot->node.v=diagLearned(slot->node.s,index);',`  if(diagPolicy){
    const bool terminal=!pool.finished.empty()&&std::all_of(pool.finished.begin(),pool.finished.end(),[](const auto *slot){return slot->node.s.phase==Over;});
    const bool eligible=start.phase==Turn&&!pool.finished.empty()&&std::all_of(pool.finished.begin(),pool.finished.end(),[&](const auto *slot){return slot->node.s.phase!=Over&&!macroChance(start,slot->node.s);});
    if(terminal)policyTerminalPools++;
    else if(eligible){policyAcceptedPools++;for(auto *slot:pool.finished)slot->node.v=diagLearned(slot->node.s,index);}
    else policyRejectedPools++;
  }`);
replace('(op!=0&&op!=1&&op!=2&&op!=30&&op!=31&&op!=40)', '(op!=0&&op!=1&&op!=2&&op!=16&&op!=30&&op!=31&&op!=40&&op!=41&&op!=42)');
replace('  } else if(op==30){',`  } else if(op==16){
    const PublicFeatureFacts facts(s);put(1);put(4096);put(3);
    for(int p=0;p<2;p++){for(int n:facts.scores[p])put(n);const PublicFeatureEncoder enc(s,p,facts);int count=0;for(float v:enc.x)count+=v!=0;put(count);for(int i=0;i<4096;i++)if(enc.x[i]!=0){put(i);put(enc.x[i]);}}
  } else if(op==41){
    const bool terminal=s.phase==Over;const double score=diagLearned(s,0);put(1);put(terminal?1:0);put(score);put(-score);put(terminal?0:2);
  } else if(op==42){
    put(1);put(policyQualified);put(policyAcceptedPools);put(policyRejectedPools);put(policyTerminalPools);
  } else if(op==30){`);
replace('    vector<Action> path;for(int j=0;j<count;j++)', '    if(policy&&!policyQualified)return -9;\n    vector<Action> path;for(int j=0;j<count;j++)');
replace('    diagPolicy=policy;diagPlans=diagFinished=diagFallbacks=0;', '    policyAcceptedPools=policyRejectedPools=policyTerminalPools=0;\n    diagPolicy=policy;diagPlans=diagFinished=diagFallbacks=0;');
const flags=manifest.builds.find(b=>b.arm==='new').flags,path=join(dir,'completed-chain-policy.cpp'),target=join(dir,'completed-chain-policy.wasm');write(path,source);
const result=spawnSync(process.env.EMXX??'em++',[path,...flags,'-o',target],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});if(result.error)throw result.error;assert.equal(result.status,0);
const resultManifest={modelSha256:sha(modelBytes),sourceSha256:sha(source),wasmSha256:sha(read(target)),parentSourceSha256:sha(parent),objective:model.objective,outputUnit:'logit',valueModelCompatible:false,
 qualifiedForDiagnosticRollout:metrics.retrospectiveImitationGatePassed,productionEnabled:false,rulePrefixUnchanged:source.slice(0,parent.indexOf('bool rewardHasRoom('))===parent.slice(0,parent.indexOf('bool rewardHasRoom(')),
 operations:{16:'unchanged public features',41:'typed rank score (kind0=logit,kind1=exact terminal margin)',42:'qualification and pool coverage counters',40:'bounded continuation; policy1 rejected with -9 unless offline gate passes'},
 contract:'Rerank only Turn-root finished pools with no chance transition in any candidate. Preserve exact terminal H, otherwise retain H for the whole pool. Never mix H point units with logits.',flags};
write(join(dir,'manifest.json'),JSON.stringify(resultManifest,null,2));console.log(JSON.stringify({binary:target,qualified:resultManifest.qualifiedForDiagnosticRollout}));
