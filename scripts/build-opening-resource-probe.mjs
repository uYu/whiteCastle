// Isolated observations and fixed-future counterfactuals. Production untouched.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/opening-resources-20261114/probe');mkdirSync(root,{recursive:true});
const parent=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s/match');
const manifest=JSON.parse(readFileSync(join(parent,'protocol.json'),'utf8')).builds.find(b=>b.name==='new');
const original=readFileSync(join(parent,'cores/new.cpp'),'utf8'),sha=x=>createHash('sha256').update(x).digest('hex');
assert.equal(sha(original),manifest.sourceSha256);
let source=original;
const replace=(a,b)=>{assert.equal(source.split(a).length,2,a.slice(0,140));source=source.replace(a,b);};
// Record the ordinary primitive path only in offline replay mode.
replace('bool rollout(State &s, SearchBudget &budget, int width,int endRound=0) {',
 'static vector<Action> *openingProbePath=nullptr;\nbool rollout(State &s, SearchBudget &budget, int width,int endRound=0) {');
replace('      s = advance(std::move(s), {NextA});\n      budget.nodes++;',
 '      if(openingProbePath)openingProbePath->push_back({NextA});\n      s = advance(std::move(s), {NextA});\n      budget.nodes++;');
replace('    if (turnDone(plan[pick].s, s))\n      s = std::move(plan[pick].s);',
 '    if (turnDone(plan[pick].s, s)) {\n      if(openingProbePath)openingProbePath->insert(openingProbePath->end(),plan[pick].path.begin(),plan[pick].path.end());\n      s = std::move(plan[pick].s);\n    }');
replace('      State chosen;\n      int actor = s.actor;', '      State chosen;Action openingChosen;\n      int actor = s.actor;');
replace('          chosen = std::move(n);','          chosen = std::move(n);openingChosen=a;');
replace('      s = std::move(chosen);','      if(openingProbePath)openingProbePath->push_back(openingChosen);\n      s = std::move(chosen);');
replace('op != 19 && op != 20)', 'op != 19 && op != 20 && op != 23 && op != 24 && op != 25 && op != 26)');
replace('  } else if(op==20){', `  } else if(op==23){
    put(1);put(uniformTrace.root);
    if(uniformTrace.root>=0){const auto &node=uniformTree.nodes[uniformTrace.root];put(node.edges.size());
      for(const auto &e:node.edges){put(e.group);put(e.visits);put(e.sum);put(e.legacyBias);put(e.prepared);put(e.boundary);put(e.path.size());for(const auto &a:e.path)writeAction(a);}
    }else put(0);
  } else if(op==26){
    put(1);for(int p=0;p<2;p++){
      for(int v:score(s,p))put(v);put(evaluate(s,p));
    }
  } else if(op==25){
    int width=get(),count=get();uint32_t salt=uint32_t(get());if(invalid||width<1||width>512||count<1||count>256)return -3;
    State n=sampleHidden(s,salt);int nodes=0;SearchBudget budget{nodes,1000000000,wc_now()+10000};auto plans=planTurn(n,width,count,budget);
    put(plans.size());for(const auto &p:plans){put(p.v);put(p.path.size());for(const auto &a:p.path)writeAction(a);}
  } else if(op==24){
    uint32_t salt=uint32_t(get());int count=get();if(invalid||count<1||count>100)return -3;
    vector<Action> prefix;for(int i=0;i<count;i++)prefix.push_back({get(),get(),get(),get(),get()});if(invalid)return -3;
    State n=sampleHidden(s,salt),initial=n;vector<Action> path;
    for(const auto &a:prefix){auto options=legal(n);if(std::find(options.begin(),options.end(),a)==options.end())return -4;
      State next=advance(n,a);path.push_back(a);const bool chance=macroChance(n,next);n=std::move(next);if(chance||turnDone(n,s))break;}
    int nodes=0;SearchBudget budget{nodes,1000000000,wc_now()+10000};openingProbePath=&path;
    const bool horizonComplete=rollout(n,budget,16,2);put(1);put(horizonComplete);
    for(int p=0;p<2;p++){for(int v:score(n,p))put(v);put(evaluate(n,p));}
    const bool terminalComplete=rollout(n,budget,16,0);openingProbePath=nullptr;put(terminalComplete);
    for(int p=0;p<2;p++)for(int v:score(n,p))put(v);
    put(nodes);writeState(initial);put(0);put(path.size());for(const auto &a:path)writeAction(a);
  } else if(op==20){`);
writeFileSync(join(root,'probe.cpp'),source);
const result=spawnSync(process.env.EMXX??'em++',[join(root,'probe.cpp'),...manifest.flags,'-o',join(root,'probe.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
if(result.error)throw result.error;assert.equal(result.status,0);
writeFileSync(join(root,'manifest.json'),JSON.stringify({parentSourceSha256:sha(original),parentWasmSha256:manifest.wasmSha256,sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(root,'probe.wasm'))),scope:'Observation-only root edge export, complete-chain proposals, fixed-future old-policy rollout with horizon and terminal score records. Production unchanged.'},null,2));
console.log(root);
