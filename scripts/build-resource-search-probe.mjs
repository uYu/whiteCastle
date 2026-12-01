// Isolated diagnostics for the resource-planning investigation. Production is untouched.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, realpathSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const version=process.argv[2]??'before';
assert.ok(['before','after'].includes(version));
const root=resolve('outputs/resource-planning-20261111',version);
const parentPath=version==='before'?'audits/strategy-normal-38000-4c26c6de08ed':'native';
const parent=JSON.parse(readFileSync(join(parentPath,'wasm-build.json'),'utf8'));
const original=readFileSync(version==='before'?join(parentPath,'candidate-source.cpp'):'native/white_castle.cpp','utf8');
const sha=x=>createHash('sha256').update(x).digest('hex');
assert.equal(sha(original),parent.sourceSha256);
let source=original;
const replace=(a,b)=>{assert.equal(source.split(a).length,2,a);source=source.replace(a,b);};
const declarations=`
struct ResourceProbe {
  bool enabled = false, trajectory = false;
  int rolloutWork = 2200;
  vector<vector<Node>> generated;
  vector<vector<Node>> finished;
  Action target;
  vector<vector<std::array<int, 14>>> scores;
  vector<Action> path;
};
static ResourceProbe resourceProbe;
std::array<int, 14> resourceProbeScores(const State &s) {
  std::array<int, 14> out{};
  for (int p=0;p<2;p++) { auto row=score(s,p); for(int i=0;i<7;i++)out[p*7+i]=row[i]; }
  return out;
}
struct ResourceProbeTrial { Node plan; uint32_t salt; double sum; vector<double> outcomes; bool active, chosen; };
static vector<ResourceProbeTrial> resourceProbeTrials;
void resourceCaptureFinished(const vector<Node> &nodes) {
  vector<Node> row;
  for(const auto &n:nodes)if(n.root==resourceProbe.target)row.push_back(n);
  resourceProbe.finished.push_back(std::move(row));
}
`;
replace('vector<Node> planTurn(const State &start, int width, int count,',
  'static void (*resourcePlanProbe)(const vector<Node>&) = nullptr;\nvector<Node> planTurn(const State &start, int width, int count,');
replace('  rankNodes(finished);\n  vector<Node> result;',
  '  rankNodes(finished);\n  if(resourcePlanProbe)resourcePlanProbe(finished);\n  vector<Node> result;');
replace('bool rollout(State &s, SearchBudget &budget, int width) {', declarations+'\nbool rollout(State &s, SearchBudget &budget, int width) {');
replace('std::min(budget.limit, budget.nodes + 2200)',
  'std::min(budget.limit, budget.nodes + (resourceProbe.trajectory ? resourceProbe.rolloutWork : 2200))');
replace('      s = advance(std::move(s), {NextA});\n      budget.nodes++;',
  '      if(resourceProbe.trajectory) resourceProbe.path.push_back({NextA});\n      s = advance(std::move(s), {NextA});\n      budget.nodes++;');
replace('    if (turnDone(plan[pick].s, s))\n      s = std::move(plan[pick].s);',
  '    if (turnDone(plan[pick].s, s)) {\n      if(resourceProbe.trajectory) resourceProbe.path.insert(resourceProbe.path.end(),plan[pick].path.begin(),plan[pick].path.end());\n      s = std::move(plan[pick].s);\n    }');
replace('      State chosen;\n      int actor = s.actor;', '      State chosen;\n      Action chosenAction;\n      int actor = s.actor;');
replace('          chosen = std::move(n);','          chosen = std::move(n);\n          chosenAction = a;');
replace('      s = std::move(chosen);','      if(resourceProbe.trajectory) resourceProbe.path.push_back(chosenAction);\n      s = std::move(chosen);');
replace('  size_t best = 0;\n  vector<Trial> trials;',
  '  if(resourceProbe.enabled) resourceProbe.generated=generated;\n  resourcePlanProbe=nullptr;\n  size_t best = 0;\n  vector<Trial> trials;');
replace('  diagnostics.candidates = int(trials.size());',
  '  if(resourceProbe.enabled) resourceProbe.scores.resize(trials.size());\n  diagnostics.candidates = int(trials.size());');
replace('      vector<double> batch;','      vector<double> batch;\n      vector<std::array<int,14>> scoreBatch;');
replace('        batch.push_back(v);','        batch.push_back(v);\n        if(resourceProbe.enabled) scoreBatch.push_back(resourceProbeScores(n));');
replace('        t.outcomes.push_back(v);','        t.outcomes.push_back(v);\n        if(resourceProbe.enabled) resourceProbe.scores[active[j]].push_back(scoreBatch[j]);');
replace('  return deliver(trials[best].plan.root);', `  if(resourceProbe.enabled) {
    resourceProbeTrials.clear();
    for(size_t i=0;i<trials.size();i++) {const auto &t=trials[i];
      resourceProbeTrials.push_back({t.plan,t.salt,t.sum,t.outcomes,
        std::find(active.begin(),active.end(),i)!=active.end(),i==best});
    }
  }
  return deliver(trials[best].plan.root);`);
