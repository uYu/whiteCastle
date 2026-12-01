import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from './uct-uniform.ts';

const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s'),root=resolve(process.env.WC_PLANNER_ROOT??join(parent,'performance/pooled'));
const baseline=resolve(process.env.WC_PLANNER_BASELINE??join(parent,'match/cores'));
const db=new DatabaseSync(join(parent,'match/run.sqlite3'),{readOnly:true}),frames:any[]=[];
for(const game of [25,26]){
 const saved=JSON.parse(inflateSync(db.prepare('SELECT payload FROM games WHERE game=?').get(game)!.payload as Uint8Array).toString());
 const referee=await instantiateCore(readFileSync(join(parent,'match/cores/new.wasm')));let state=newGame(saved.replay.config);const seen=new Set();
 for(let step=0;step<saved.replay.actions.length;step++){
  const d=saved.decisions.find((d:any)=>d.step===step),key=d?d.phase+':'+d.round+':'+d.controller:'';
  if(d&&(d.phase==='draft'||d.phase==='turn')&&!seen.has(key)){seen.add(key);frames.push({game,step,phase:d.phase,round:d.round,controller:d.controller,state:structuredClone(state)});}
  state=referee.advance(state,saved.replay.actions[step]);
 }
}
db.close();assert.equal(frames.length,16);
// Preselected: both draft policies and both actors in each real round.
const selected=[0,1,2,5,10,12,14,15].map(i=>frames[i]);
const cores:any={};
for(const who of ['new','old'])cores[who]={before:await instantiateCore(readFileSync(join(baseline,who+'.wasm'))),after:await instantiateCore(readFileSync(join(root,who+'.wasm')))};
function poolStats(core:any,state:any){
 const r=core.run(state,19).reader;assert.equal(r.n(),1);
 const [slots,free,live,peakLive,acquired,recycled]=Array.from({length:6},()=>r.n());
 assert.equal(live,0);assert.equal(slots,free);assert.equal(acquired-recycled,slots);
 return {slots,free,live,peakLive,acquired,recycled};
}
const memoryOnly=process.argv.includes('--memory-only');
const records:any[]=memoryOnly?JSON.parse(readFileSync(join(root,'real-time.json'),'utf8')).records:[];
for(const [i,frame]of (memoryOnly?[]:selected).entries()){
 const row:any={game:frame.game,step:frame.step,phase:frame.phase,round:frame.round,controller:frame.controller,order:i%2===0?['before','after']:['after','before']};
 for(const version of row.order){
  const core=cores[frame.controller][version],heapBeforeBytes=core.exports.memory.buffer.byteLength;
  const cpu=process.cpuUsage(),start=performance.now(),first=uniformDecision(core,frame.state,10000),firstWallMs=performance.now()-start;
  assert.ok(core.actions(frame.state).some((a:any)=>JSON.stringify(a)===JSON.stringify(first.action)));
  const decisions=[first];let state=core.advance(frame.state,first.action),linked=0;
  while(state.actor===frame.state.actor&&state.round===frame.state.round&&state.turn===frame.state.turn&&state.phase!=='round'&&state.phase!=='over'&&!(frame.phase==='draft'&&state.phase==='turn')){
   assert.ok(linked++<80,'Action chain must finish');
   const next=uniformDecision(core,state,10000);
   assert.equal(next.spentBeforeMs,decisions.at(-1).spentAfterMs,'Linked selection must share budget');
   decisions.push(next);state=core.advance(state,next.action);
  }
  const wallMs=performance.now()-start,used=process.cpuUsage(cpu);
  row[version]={firstWallMs,wallMs,cpuMs:(used.user+used.system)/1000,nodes:first.nodes,iterations:first.iterations,rollouts:first.rollouts,rolloutSteps:first.rolloutSteps,
   firstElapsedMs:first.elapsedMs,fullChainActions:decisions.length,chainElapsedMs:decisions.reduce((s,d)=>s+d.elapsedMs,0),linkedBudgetShared:true,
   decision:first,chain:decisions.map(d=>d.action),heapBeforeBytes,heapAfterBytes:core.exports.memory.buffer.byteLength,...(version==='after'?{pool:poolStats(core,state)}:{})};
  console.log(JSON.stringify({...row[version],decision:undefined,chain:undefined,game:row.game,step:row.step,controller:row.controller,version}));
 }
 row.nodeRatio=row.after.nodes/row.before.nodes;row.iterationRatio=row.after.iterations/row.before.iterations;records.push(row);
 // Flush after each pair so an interrupted diagnostic retains completed data.
 writeFileSync(join(root,'real-time-progress.json'),JSON.stringify({status:'running',completed:records.length,total:selected.length,records},null,2));
}
const sum=(version:string,key:string)=>records.reduce((s,r)=>s+r[version][key],0);
const summary:any={};for(const version of ['before','after'])summary[version]={nodes:sum(version,'nodes'),iterations:sum(version,'iterations'),rollouts:sum(version,'rollouts'),firstWallMs:sum(version,'firstWallMs'),wallMs:sum(version,'wallMs'),maxHeapBytes:Math.max(...records.map(r=>r[version].heapAfterBytes))};
// Separate memory experiment: equal work at much deeper trees, so increased
// real-time tree size cannot be confused with storage-pool overhead.
const memoryWorkChecks:any[]=[];
for(const frame of (process.argv.includes('--skip-deep-memory')?[]:selected.slice(0,2))){
 const row:any={game:frame.game,step:frame.step,controller:frame.controller,fixedClockStepMs:.0008,fixedBudgetMs:5000};let expected:any;
 for(const version of ['before','after']){
  let ticks=0;const core=await instantiateCore(readFileSync(version==='before'?join(baseline,frame.controller+'.wasm'):join(root,frame.controller+'.wasm')),()=>++ticks*.0008);
  const start=performance.now(),d=uniformDecision(core,frame.state,5000),wallMs=performance.now()-start;
  if(!expected)expected=d;else assert.deepEqual(d,expected,'Deep equal-work memory probe must retain all decision statistics');
  row[version]={wallMs,nodes:d.nodes,iterations:d.iterations,treeNodes:d.treeNodes,heapBytes:core.exports.memory.buffer.byteLength,...(version==='after'?{pool:poolStats(core,frame.state)}:{})};
  console.log(JSON.stringify({memoryProbe:true,game:frame.game,step:frame.step,version,...row[version]}));
 }
 row.fullDecisionEquality=true;memoryWorkChecks.push(row);
}
const output={generatedAt:new Date().toISOString(),scope:'Eight preselected saved positions; two draft policies and both actors in all three real rounds. Persistent C++ Wasm instances per policy/build, real 10000ms budgets, alternating before/after order, linked choices share remaining time. No CPU profiler attached.',
 budgetMs:10000,productionChanged:false,newGamesPlayed:0,probes:records.length,summary,memoryWorkChecks,
 nodeThroughputRatio:(summary.after.nodes/summary.after.firstWallMs)/(summary.before.nodes/summary.before.firstWallMs),
 iterationThroughputRatio:(summary.after.iterations/summary.after.firstWallMs)/(summary.before.iterations/summary.before.firstWallMs),
 note:'More iterations can change visited paths and chosen actions. This real-time comparison measures throughput, not exact work identity or win rate. Fixed-clock checks establish identity separately.',records};
writeFileSync(join(root,'real-time.json'),JSON.stringify(output,null,2));
writeFileSync(join(root,'real-time-progress.json'),JSON.stringify({status:'complete',completed:records.length,total:selected.length,report:'real-time.json'},null,2));
console.log(JSON.stringify({...output,records:undefined},null,2));
