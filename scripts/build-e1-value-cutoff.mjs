import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,copyFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/value-cutoff-e1-20261115');
assert.ok(!existsSync(join(root,'freeze.json')),'Frozen experiment cannot be rebuilt');
const sha=x=>createHash('sha256').update(x).digest('hex');
const parent=read('native/white_castle.cpp','utf8'),manifest=JSON.parse(read('native/wasm-build.json','utf8'));
assert.equal(sha(parent),'725c5701f47cfac52ea06a527a462fdeb83aae13dc535ef4e428095b7c31b0f4');
const template=read('outputs/mcts-optimized-vs-yesterday-20261113-10s/match/cores/new.cpp','utf8');
assert.equal(sha(template),'314ecb6f58dbce02dcaa66d37f3af241268f838bc260407678ce415bbf4f6ada');
const learned=read('outputs/uct-value-offline-20261107/value-core/uct-value-offline.cpp','utf8');
assert.equal(sha(learned),'8b18ebd0f42f48a1d6608ffbbcd45fe8d3358470c3da60a0d36dd468df328a2f');
const model=read('outputs/uct-value-offline-20261107/model.json');
assert.equal(sha(model),'c25e85f1cd46e343e3a34ae9da27c1eff33fb30ee07dc1f6df9c8d21d33d90c7');
const take=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,a);return s.slice(i,j);};
let encoder=take(learned,'// Included only in isolated training cores.','struct UniformEdge {')
 .replaceAll('visibleCount(s, p, c)','int(visible(s, p, c).size())').replaceAll('canPlace(s, c, die, place)','canPlace(s, c, side, place)');
let body=take(template,'bool rewardHasRoom(','int count(int limit = 2048)');
const replace=(a,b)=>{assert.equal(body.split(a).length,2,a.slice(0,100));body=body.replace(a,b);};
const helpers=`
// Instance mode is locked after the first decision; the caller owns one macro budget.
static int e1Mode=-1,e1RequestedMode=0,e1Macro=-1,e1LastMacro=-2,e1FixedIterations=0;
static double e1Spent=0;
static int e1ValueCalls=0;
static double e1InferenceMs=0;
double e1Learned(const State &s,int perspective){
  const double current=total(s,0)-total(s,1);
  if(s.phase==Over)return perspective==0?current:-current;
  const double begin=wc_now();
  const PublicFeatureFacts facts(s);
  const double v=current+50*(offlineFuture(PublicFeatureEncoder(s,0,facts))-offlineFuture(PublicFeatureEncoder(s,1,facts)));
  e1InferenceMs+=wc_now()-begin;
  return perspective==0?v:-v;
}
`;
replace('// Search horizon only.',encoder+helpers+'\n// Search horizon only.');
replace('  return positionValue(s,perspective);\n}\nvoid writeRoundHorizonTrace()',`#ifdef E1_REFERENCE
  return positionValue(s,perspective);
#else
  if(s.round!=3||s.phase!=Turn||s.turn!=0||!s.pending.empty()){invalid=true;return 0;}
  const double result=e1Mode==1?e1Learned(s,perspective):positionValue(s,perspective);
  e1ValueCalls+=e1Mode==1;
  if(!std::isfinite(result))invalid=true;
  return result;
#endif
}
void writeRoundHorizonTrace()`);
replace('const double begin=wc_now();uniformTrace={};','const double begin=wc_now();e1ValueCalls=0;e1InferenceMs=0;uniformTrace={};');
replace('  if(!same){uniformTree=', '  same=same&&e1Macro==e1LastMacro;\n  if(!same){uniformTree=');
replace('  uniformTree.endRound=realSearchEndRound', '  uniformCache.spent=e1Spent;\n  e1LastMacro=e1Macro;\n  uniformTree.endRound=realSearchEndRound');
replace('const double reserve=same?', 'const double reserve=(e1Spent>0||same)?');
replace('  while(wc_now()<deadline) {','  while(wc_now()<deadline&&(!e1FixedIterations||uniformTrace.iterations<e1FixedIterations)) {');
replace('    uniformTrace.iterations++;uniformTree.nodes[root].visits++;',`    // The whole simulation must finish, including value inference, before backup.
    if(invalid||!std::isfinite(outcome)){invalid=true;break;}
    if(wc_now()>=deadline){uniformTrace.incomplete++;break;}
    uniformTrace.iterations++;uniformTree.nodes[root].visits++;`);