const helpers=`
void writeResourceProbeNode(const Node &n) {
  put(n.v);put(n.path.size());for(const auto &a:n.path)writeAction(a);
  put(n.s.phase);put(n.s.turn);put(n.s.actor);
  for(const auto &p:n.s.players) {
    put(p.court.size());put(p.warrior.size());put(p.garden.size());
    int floors=0;for(const auto &c:p.court)floors+=c.floor;put(floors);
    for(int r:p.res)put(r);
  }
}
void writeResourceProbe() {
  put(resourceProbe.generated.size());
  for(const auto &plans:resourceProbe.generated) {
    put(plans.size());for(const auto &n:plans)writeResourceProbeNode(n);
  }
  put(resourceProbe.finished.size());
  for(const auto &plans:resourceProbe.finished) {
    put(plans.size());for(const auto &n:plans)writeResourceProbeNode(n);
  }
  put(resourceProbeTrials.size());
  for(size_t i=0;i<resourceProbeTrials.size();i++) {
    const auto &t=resourceProbeTrials[i];writeResourceProbeNode(t.plan);
    put(t.salt);put(t.active);put(t.chosen);put(t.outcomes.size());
    for(size_t j=0;j<t.outcomes.size();j++) {
      put(t.outcomes[j]);for(int v:resourceProbe.scores[i][j])put(v);
    }
  }
}
`;
replace('extern "C" {\nint abi_version()',helpers+'\nextern "C" {\nint abi_version()');
replace('op > 3 || difficulty < 0','(op > 3 && op != 12 && op != 13) || difficulty < 0');
replace('  } else {\n    int nodes = 0;\n    double start = wc_now();',`  } else if(op==12) {
    resourceProbe={};resourceProbe.enabled=true;
    resourceProbe.target={get(),get(),get(),get(),get()};
    if(invalid)return -3;resourcePlanProbe=resourceCaptureFinished;
    cached=CachedPlan{};int nodes=0;double begin=wc_now();
    Action a=search(s,difficulty,nodes);
    put(2);writeAction(a);put(nodes);put(wc_now()-begin);
    put(diagnostics.worlds);put(diagnostics.legalActions);put(diagnostics.generatedRoots);
    put(diagnostics.retainedRoots);put(diagnostics.comparedRoots);put(diagnostics.reason);
    writeResourceProbe();resourceProbe.enabled=false;
  } else if(op==13) {
    uint32_t generationSalt=uint32_t(get()),futureSalt=uint32_t(get());
    int width=get(),work=get(),count=get();
    if(invalid||width<1||width>256||work<2200||work>1000000||count<1||count>100)return -3;
    vector<Action> path;for(int i=0;i<count;i++)path.push_back({get(),get(),get(),get(),get()});
    if(invalid)return -3;
    State expected=sampleHidden(s,generationSalt),n=sampleHidden(s,futureSalt);
    vector<uint64_t> keys;
    for(const auto &a:path){keys.push_back(publicHash(expected));expected=advance(std::move(expected),a);}
    resourceProbe={};resourceProbe.trajectory=true;resourceProbe.rolloutWork=work;State sampledStart=n;
    for(size_t i=0;i<path.size();i++) {
      if(publicHash(n)!=keys[i])break;
      auto actions=legal(n);if(std::find(actions.begin(),actions.end(),path[i])==actions.end())return -4;
      n=advance(std::move(n),path[i]);resourceProbe.path.push_back(path[i]);
    }
    int nodes=0;SearchBudget budget{nodes,1000000000,wc_now()+60000};
    if(!turnDone(n,s)) {
      SearchBudget continuation{nodes,18000,budget.deadline};auto plan=planTurn(n,48,1,continuation);
      resourceProbe.path.insert(resourceProbe.path.end(),plan[0].path.begin(),plan[0].path.end());
      n=std::move(plan[0].s);
    }
    bool complete=rollout(n,budget,width);resourceProbe.trajectory=false;
    put(1);put(complete);put(nodes);writeState(sampledStart);put(0);
    put(resourceProbe.path.size());for(const auto &a:resourceProbe.path)writeAction(a);
    for(int v:resourceProbeScores(n))put(v);
  } else {
    int nodes = 0;
    double start = wc_now();`);
mkdirSync(root,{recursive:true});
const cpp=join(root,'probe.cpp'),wasm=join(root,'probe.wasm');writeFileSync(cpp,source);
const env={...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const result=spawnSync(process.env.EMXX??'em++',[cpp,...parent.flags,'-o',wasm],{env,stdio:'inherit'});
if(result.error)throw result.error;assert.equal(result.status,0);
writeFileSync(join(root,'manifest.json'),JSON.stringify({version,parentSourceSha256:sha(original),sourceSha256:sha(source),wasmSha256:sha(readFileSync(wasm)),scope:'Isolated diagnostic op12; op13 fixed-future counterfactuals, production unmodified.'},null,2));
console.log(wasm);
