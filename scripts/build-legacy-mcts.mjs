import assert from 'node:assert/strict';import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';import {resolve,join} from 'node:path';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';import {tmpdir} from 'node:os';
const dir=resolve(process.argv[2]??'outputs/mcts-legacy-20261108/core');assert.ok(!existsSync(join(dir,'manifest.json')));const sha=x=>createHash('sha256').update(x).digest('hex');
const original=readFileSync('outputs/uct-uniform-20261107/frozen/strongest-legacy.cpp','utf8'),production=readFileSync('native/white_castle.cpp','utf8');assert.equal(original.slice(0,original.indexOf('double resourceValueAt(')),production.slice(0,production.indexOf('double resourceValueAt(')));
const take=(s,a,b)=>{const x=s.indexOf(a),y=s.indexOf(b,x);assert.ok(x>=0&&y>x,a);return s.slice(x,y);};
let policy=original.slice(0,original.indexOf('struct CachedPlan {'))+take(original,'bool rollout(','struct Trial {');
// Retain already verified semantic hidden-world canonicalization fixes.
policy=policy.replace('uint64_t h = mix(1469598103934665603ull, cards[id].tier);','uint64_t h = mix(1469598103934665603ull, cards[id].tier);\n  h = (h ^ effectHash(effects[cards[id].lantern])) * 1099511628211ull;').replace('  auto random = [&]() {','  if (!rng) rng = 1;\n  auto random = [&]() {');
const adapter=readFileSync('scripts/legacy-mcts.hpp','utf8');let tree=readFileSync('scripts/uct-uniform.hpp','utf8');
const change=(a,b)=>{assert.equal(tree.split(a).length,2,a);tree=tree.replace(a,b);};
change('double exact = 0;\n  vector<std::pair<uint64_t, int>> children;','double exact = 0;\n  double legacyBias = 0;\n  vector<std::pair<uint64_t, int>> children;');
change('struct UniformTrace {',adapter+'\nstruct UniformTrace {');
change('    if (s.phase == Over) { node.solved = true;', '    legacyGuideNode(node,s);\n    if (s.phase == Over) { node.solved = true;');
change('20.0 * std::sqrt(2.0 * std::log(node.visits + 1.0) / edge.visits);','20.0 * std::sqrt(2.0 * std::log(node.visits + 1.0) / edge.visits) +\n          edge.legacyBias / (1.0 + edge.visits);');
change('return total(s, perspective) - total(s, 1 - perspective);','const double result=total(s,perspective)-total(s,1-perspective);\n    return result==0?(s.order[0]==perspective?.25:-.25):result;');
const start=tree.indexOf('bool uniformRollout('),end=tree.indexOf('Action uniformSearch(',start);tree=tree.slice(0,start)+`bool uniformRollout(State &s,double deadline,int &transitions,uint32_t &rng) {
  (void)rng;const int before=s.steps;const bool complete=legacyTerminalRollout(s,deadline,transitions);
  if(complete){const int steps=s.steps-before;uniformTrace.rolloutSteps+=steps;uniformTrace.maxRolloutSteps=std::max(uniformTrace.maxRolloutSteps,steps);}return complete;
}
`+tree.slice(end);
change('  uniformTrace = {};','  uniformTrace = {};legacyMctsTrace={};legacyTransitionCount=&transitions;');
const rootCode=`  auto found = uniformTree.observed.find(key);
  int root = found == uniformTree.observed.end() ? uniformTree.add(source) : found->second;
  uniformTrace.root = root; uniformTrace.reused = uniformTree.nodes[root].visits;
`;
change(rootCode,'');
change('  const double deadline = begin + uniformTrace.allocated;',`  const double deadline = begin + uniformTrace.allocated;
  legacyMctsDeadline=deadline;legacyBuildingRoot=true;
${rootCode}  legacyBuildingRoot=false;`);
const fallback=`    uint32_t rng = uint32_t(key) ^ uint32_t(key >> 32) ^ 0x243f6a88u;
    if (!rng) rng = 1;
    uniformCache.plan.push_back(actions[uctIndex(rng, uint32_t(actions.size()))]);`;
change(fallback,`    Action chosen=actions[0];double bestValue=-1e99;const State sampled=sampleHidden(source,0);
    for(const auto &a:actions){auto next=advance(sampled,a);transitions++;const double v=value(next,source.actor);if(v>bestValue){bestValue=v;chosen=a;}}
    uniformCache.plan.push_back(chosen);legacyMctsTrace.heuristicFallbacks++;`);