// Current rules keep move storage, and the pooled planner transfers ownership rather than deep copying.
const prefix=parent.slice(0,parent.indexOf('double resourceValueAt('));
let tail=parent.slice(parent.indexOf('int count(int limit = 2048)'));
tail=tail.replace('op > 4 || difficulty','(op > 4 && op != 13 && op != 16 && op != 17 && op != 29 && op != 30 && op != 35 && op != 36) || difficulty');
tail=tail.replace('  readGlobals();','  featureBoardReady=false;\n  readGlobals();');
const oldSearch=take(tail,'  } else {\n    int nodes = 0;\n    double start = wc_now();','  return invalid ? -5 : wi;');
tail=tail.replace(oldSearch,`  } else if(op==16){
    const PublicFeatureFacts facts(s);put(1);put(4096);put(3);
    for(int p=0;p<2;p++){for(int n:facts.scores[p])put(n);const PublicFeatureEncoder enc(s,p,facts);
      int count=0;for(float x:enc.x)count+=x!=0;put(count);for(int i=0;i<4096;i++)if(enc.x[i]!=0){put(i);put(enc.x[i]);}}
  } else if(op==17){
    const double current=total(s,0)-total(s,1),prediction=e1Learned(s,0);
    put(1);put(current);put(prediction-current);put(prediction);put(-prediction);put(s.phase==Over?0:2);
  } else if(op==30){put(positionValue(s,0));put(positionValue(s,1));
  } else if(op==29){
    put(1);put(e1ValueCalls);put(roundHorizonTrace.cutoffReturns);put(roundHorizonTrace.pendingCutoffs);
    put(macroTrace.invalidPaths);put(plannerArena.live);put(uniformTrace.incomplete);put(e1Mode);put(e1InferenceMs);
  } else if(op==35){
    const int width=get(),count=get(),limit=get();int nodes=0;
    SearchBudget budget{nodes,limit,1e99};const auto plans=planTurn(s,width,count,budget);
    put(nodes);put(plans.size());for(const auto &n:plans){put(n.v);put(n.path.size());for(const auto &a:n.path)writeAction(a);put(publicHash(n.s));}
  } else {
    const int budget=get();e1RequestedMode=get();e1Macro=get();e1Spent=input[ri++];
    if(invalid||budget<0||budget>10000||e1RequestedMode<0||e1RequestedMode>1||e1Macro<0||!std::isfinite(e1Spent)||e1Spent<0||e1Spent>10000||ri!=ilen)return -3;
    if(e1Mode!=-1&&e1Mode!=e1RequestedMode)return -6;e1Mode=e1RequestedMode;
    e1FixedIterations=op==36?8:0;
    int nodes=0;double begin=wc_now();const Action a=uniformSearch(s,budget,nodes);writeUniformTrace(a,nodes,wc_now()-begin);
  }
`);
const source=prefix+'\n#include <memory>\n#include <unordered_map>\n#include <limits>\n#include <utility>\nvoid advanceInPlace(State &s,const Action &a){s=advance(std::move(s),a);}\n'+body+'\n'+tail;
const cores=join(root,'cores');mkdirSync(cores,{recursive:true});
write(join(root,'encoder.cpp.txt'),encoder);write(join(root,'model.json'),model);
const builds=[];
for(const name of ['common','reference']){
 const code=(name==='reference'?'#define E1_REFERENCE 1\n':'')+source;
 write(join(cores,name+'.cpp'),code);
 const proc=spawnSync(process.env.EMXX??'em++',[join(cores,name+'.cpp'),...manifest.flags,'-o',join(cores,name+'.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
 if(proc.error)throw proc.error;assert.equal(proc.status,0);
 builds.push({name,sourceSha256:sha(code),wasmSha256:sha(read(join(cores,name+'.wasm')))});
}
copyFileSync('src/game/wasm/white-castle.wasm',join(cores,'a0.wasm'));
write(join(root,'build.json'),JSON.stringify({builds,rulesByteIdentical:true,rulePrefixSha256:sha(prefix),encoderSha256:sha(encoder),modelSha256:sha(model),flags:manifest.flags},null,2));
console.log(root);
