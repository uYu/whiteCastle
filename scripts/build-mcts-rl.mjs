import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
const root=resolve(process.argv[2]??'outputs/mcts-rl-20261107'),dir=join(root,'runtime');
assert.ok(!existsSync(join(dir,'manifest.json')),'Do not replace a frozen run');mkdirSync(dir,{recursive:true});
const sha=x=>createHash('sha256').update(x).digest('hex');
const offline=resolve('outputs/uct-value-offline-20261107/extract-core');
const manifest=JSON.parse(readFileSync(join(offline,'manifest.json')));
let source=readFileSync(join(offline,'uct-value-offline.cpp'),'utf8');assert.equal(sha(source),manifest.sourceSha256);
assert.equal(manifest.modelSha256,null,'Use encoder code with no pretrained weights');
function replace(a,b){assert.equal(source.split(a).length,2,a);source=source.replace(a,b);}
// The frozen feature-extraction core predates the visited-edge cache guard.
replace('if (node.edges.empty() || !node.visits) break;', 'if (node.visits == node.leafVisits) break;');
replace('double offlineFuture(const PublicFeatureEncoder &) { return 0; }',readFileSync('scripts/mcts-rl-head.hpp','utf8'));
replace('  double sum = 0;','  double sum = 0, prior = 0;');
replace('  double exact = 0;\n  vector<UniformEdge> edges;','  double exact = 0, estimate = 0;\n  vector<UniformEdge> edges;');
replace('    for (const auto &action : actions) {\n      UniformEdge edge;',
`    auto probabilities=rlPriors(s,actions,perspective,node.estimate);
    int actionIndex=0;
    for (const auto &action : actions) {
      UniformEdge edge;edge.prior=probabilities[actionIndex++];`);
replace('20.0 * std::sqrt(2.0 * std::log(node.visits + 1.0) / edge.visits)',
 '20.0 * edge.prior * std::sqrt(node.visits + 1.0) / (1.0 + edge.visits)');
replace('  int best(int id) const {\n    const auto &node = nodes[id];',
`  int best(int id) const {
    const auto &node = nodes[id];
    if(rlTraining && !node.solved) {
      uint32_t count=0;for(const auto &edge:node.edges)count+=edge.visits;
      if(count) {
        uint32_t pick=uctIndex(rlRandom,count);
        for(int i=0;i<int(node.edges.size());i++) {
          if(pick<uint32_t(node.edges[i].visits))return i;
          pick-=node.edges[i].visits;
        }
      }
    }`);
replace('  vector<uint64_t> keys;','  vector<uint64_t> keys;\n  vector<int> planNodes;');
replace('    uniformTrace.cacheHit = 1;\n    uniformTrace.planLength = int(uniformCache.plan.size() - uniformCache.cursor);',
`    uniformTrace.cacheHit = 1;
    uniformTrace.root=uniformCache.planNodes[uniformCache.cursor];
    uniformTrace.reused=uniformTree.nodes[uniformTrace.root].visits;
    uniformTrace.planLength = int(uniformCache.plan.size() - uniformCache.cursor);`);
replace(`      if (!uniformRollout(state, deadline, transitions, rng)) { uniformTrace.incomplete++; break; }
      outcome = uniformTree.terminal(state); uniformTrace.rollouts++;`,
`      outcome = uniformTree.nodes[current].estimate; uniformTrace.rollouts++;`);
// Sampling uses a separate persistent stream; hidden worlds still use per-iteration salts.
replace('    uint32_t rng = salt ^ 0x6d2b79f5u;\n    if (!rng) rng = 1;','');
replace('  uniformCache.plan.clear(); uniformCache.keys.clear(); uniformCache.cursor = 0;',
 '  uniformCache.plan.clear(); uniformCache.keys.clear(); uniformCache.planNodes.clear(); uniformCache.cursor = 0;');
replace('    uniformCache.keys.push_back(publicHash(expected)); uniformCache.plan.push_back(edge.action);',
 '    uniformCache.keys.push_back(publicHash(expected)); uniformCache.plan.push_back(edge.action);uniformCache.planNodes.push_back(planNode);');
replace('    uniformCache.keys.push_back(key); uniformTrace.fallback = 1;',
 '    uniformCache.keys.push_back(key);uniformCache.planNodes.push_back(root); uniformTrace.fallback = 1;');