let tail=original.slice(original.indexOf('int count(int limit = 2048)'));
tail=tail.replace('op > 3 || difficulty','(op > 2 && op != 13 && op != 14 && op != 15) || difficulty');
const probe=`  } else if (op == 15) {
    int nodes=0;SearchBudget budget{nodes,3000,wc_now()+10000};
    put(value(s,0));put(value(s,1));auto plans=planTurn(s,32,8,budget);put(nodes);put(plans.size());
    for(const auto &p:plans){put(p.v);put(p.path.size());for(const auto &a:p.path)writeAction(a);}
`;
tail=tail.replace('  } else if (op == 2) {',probe+'  } else if (op == 2) {');
const old=take(tail,'  } else {\n    int nodes = 0;\n    double start = wc_now();','  return invalid ? -5 : wi;');
tail=tail.replace(old,`  } else if(op==14){put(1);put(legacyMctsTrace.rootPlans);put(legacyMctsTrace.candidateChains);put(legacyMctsTrace.heuristicActions);put(legacyMctsTrace.rollouts);put(legacyMctsTrace.policyTransitions);put(legacyMctsTrace.heuristicFallbacks);
  } else {int budget=get();if(invalid||budget<0||budget>10000||ri!=ilen)return -3;int nodes=0;double begin=wc_now();Action a=uniformSearch(s,budget,nodes);writeUniformTrace(a,nodes,wc_now()-begin);}
`);
const source=policy+'\nvoid writeAction(const Action &a);\n'+tree+'\n'+tail;
const blocks=[['valuation','double resourceValueAt(','struct SearchBudget {'],['chain-planner','void rankNodes(','// Semantic public-state'],['rollout','bool rollout(','struct Trial {']];const transplanted={};for(const [name,a,b]of blocks){const body=take(original,a,b);assert.ok(source.includes(body));transplanted[name]={sha256:sha(body),byteIdentical:true};}
for(const forbidden of ['rlWeights','policyLogit','offlineFuture','convincinglyWorse(','Action search('])assert.ok(!source.includes(forbidden),forbidden);
mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'legacy-mcts.cpp'),source);
// Reference probe adds diagnostics only to the archived original controller.
let reference=original.replace('op > 3 || difficulty','(op > 3 && op != 15) || difficulty').replace('  } else if (op == 2) {',probe+'  } else if (op == 2) {');writeFileSync(join(dir,'legacy-reference.cpp'),reference);
const flags=JSON.parse(readFileSync('native/wasm-build.json')).flags,env={...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};for(const [input,output]of [['legacy-mcts.cpp','after.wasm'],['legacy-reference.cpp','reference.wasm']]){const p=spawnSync(process.env.EMXX??'em++',[join(dir,input),...flags,'-o',join(dir,output)],{env,stdio:'inherit'});if(p.error)throw p.error;assert.equal(p.status,0);}
writeFileSync(join(dir,'manifest.json'),JSON.stringify({schemaVersion:1,algorithm:'UCT tree with unchanged legacy strategy, action-chain guidance, and legacy terminal rollout',sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(dir,'after.wasm'))),referenceSha256:sha(readFileSync(join(dir,'reference.wasm'))),referenceSourceSha256:sha(reference),legacySourceSha256:sha(original),parentSourceSha256:sha(production),productionWasmSha256:sha(readFileSync('src/game/wasm/white-castle.wasm')),headerSha256:sha(adapter),transplanted,
 legacyParameters:{candidateWorlds:3,rootBeamWidth:128,rootPlanCount:16,rolloutWidth:16,rolloutPlanNodeAllowance:2200,rolloutSegmentLimit:60},
 changed:'Replace flat trial racing/elimination by persistent atomic-action UCT, terminal backups and most-visited choice. Unchanged heuristic values order legal expansions and supply progressive bias bias/(1+visits). Root chain planning and both-player rollout use original functions.',
 hiddenSafety:'Verified semantic canonicalization includes lantern effects and nonzero sampler RNG; actual deck order is never used for guidance',
 tieReward:'Same archived legacy initiative tiebreak: ±0.25 only for equal terminal scores',flags},null,2));console.log(join(dir,'after.wasm'));
