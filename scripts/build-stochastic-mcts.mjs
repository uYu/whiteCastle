import assert from 'node:assert/strict';import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';import {resolve,join} from 'node:path';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';import {tmpdir} from 'node:os';
const dir=resolve(process.argv[2]??'outputs/mcts-stochastic-20261108/core');assert.ok(!existsSync(join(dir,'manifest.json')));const sha=x=>createHash('sha256').update(x).digest('hex');
const original=readFileSync('outputs/uct-uniform-20261107/frozen/strongest-legacy.cpp','utf8'),production=readFileSync('native/white_castle.cpp','utf8');assert.equal(original.slice(0,original.indexOf('double resourceValueAt(')),production.slice(0,production.indexOf('double resourceValueAt(')));
const take=(s,a,b)=>{const x=s.indexOf(a),y=s.indexOf(b,x);assert.ok(x>=0&&y>x,a);return s.slice(x,y);};
let policy=original.slice(0,original.indexOf('struct CachedPlan {'))+take(original,'bool rollout(','struct Trial {');
// Retain already verified semantic hidden-world canonicalization fixes.
policy=policy.replace('uint64_t h = mix(1469598103934665603ull, cards[id].tier);','uint64_t h = mix(1469598103934665603ull, cards[id].tier);\n  h = (h ^ effectHash(effects[cards[id].lantern])) * 1099511628211ull;').replace('  auto random = [&]() {','  if (!rng) rng = 1;\n  auto random = [&]() {');
const originalTree=readFileSync('scripts/macro-mcts.hpp','utf8'),sampler=readFileSync('scripts/stochastic-prefix.hpp','utf8'),hooks=readFileSync('scripts/stochastic-macro.hpp','utf8');
let adapter=originalTree;const change=(a,b)=>{assert.equal(adapter.split(a).length,2,a);adapter=adapter.replace(a,b);};
change('struct UniformTree {',sampler+'\n'+hooks+'\nstruct UniformTree {');
change('uniformTrace={};legacyMctsTrace={};macroTrace={};','uniformTrace={};legacyMctsTrace={};macroTrace={};resetStochastic();');
change('  struct Step{int parent,edge,child;};','  stochasticAllowance=uniformTrace.allocated*.1;\n  proposeStochastic(uniformTree,root,source,deadline,transitions);\n  struct Step{int parent,edge,child;};');
change('  while(wc_now()<deadline) {\n    State state=', '  while(wc_now()<deadline) {\n    proposeStochastic(uniformTree,root,source,deadline,transitions);\n    State state=');
const tree=adapter;
let tail=original.slice(original.indexOf('int count(int limit = 2048)'));
tail=tail.replace('op > 3 || difficulty','(op > 2 && op != 13 && op != 14 && op != 15 && op != 16 && op != 17) || difficulty');
const probe=`  } else if (op == 15) {
    int nodes=0;SearchBudget budget{nodes,3000,wc_now()+10000};
    put(value(s,0));put(value(s,1));auto plans=planTurn(s,32,8,budget);put(nodes);put(plans.size());
    for(const auto &p:plans){put(p.v);put(p.path.size());for(const auto &a:p.path)writeAction(a);}
`;
tail=tail.replace('  } else if (op == 2) {',probe+'  } else if (op == 2) {');
const old=take(tail,'  } else {\n    int nodes = 0;\n    double start = wc_now();','  return invalid ? -5 : wi;');
tail=tail.replace(old,`  } else if(op==17){writeStochasticTrace();
  } else if(op==16){writeMacroTrace();
  } else if(op==14){put(1);put(legacyMctsTrace.rootPlans);put(legacyMctsTrace.candidateChains);put(legacyMctsTrace.heuristicActions);put(legacyMctsTrace.rollouts);put(legacyMctsTrace.policyTransitions);put(legacyMctsTrace.heuristicFallbacks);
  } else {int budget=get();if(invalid||budget<0||budget>10000||ri!=ilen)return -3;int nodes=0;double begin=wc_now();Action a=uniformSearch(s,budget,nodes);writeUniformTrace(a,nodes,wc_now()-begin);}
`);
const source=policy+'\nvoid writeAction(const Action &a);\n'+tree+'\n'+tail;
const blocks=[['valuation','double resourceValueAt(','struct SearchBudget {'],['chain-planner','void rankNodes(','// Semantic public-state'],['rollout','bool rollout(','struct Trial {']];const transplanted={};for(const [name,a,b]of blocks){const body=take(original,a,b);assert.ok(source.includes(body));transplanted[name]={sha256:sha(body),byteIdentical:true};}
for(const forbidden of ['rlWeights','policyLogit','offlineFuture','convincinglyWorse(','Action search('])assert.ok(!source.includes(forbidden),forbidden);
mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'stochastic-mcts.cpp'),source);
// Reference probe adds diagnostics only to the archived original controller.
let reference=original.replace('op > 3 || difficulty','(op > 3 && op != 15) || difficulty').replace('  } else if (op == 2) {',probe+'  } else if (op == 2) {');writeFileSync(join(dir,'legacy-reference.cpp'),reference);
const flags=JSON.parse(readFileSync('native/wasm-build.json')).flags,env={...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};for(const [input,output]of [['stochastic-mcts.cpp','after.wasm'],['legacy-reference.cpp','reference.wasm']]){const p=spawnSync(process.env.EMXX??'em++',[join(dir,input),...flags,'-o',join(dir,output)],{env,stdio:'inherit'});if(p.error)throw p.error;assert.equal(p.status,0);}
writeFileSync(join(dir,'manifest.json'),JSON.stringify({schemaVersion:1,algorithm:'Macro-action UCT plus resumable top-down Gumbel-Top-k candidate proposals (Kool et al. ICML2019)' ,sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(dir,'after.wasm'))),referenceSha256:sha(readFileSync(join(dir,'reference.wasm'))),referenceSourceSha256:sha(reference),legacySourceSha256:sha(original),parentSourceSha256:sha(production),productionWasmSha256:sha(readFileSync('src/game/wasm/white-castle.wasm')),headerSha256:sha(originalTree),samplerSha256:sha(sampler),hooksSha256:sha(hooks),transplanted,
 stochastic:{paper:"https://proceedings.mlr.press/v97/kool19a.html",temperatureScorePoints:4,uniformMix:.1,initialSamples:8,growth:"8+floor(.5*sqrt(local completed simulations))",generationBudgetFraction:.1,chunkMs:20,scope:"Supplement root proposals only; legacy candidates, first-action coverage, UCT and terminal rollout unchanged",sampling:"Conditional Gumbel maxima with retained best-first prefix frontier; no beam/length pruning; stop at first reveal or macro boundary; clear State caches at every real protocol call"},
 legacyParameters:{candidateWorlds:3,rootBeamWidth:128,rootPlanCount:16,rolloutWidth:16,rolloutPlanNodeAllowance:2200,rolloutSegmentLimit:60},
 changed:'Only supplement macro-action root proposals with resumable stochastic unique action prefixes. Preserve original policy, original root proposals, unseen-first coverage, UCT, cached execution and terminal rollouts. New generation consumes at most about10% of the same search allowance, then outer search continues.',
 hiddenSafety:'Verified semantic canonicalization includes lantern effects and nonzero sampler RNG; actual deck order is never used for guidance',
 tieReward:'Same archived legacy initiative tiebreak: ±0.25 only for equal terminal scores',flags},null,2));console.log(join(dir,'after.wasm'));
