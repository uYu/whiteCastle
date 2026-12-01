// Clean UCT plus a frozen learned leaf value. Domain heuristic evaluators and
// beam proposals are physically excluded, not given smaller coefficients.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {searchRewardFilterSource} from './search-reward-filter.mjs';
const root=resolve(process.argv[2]??'outputs/neural-leaf-uct-20261115');
assert.ok(!existsSync(join(root,'protocol.json')),'Preserve frozen runs');
const sha=x=>createHash('sha256').update(x).digest('hex');
const parent=readFileSync('native/white_castle.cpp','utf8'),manifest=JSON.parse(readFileSync('native/wasm-build.json','utf8'));
assert.equal(sha(parent),manifest.sourceSha256);assert.equal(sha(readFileSync('src/game/wasm/white-castle.wasm')),manifest.wasmSha256);
const modelDir=resolve('outputs/uct-value-offline-20261107/value-core');
const learned=readFileSync(join(modelDir,'uct-value-offline.cpp'),'utf8'),modelBuild=JSON.parse(readFileSync(join(modelDir,'manifest.json'),'utf8'));
assert.equal(sha(learned),modelBuild.sourceSha256);
const model=readFileSync('outputs/uct-value-offline-20261107/model.json');assert.equal(sha(model),modelBuild.modelSha256);
const take=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,a);return s.slice(i,j);};
let encoder=take(learned,'// Included only in isolated training cores.','struct UniformEdge {');
// Query the same current rule APIs without modifying any rule implementation.
assert.ok(encoder.includes('visibleCount(s, p, c)')&&encoder.includes('canPlace(s, c, die, place)'));
encoder=encoder.replaceAll('visibleCount(s, p, c)','int(visible(s, p, c).size())').replaceAll('canPlace(s, c, die, place)','canPlace(s, c, side, place)');
const leaf=`
struct NeuralLeafTrace {int attempted=0,committed=0,discarded=0;};
static NeuralLeafTrace neuralLeafTrace;
double neuralLeafValue(const State &s,int perspective) {
  const double current=total(s,0)-total(s,1);
  if(s.phase==Over)return perspective==0?current:-current;
  const PublicFeatureFacts facts(s);
  const double future=50*(offlineFuture(PublicFeatureEncoder(s,0,facts))-
                          offlineFuture(PublicFeatureEncoder(s,1,facts)));
  return perspective==0?current+future:-current-future;
}
void writeNeuralLeafTrace(){put(1);put(neuralLeafTrace.attempted);put(neuralLeafTrace.committed);put(neuralLeafTrace.discarded);}
`;
const originalHeader=readFileSync('scripts/uct-uniform.hpp','utf8');
let header=originalHeader.replace(/\blegal\(/g,'searchActions(');
header=header.replace('  uniformTrace = {};','  uniformTrace = {};\n  neuralLeafTrace = {};');
const oldLeaf=`      if (!uniformRollout(state, deadline, transitions, rng)) { uniformTrace.incomplete++; break; }
      outcome = uniformTree.terminal(state); uniformTrace.rollouts++;`;
assert.equal(header.split(oldLeaf).length,2);
const newLeaf=`      neuralLeafTrace.attempted++;
      outcome = neuralLeafValue(state,uniformTree.perspective);
      if(wc_now()>=deadline){neuralLeafTrace.discarded++;uniformTrace.incomplete++;break;}
      neuralLeafTrace.committed++;`;
const neuralHeader=header.replace(oldLeaf,newLeaf).replace(`    uint32_t rng = salt ^ 0x6d2b79f5u;
    if (!rng) rng = 1;
`,'');
let hashes=take(parent,'uint64_t mix(','uint64_t positionHash(');
if(!hashes.includes('effectHash(effects[cards[id].lantern])'))hashes=hashes.replace('  uint64_t h = mix(1469598103934665603ull, cards[id].tier);','  uint64_t h = mix(1469598103934665603ull, cards[id].tier);\n  h = (h ^ effectHash(effects[cards[id].lantern])) * 1099511628211ull;');
let hidden=take(parent,'State sampleHidden(','bool turnDone(');
if(!hidden.includes('if (!rng) rng = 1;'))hidden=hidden.replace('  auto random = [&]() {','  if (!rng) rng = 1;\n  auto random = [&]() {');
const prefix=parent.slice(0,parent.indexOf('double resourceValueAt('));
const common=prefix+searchRewardFilterSource(parent)+'\n'+hashes+hidden+
 take(parent,'// Semantic public-state','struct CachedPlan {')+'\n'+encoder+leaf+'\nvoid writeAction(const Action &a);\n';
let tail=parent.slice(parent.indexOf('int count(int limit = 2048)'));
tail=tail.replace('op > 4 || difficulty','(op > 4 && op != 13 && op != 16 && op != 17 && op != 29) || difficulty');
assert.ok(tail.includes('(op > 4 && op != 13'));
tail=tail.replace('  readGlobals();','  featureBoardReady=false;\n  readGlobals();');
const oldSearch=take(tail,'  } else {\n    int nodes = 0;\n    double start = wc_now();','  return invalid ? -5 : wi;');
tail=tail.replace(oldSearch,`  } else if(op==29){writeNeuralLeafTrace();
  } else if(op==16){
    const PublicFeatureFacts facts(s);put(1);put(4096);put(3);
    for(int p=0;p<2;p++){for(int v:facts.scores[p])put(v);const PublicFeatureEncoder enc(s,p,facts);
      int count=0;for(float x:enc.x)count+=x!=0;put(count);for(int i=0;i<4096;i++)if(enc.x[i]!=0){put(i);put(enc.x[i]);}}
  } else if(op==17){
    const double current=total(s,0)-total(s,1),prediction=neuralLeafValue(s,0);
    put(1);put(current);put(prediction-current);put(prediction);put(-prediction);put(s.phase==Over?0:2);
  } else {
    int budget=get();if(invalid||budget<0||budget>10000||ri!=ilen)return -3;
    int nodes=0;double begin=wc_now();const Action action=uniformSearch(s,budget,nodes);writeUniformTrace(action,nodes,wc_now()-begin);
  }
`);
const cores=join(root,'cores');mkdirSync(cores,{recursive:true});
const builds=[];
for(const [name,body] of [['new',neuralHeader],['uniform',header]]){
 const source=common+body+'\n'+tail;
 for(const forbidden of ['resourceValueAt(', 'effectValue(', 'planTurn(', 'positionValue(', 'rankNodes(', 'legacyBias', 'roundHorizonValue('])assert.ok(!source.includes(forbidden),forbidden);
 assert.equal(source.slice(0,prefix.length),prefix);
 writeFileSync(join(cores,name+'.cpp'),source);
 const built=spawnSync(process.env.EMXX??'em++',[join(cores,name+'.cpp'),...manifest.flags,'-o',join(cores,name+'.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
 if(built.error)throw built.error;assert.equal(built.status,0);
 builds.push({name,mode:'neural-uct',neuralLeaf:name==='new',sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(cores,name+'.wasm'))),flags:manifest.flags});
}
copyFileSync('native/white_castle.cpp',join(cores,'old.cpp'));copyFileSync('src/game/wasm/white-castle.wasm',join(cores,'old.wasm'));copyFileSync('outputs/uct-value-offline-20261107/model.json',join(root,'model.json'));
const control={name:'old',mode:'default',sourceSha256:manifest.sourceSha256,wasmSha256:manifest.wasmSha256,flags:manifest.flags};
const seeds=Array.from({length:5},(_,i)=>570001+i),dataset=JSON.parse(readFileSync('outputs/uct-value-offline-20261107/dataset-manifest.json','utf8'));
assert.ok(!dataset.games.some(g=>seeds.includes(g.seed)),'Evaluation seeds cannot overlap model data');
const protocol={schema:11,title:'学习价值UCT vs 当前正式AI · 5秒十局',games:10,budgetMs:5000,seedStart:seeds[0],
 matchups:seeds.flatMap((seed,i)=>[0,1].map(newSeat=>({game:i*2+newSeat+1,seed,newSeat}))),builds:[builds[0],control],
 labels:{new:'实验版 · 学习价值UCT',old:'当前正式版 · 手工估值束搜索'},shortLabels:{new:'学习价值UCT',old:'当前正式版'},sampleGameIds:Array.from({length:10},(_,i)=>i+1),
 description:'实验版物理移除资源、职业、灯笼等手工估值及束搜索，完整合法原子动作UCT用已冻结的轻量网络评估新叶子；真实终局直接C++计分。5个与模型数据不重合的新种子换座，双方每整动共享5秒。',
 method:'First search integration of the frozen offline value model, no new training or policy priors. Full reward-safe legal action tree, unchanged uniform UCT exploration/backups/cache/reserves. Each newly expanded nonterminal leaf uses learned symmetric final-margin prediction; neural predictions never mark nodes solved. Raw C++ terminal scores bypass the model. Hand resource/profession/lantern formulas, beam proposals, heuristic rollout and horizon values are physically absent. Comparison against current production is a system-level pilot, not an isolated causal test of the neural head; frozen uniform-rollout control is also built for mechanism checks.'};
writeFileSync(join(root,'protocol.json'),JSON.stringify(protocol,null,2));copyFileSync('scripts/live-ai-match.html',join(root,'index.html'));
writeFileSync(join(root,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},games:protocol.matchups.map(g=>({...g,status:'pending',history:[]}))}));
writeFileSync(join(root,'build.json'),JSON.stringify({sourceParentSha256:manifest.sourceSha256,modelSha256:sha(model),encoderParentSha256:modelBuild.encoderSha256,encoderSha256:sha(encoder),rulesByteIdentical:true,handcraftedEvaluatorsAbsent:true,uniformControl:builds[1],productionChanged:false,
 retained:'C++ rules, exact seven-part score, provably dominated free-reward filter, generic UCT constant20, 5s shared deadline and existing reserves',removed:'Resource/profession/lantern scoring bonuses, pending-effect heuristic, beam rank/truncation, heuristic stochastic proposals, heuristic rollout, round-2 heuristic horizon'},null,2));
console.log(root);
