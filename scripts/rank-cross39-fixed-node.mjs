import {readFileSync as read,writeFileSync as write,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
const src='outputs/opening-select-value-20261118',out='outputs/opening-ranking-20261119/cross39';
const build=JSON.parse(read(src+'/build.json')).builds.find(b=>b.name==='audit');
const original=read('outputs/opening-prefix-paired-20261118/probe.cpp','utf8');
let cpp=original;
function replace(a,b){assert.equal(cpp.split(a).length,2);cpp=cpp.replace(a,()=>b);}
replace('&& op != 8 && op != 9)','&& op != 8 && op != 9 && op != 10)');
replace('  } else if(op==8) {',`  } else if(op==10) {
    const State canonical=sampleHidden(s,0);
    int nodes=0;SearchBudget budget{nodes,12000,1e100};
    auto plans=planTurn(canonical,48,24,budget);
    std::stable_sort(plans.begin(),plans.end(),[](const Node &a,const Node &b){return a.v>b.v;});
    put(plans.size());
    for(const Node &p:plans){
      State current=canonical;vector<Action> prefix;
      for(const Action &a:p.path){State next=advance(current,a);prefix.push_back(a);bool stop=openingChance(current,next)||turnDone(next,canonical);current=std::move(next);if(stop)break;}
      put(p.v);put(completedMainAction(mainActionSignature(canonical,s.actor),current,s.actor));put(prefix.size());for(auto a:prefix)writeAction(a);
    }
  } else if(op==8) {`);
write(out+'/fixed-ranks.cpp',cpp);
execFileSync('em++',[out+'/fixed-ranks.cpp',...build.flags,'-o',out+'/fixed-ranks.wasm'],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
const core=await instantiateCore(read(out+'/fixed-ranks.wasm'));
let state=JSON.parse(read(src+'/roots/case-39.json')).state;
const w=JSON.parse(read(out+'/world-archive.json'));
for(const step of w.baseline.steps.slice(0,w.firstDifference.step))state=core.advance(state,step.action);
const r=core.run(state,10).reader;
const plans=Array.from({length:r.n()},(_,i)=>({rank:i+1,heuristic:r.n(),main:!!r.n(),prefix:Array.from({length:r.n()},()=>decodeAction(r))}));
const actual=plans.find(p=>p.main);assert.deepEqual(actual.prefix[0],w.firstDifference.left.action);
const restored=plans.filter(p=>p.main&&JSON.stringify(p.prefix[0])===JSON.stringify(w.firstDifference.right.action));
write(out+'/fixed-ranks.json',JSON.stringify({fixedChosen:actual,recoveryFirstActionBestRank:restored[0]??null,totalPlans:plans.length,plans},null,2));
console.log({chosen:[actual.rank,actual.heuristic],restored:restored.map(p=>[p.rank,p.heuristic]),total:plans.length});
