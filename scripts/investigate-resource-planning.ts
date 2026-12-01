import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {traceResourceSearch} from './resource-search-probe.ts';

const dir=resolve('outputs/resource-planning-20261111');mkdirSync(dir,{recursive:true});
const replayPath='audits/strategy-normal-38000-4c26c6de08ed/replays/game-10.json';
const save=JSON.parse(readFileSync(replayPath,'utf8'));
const referee=await instantiateCore(readFileSync('src/game/wasm/white-castle.wasm'));
let state=newGame(save.config);for(const action of save.actions.slice(0,88))state=referee.advance(state,action);
const run=process.argv[2]??'before';assert.ok(['before','after'].includes(run));
const bytes=readFileSync(resolve(dir,run,'probe.wasm'));
const parentBytes=readFileSync(run==='before'?'audits/strategy-normal-38000-4c26c6de08ed/after.wasm':'src/game/wasm/white-castle.wasm');
let tick1=0,tick2=0;
const original=await instantiateCore(parentBytes,()=>tick1+=.05);
const instrumented=await instantiateCore(bytes,()=>tick2+=.05);
const oracle=original.choose(state),instrumentedOracle=traceResourceSearch(instrumented,state);
assert.deepEqual(instrumentedOracle.action,oracle.action);assert.equal(instrumentedOracle.nodes,oracle.nodes);
assert.equal(instrumentedOracle.elapsedMs,oracle.elapsedMs);assert.equal(tick1,tick2);
console.log(JSON.stringify({run,instrumentationOracle:'same action, nodes, clock calls and elapsed',nodes:oracle.nodes}));
const traces=[];
for(const difficulty of ['normal','hard'] as const){
 const fixture=structuredClone(state);fixture.config.difficulty=difficulty;
 const core=await instantiateCore(bytes);const trace=traceResourceSearch(core,fixture,difficulty==='hard'?2:1);
 traces.push({difficulty,...trace});
 const domain=trace.trials.filter(t=>t.path[0]?.type==='place'&&t.path[0].color==='black'&&t.path[0].side==='right'&&t.path[0].space==='domain-black');
 const compact=(t:any)=>({path:t.path,heuristic:t.value,mean:t.mean,samples:t.outcomes.length});
 console.log(JSON.stringify({run,difficulty,worlds:trace.worlds,chosen:compact(trace.trials.find(t=>t.chosen)),domainCandidates:domain.map(compact),coverage:[trace.legalRoots,trace.generatedRoots,trace.retainedRoots,trace.comparedRoots]}));
}
writeFileSync(resolve(dir,`${run}-traces.json`),JSON.stringify({run,replayPath,step:88,state,instrumentationOracle:{nodes:oracle.nodes,elapsedMs:oracle.elapsedMs,clockCalls:tick1/.05},traces},null,2));
