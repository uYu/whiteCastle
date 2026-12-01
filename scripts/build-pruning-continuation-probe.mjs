import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,realpathSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const out=resolve('outputs/pruning-continuation-20261117');mkdirSync(out,{recursive:true});
assert.ok(!existsSync(join(out,'build.json')),'Preserve existing probe evidence');
const parent=read('outputs/main-action-match-20261116/after.cpp','utf8');
const sha=b=>createHash('sha256').update(b).digest('hex');
assert.equal(sha(parent),'ce3d5f75999c80e824f115b3e9421fc8a2b48de2cfde42d5d9bc44ad1c713310');
let source=parent;
function replace(a,b){assert.equal(source.split(a).length,2,`Hook not unique: ${a}`);source=source.replace(a,b);}
let rollout=parent.slice(parent.indexOf('bool rollout('),parent.indexOf('struct Trial {'));
rollout=rollout.replace('bool rollout(State &s, SearchBudget &budget, int width)', 'bool probeRollout(State &s, SearchBudget &budget, int rootActor, int policy)');
rollout=rollout.replace('    if (s.phase == Round) {','    ProbeStep traceStep = beginProbeStep(s);\n    if (s.phase == Round) {');
rollout=rollout.replace('      budget.nodes++;\n      continue;','      budget.nodes++;\n      if (probeCapture) { traceStep.path.push_back({NextA}); endProbeStep(std::move(traceStep), s); }\n      continue;');
rollout=rollout.replace('    SearchBudget local{budget.nodes,','    const bool deep = policy == 1 || (policy == 2 && s.actor == rootActor) || (policy == 3 && s.actor != rootActor);\n    const int width = deep ? 48 : 16;\n    SearchBudget local{budget.nodes,');
rollout=rollout.replace('budget.nodes + 2200','budget.nodes + (deep ? 8800 : 2200)');
rollout=rollout.replace('    if (turnDone(plan[pick].s, s))\n      s = std::move(plan[pick].s);','    if (turnDone(plan[pick].s, s)) {\n      if (probeCapture) traceStep.path = plan[pick].path;\n      s = std::move(plan[pick].s);\n    }');
rollout=rollout.replace('      State chosen;','      State chosen;\n      Action chosenAction;');
rollout=rollout.replace('          best = v;','          best = v;\n          chosenAction = a;');
rollout=rollout.replace('      s = std::move(chosen);','      if (probeCapture) { traceStep.fallback = true; traceStep.path.push_back(chosenAction); }\n      s = std::move(chosen);');
rollout=rollout.replace('  }\n  return s.phase == Over;','    if (probeCapture) endProbeStep(std::move(traceStep), s);\n  }\n  return s.phase == Over;');
const header=read('scripts/pruning-continuation-probe.hpp','utf8');
replace('struct Trial {',header+'\n'+rollout+'\nstruct Trial {');
replace('op > 4 || difficulty','(op > 4 && op != 6) || difficulty');
const marker='  } else {\n    int nodes = 0;\n    double start = wc_now();';
replace(marker,`  } else if (op == 6) {
    const int policy=get(), firstWorld=get(), worlds=get(), capture=get(), candidates=get();
    if(policy<0||policy>3||firstWorld<0||worlds<1||worlds>16||capture<0||capture>1||candidates<1||candidates>100||(capture&&(worlds!=1||candidates!=1))||s.phase!=Turn)return -7;
    vector<ProbeCandidate> plans;
    for(int i=0;i<candidates;i++){
      ProbeCandidate p;p.salt=uint32_t(get());const int length=get();if(length<1||length>100)return -7;
      State expected=sampleHidden(s,p.salt);
      for(int j=0;j<length;j++){
        Action a{get(),get(),get(),get(),get()};const auto acts=legal(expected);
        if(invalid||std::find(acts.begin(),acts.end(),a)==acts.end())return -4;
        p.keys.push_back(publicHash(expected));p.path.push_back(a);expected=advance(std::move(expected),a);
      }
      plans.push_back(std::move(p));
    }
    if(invalid||ri!=ilen)return -3;
    put(1);put(policy);put(firstWorld);put(worlds);put(candidates);
    for(int world=firstWorld;world<firstWorld+worlds;world++)for(const auto &p:plans){
      int nodes=0;SearchBudget budget{nodes,1000000000,1e99};
      State n=sampleHidden(s,uint32_t(world+1)*0x85ebca6bu);int executed=0;
      for(size_t j=0;j<p.path.size();j++){
        if(publicHash(n)!=p.keys[j])break;
        n=advance(std::move(n),p.path[j]);nodes++;executed++;
      }
      if(!turnDone(n,s)){
        SearchBudget continuation{nodes,nodes+18000,budget.deadline};
        auto plan=planTurn(n,48,1,continuation);n=std::move(plan[0].s);
      }
      const int actor=s.actor;
      const auto prefixOwn=score(n,actor),prefixOpponent=score(n,1-actor);
      probeSteps.clear();probeCapture=capture;probeActor=actor;
      if(!probeRollout(n,budget,actor,policy)||invalid)return -8;
      probeCapture=false;
      double value=total(n,actor)-total(n,1-actor);if(value==0)value=n.order[0]==actor?.25:-.25;
      put(value);put(nodes);put(executed);
      for(int v:prefixOwn)put(v);for(int v:prefixOpponent)put(v);
      for(int v:score(n,actor))put(v);for(int v:score(n,1-actor))put(v);
      writeProbeSummary(n,actor);
      put(probeSteps.size());for(const auto &step:probeSteps)writeProbeStep(step);
    }
  } else {
    return -9; // No independent AI choose or complete new match in this probe.
    int nodes = 0;
    double start = wc_now();`);
write(join(out,'core.cpp'),source);
const flags=JSON.parse(read('outputs/main-action-match-20261116/after-build.json')).flags;
const r=spawnSync(process.env.EMXX??'em++',[join(out,'core.cpp'),...flags,'-o',join(out,'core.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});if(r.error)throw r.error;assert.equal(r.status,0);
write(join(out,'build.json'),JSON.stringify({parentSha256:sha(parent),sourceSha256:sha(source),wasmSha256:sha(read(join(out,'core.wasm'))),flags,scope:'Frozen candidates and common hidden worlds; no root generation/selection. P0 exact rollout width16/node2200; deeper policy width48/node8800; prefix completion unchanged.'},null,2));
console.log(out);