replace('(op > 2 && op != 13 && op != 16 && op != 17)', '(op > 2 && op != 13 && op != 16 && op != 17 && op != 20)');
replace('  } else if (op == 17) {',`  } else if (op == 20) {
    const PublicFeatureFacts facts(s);const auto h=rlHidden(PublicFeatureEncoder(s,s.actor,facts));
    const auto actions=legal(s);put(actions.size());
    for(const auto &action:actions) {
      writeAction(action);put(rlLogit(h,action));const RlActionFeatures f(action);
      int count=0;for(float v:f.x)count+=v!=0;put(count);
      for(int i=0;i<512;i++)if(f.x[i]!=0){put(i);put(f.x[i]);}
    }
  } else if (op == 17) {`);
source+=`\nextern "C" float *rl_weights_ptr(){return rlWeights;}
extern "C" int rl_reset(int training,int salt){uniformTree={};uniformCache={};uniformTrace={};rlTraining=training!=0;rlRandom=uint32_t(salt);if(!rlRandom)rlRandom=1;return RL_SIZE;}\n`;
assert.ok(!source.includes('resourceValueAt(')&&!source.includes('planTurn('));
const flags=manifest.flags.filter(f=>!f.startsWith('-sEXPORTED_FUNCTIONS'));
const exports=['_abi_version','_input_ptr','_output_ptr','_run','_rl_weights_ptr','_rl_reset'];
const env={...process.env,EM_CACHE:process.env.EM_CACHE??join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
function compile(name,text,extra=[]){
 writeFileSync(join(dir,name+'.cpp'),text);
 const result=spawnSync(process.env.EMXX??'em++',[join(dir,name+'.cpp'),...flags,...extra,'-o',join(dir,name+'.wasm')],{env,stdio:'inherit'});
 if(result.error)throw result.error;assert.equal(result.status,0);
}
compile('mcts',source,['-msimd128',`-sEXPORTED_FUNCTIONS=${JSON.stringify(exports)}`]);
const production=readFileSync('native/white_castle.cpp','utf8');assert.equal(sha(production),manifest.productionSourceSha256);
const oldBudget='const double totalBudget = difficulty == 2 ? 8000 : 5000;';assert.equal(production.split(oldBudget).length,2);
const baseline='static double rlBaselineAllowance=2000;\n'+production.replace(oldBudget,'const double totalBudget = std::min(2000.0,rlBaselineAllowance);')+
 '\nextern "C" void rl_budget(int milliseconds){rlBaselineAllowance=milliseconds;}\n';
compile('baseline-2s',baseline,['-sEXPORTED_FUNCTIONS=["_abi_version","_input_ptr","_output_ptr","_run","_rl_budget"]']);
copyFileSync('audits/strategy-normal-37000-1041dad8f879/after.wasm',join(dir,'strongest-5s.wasm'));
const files=['src/game/wasm/bridge.ts','src/game/engine.ts','src/game/types.ts','src/game/data.ts','src/game/yards.ts',
 'scripts/mcts-rl-worker.ts','scripts/mcts-rl.py','scripts/uct-uniform.ts','scripts/uct-value-offline.ts','scripts/policy-selfplay.ts','scripts/value-batch-plan.mjs'];
for(const file of files){mkdirSync(join(dir,file,'..'),{recursive:true});copyFileSync(file,join(dir,file));}
writeFileSync(join(dir,'package.json'),'{"type":"module"}\n');
const paths=['mcts.cpp','mcts.wasm','baseline-2s.cpp','baseline-2s.wasm','strongest-5s.wasm','package.json',...files];
writeFileSync(join(dir,'manifest.json'),JSON.stringify({schemaVersion:1,parameters:73760,files:Object.fromEntries(paths.map(p=>[p,sha(readFileSync(join(dir,p)))])),
 productionSourceSha256:manifest.productionSourceSha256,productionWasmSha256:manifest.productionWasmSha256,
 architecture:'4096 -> 16 tanh shared encoder; 512 -> 16 tanh atomic-action embedding; symmetric residual value',
 search:'Public-observation tree, all legal actions, forced initial coverage then PUCT c=20, NN leaf value, actual terminal score, root visits temperature1 training / most visits evaluation',
 stochasticity:'Fresh hidden-world samples each iteration; separate move-sampling stream; no heuristic policy, no route-specific rules, no iteration or node stop quota',
 baseline:'Verified default engineering core, only shared macro budget changed to 2s for training; frozen strongest 1041 at 5s for evaluation',flags},null,2)+'\n');
console.log(JSON.stringify({root,parameters:73760,build:'complete'}));
