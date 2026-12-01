import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/opening-layer-diagnostic-20261115');
assert.ok(!existsSync(join(root,'protocol.json')),'Preserve frozen diagnostic');mkdirSync(join(root,'cores'),{recursive:true});
const sha=x=>createHash('sha256').update(x).digest('hex');
const parentDir='outputs/mcts-optimized-vs-yesterday-20261113-10s/match';
const parentProtocol=JSON.parse(read(join(parentDir,'protocol.json'),'utf8'));
const neural=read('outputs/value-opening-retrain-20261115-v2/model-core/opening-value.cpp','utf8');
const neuralStart=neural.indexOf('// Included only in isolated training cores.'),neuralEnd=neural.indexOf('// Instance mode is locked',neuralStart);assert.ok(neuralStart>0&&neuralEnd>neuralStart);
const encoder=neural.slice(neuralStart,neuralEnd);
const globals=`
static int diagPolicy=0,diagPlans=0,diagFinished=0,diagFallbacks=0;
static vector<Action> diagActions;
double diagLearned(const State &s,int actor){
 const double current=total(s,0)-total(s,1);if(s.phase==Over)return actor==0?current:-current;
 const PublicFeatureFacts facts(s);
 const double v=current+50*(offlineFuture(PublicFeatureEncoder(s,0,facts))-offlineFuture(PublicFeatureEncoder(s,1,facts)));
 return actor==0?v:-v;
}
`;
const builds=[];
for(const arm of ['new','old']){
 let source=read(join(parentDir,'cores',arm+'.cpp'),'utf8');const original=source;
 const parent=parentProtocol.builds.find(x=>x.name===arm);assert.equal(sha(source),parent.sourceSha256);
 const replace=(a,b)=>{assert.equal(source.split(a).length,2,a.slice(0,90));source=source.replace(a,b);};
 // Report exact additive terms of the existing evaluator, without changing it.
 const begin=source.lastIndexOf('double evaluate(const State &s, int index) {');assert.ok(begin>0);
 let end=begin,depth=0,seen=false;for(;end<source.length;end++){if(source[end]==='{'){depth++;seen=true;}if(source[end]==='}'&&!--depth&&seen)break;}
 let evalText=source.slice(begin,end+1);const ret=evalText.indexOf('  return total(s, index)');assert.ok(ret>0);
 const parts=evalText.slice(0,ret).replace('double evaluate(','std::array<double,7> diagParts(')+`  const double f=std::min(1.0,remaining/3.0);
  return {total(s,index),f*resources*.72,f*std::min(p.res[3],12)*.4,f*std::min(p.res[4],4)*.55,f*investment,f*lantern*remaining*.38,f*garden};
}\n`;
 const pos=source.indexOf('double positionValue(',end);assert.ok(pos>end);source=source.slice(0,pos)+parts+source.slice(pos);
 replace('struct Node {',encoder+globals+'\nstruct Node {');
 if(arm==='new')replace('pool.beam.clear();PlannerArena::rank(pool.finished);',`pool.beam.clear();diagPlans++;diagFinished+=int(pool.finished.size());
  if(diagPolicy)for(auto *slot:pool.finished)slot->node.v=diagLearned(slot->node.s,index);
  PlannerArena::rank(pool.finished);`);
 else replace('  rankNodes(finished);',`  diagPlans++;diagFinished+=int(finished.size());
  if(diagPolicy)for(auto &n:finished)n.v=diagLearned(n.s,index);
  rankNodes(finished);`);
 // Trace only the continuation actually selected by rollout; expansion paths are not outcomes.
 const ra=source.indexOf('bool rollout('),rb=source.indexOf('void writeAction(',ra);assert.ok(ra>0&&rb>ra);
 let roll=source.slice(ra,rb);
 roll=roll.replace('      s = advance(std::move(s), {NextA});','      diagActions.push_back({NextA});\n      s = advance(std::move(s), {NextA});');
 assert.ok(roll.includes('    if (turnDone(plan[pick].s, s))\n      s = std::move(plan[pick].s);'));
 roll=roll.replace('    if (turnDone(plan[pick].s, s))\n      s = std::move(plan[pick].s);',`    if (turnDone(plan[pick].s, s)) {
      diagActions.insert(diagActions.end(),plan[pick].path.begin(),plan[pick].path.end());
      s = std::move(plan[pick].s);
    }`);
 roll=roll.replace('      double best = -1e99;','      diagFallbacks++;Action chosenAction;\n      double best = -1e99;');
 roll=roll.replace('          chosen = std::move(n);','          chosen = std::move(n);chosenAction=a;');
 roll=roll.replace('      s = std::move(chosen);','      diagActions.push_back(chosenAction);\n      s = std::move(chosen);');
 source=source.slice(0,ra)+roll+source.slice(rb);
 const gateStart=source.indexOf('  if (length < 1 || length > CAP || op < 0',source.indexOf('int run(')),gateEnd=source.indexOf('  int inputVersion',gateStart);
 assert.ok(gateStart>0&&gateEnd>gateStart);
 source=source.slice(0,gateStart)+`  if(length<1||length>CAP||(op!=0&&op!=1&&op!=2&&op!=30&&op!=31&&op!=40)||difficulty<0||difficulty>2)return -1;\n`+source.slice(gateEnd);
 replace('  readGlobals();','  featureBoardReady=false;\n  readGlobals();');
 replace('  } else if (op == 2) {',`  } else if(op==30){
    put(1);for(int p=0;p<2;p++){const auto parts=diagParts(s,p);double sum=0;for(double v:parts){put(v);sum+=v;}
     const double ev=evaluate(s,p);if(std::abs(ev-sum)>1e-9)invalid=true;put(ev);put(positionValue(s,p));put(value(s,p));}
  } else if(op==31){
    State start;start.actor=get();start.phase=get();start.round=get();start.turn=get();start.rng=uint32_t(get());
    const int n0=get(),n1=get();if(n0<0||n0>100||n1<0||n1>100||ri!=ilen)return -3;
    start.decks[0].resize(n0);start.decks[1].resize(n1);put(1);put(turnDone(s,start));put(macroChance(s,start));put(s.pending.size());
  } else if(op==40){
    const int salt=get(),policy=get(),count=get();if(s.round!=1||s.phase!=Turn||!s.pending.empty()||salt<1||salt>32||policy<0||policy>1||count<1||count>80)return -3;
    vector<Action> path;for(int j=0;j<count;j++)path.push_back({get(),get(),get(),get(),get()});if(invalid||ri!=ilen)return -3;
    s=sampleHidden(s,uint32_t(salt)*0x85ebca6bu);const State world=s;
    for(const auto &a:path){const auto acts=legal(s);if(std::find(acts.begin(),acts.end(),a)==acts.end())return -4;s=advance(std::move(s),a);}
    if(!turnDone(s,world)||macroChance(s,world)||s.phase==Over)return -7;
    diagPolicy=policy;diagPlans=diagFinished=diagFallbacks=0;diagActions.clear();int nodes=0;
    SearchBudget budget{nodes,2000000,1e99};const double begin=wc_now();const bool done=rollout(s,budget,16,2);const double elapsed=wc_now()-begin;diagPolicy=0;
    if(!done||s.round!=3||s.phase!=Turn||s.turn!=0||!s.pending.empty())return -8;
    put(1);put(nodes);put(diagPlans);put(diagFinished);put(diagFallbacks);put(elapsed);
    writeState(world);put(0);put(diagActions.size());for(const auto &a:diagActions)writeAction(a);writeState(s);put(0);
  } else if (op == 2) {`);
 const name=arm+'-diagnostic';const path=join(root,'cores',name+'.cpp'),target=join(root,'cores',name+'.wasm');write(path,source);
 const result=spawnSync(process.env.EMXX??'em++',[path,...parent.flags,'-o',target],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});if(result.error)throw result.error;assert.equal(result.status,0);
 builds.push({arm,parentSourceSha256:sha(original),sourceSha256:sha(source),wasmSha256:sha(read(target)),flags:parent.flags,rulePrefixByteIdentical:source.slice(0,original.indexOf('bool rewardHasRoom('))===original.slice(0,original.indexOf('bool rewardHasRoom('))});
}
write(join(root,'build.json'),JSON.stringify({builds,oldModelSha256:sha(read('outputs/uct-value-offline-20261107/model.json')),newModelSha256:sha(read('outputs/value-opening-retrain-20261115-v2/model.json')),
 properties:['Rules and existing evaluators unchanged','Diagnostic operations reject live MCTS/choose calls','Policy1 only reranks already completed chains within rollout; intermediate beam and local allowance unchanged','All continuation probes stop at round3 turn0 before terminal']},null,2));console.log(root);
