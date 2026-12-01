import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from './uct-uniform.ts';
import {macroTrace} from './macro-mcts.ts';
import {stochasticTrace} from './stochastic-mcts.ts';

const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s'),root=join(parent,'performance');
const variant=process.argv[2]??'index';assert.ok(['index','reserve','dlmalloc','pooled','eval-cache','eval-reuse','eval-player'].includes(variant));
const evaluationVariant=variant.startsWith('eval-');
const protocol=JSON.parse(readFileSync(join(parent,'match/protocol.json'),'utf8'));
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
const data:any[]=[];
const fixedBudget=Number(process.argv[3]??500);assert.ok(Number.isFinite(fixedBudget)&&fixedBudget>0);
for(const [i,frame]of frames.entries()){
 const original=readFileSync(evaluationVariant?join(root,'pooled',frame.controller+'.wasm'):join(parent,'match/cores',frame.controller+'.wasm')),indexed=readFileSync(variant==='pooled'||evaluationVariant?join(root,variant,frame.controller+'.wasm'):join(root,variant+'-'+frame.controller+'.wasm'));
 const measurements:any={before:[],after:[]};let expected:any=null;
 for(let repeat=-1;repeat<3;repeat++){
  const order=(repeat+i)%2===0?['before','after']:['after','before'];
  for(const version of order){
   let ticks=0;const core=await instantiateCore(version==='before'?original:indexed,()=>++ticks*.02);
   const cpu=process.cpuUsage(),start=performance.now(),first=uniformDecision(core,frame.state,fixedBudget),wallMs=performance.now()-start,used=process.cpuUsage(cpu);
   const traces={macro:macroTrace(core,frame.state),stochastic:stochasticTrace(core,frame.state)};
   let state=core.advance(frame.state,first.action);const decisions=[first],chain=[first.action];
   for(let count=0;count<50&&state.actor===frame.state.actor&&state.round===frame.state.round&&state.turn===frame.state.turn&&state.phase!=='round'&&state.phase!=='over'&&!(frame.phase==='draft'&&state.phase==='turn');count++){
    const next=uniformDecision(core,state,fixedBudget);decisions.push(next);chain.push(next.action);state=core.advance(state,next.action);
   }
   const result={decisions,traces,chain,state};
   if(!expected)expected=result;else assert.deepEqual(result,expected,`Exact fixed-work search and full-chain mismatch game=${frame.game},step=${frame.step},${version}`);
   if(repeat>=0)measurements[version].push({wallMs,cpuMs:(used.user+used.system)/1000});
  }
 }
 const median=(a:number[])=>[...a].sort((a,b)=>a-b)[1];
 const beforeMs=median(measurements.before.map((m:any)=>m.wallMs)),afterMs=median(measurements.after.map((m:any)=>m.wallMs));
 const row={game:frame.game,step:frame.step,phase:frame.phase,round:frame.round,controller:frame.controller,beforeMs,afterMs,speedup:beforeMs/afterMs,nodes:expected.decisions[0].nodes,
  iterations:expected.decisions[0].iterations,fullChainActions:expected.chain.length,completeDecisionAndTraceEquality:true,measurements};data.push(row);
 console.log(JSON.stringify({...row,measurements:undefined}));
}
const sum=(field:string)=>data.reduce((s,r)=>s+r[field],0);
const output={variant,scope:'Isolated '+variant+' prototype. Sixteen saved positions from the middle seed pair, both draft policies and all rounds. Three alternating timed repetitions per build after a warm-up. Real wall time measured with identical injected search clock.',
 fixedClockStepMs:.02,fixedBudget,probes:data.length,fullDecisionTraceAndActionChainChecksPassed:true,beforeMs:sum('beforeMs'),afterMs:sum('afterMs'),speedup:sum('beforeMs')/sum('afterMs'),
 productionChanged:false,records:data};
writeFileSync(variant==='pooled'||evaluationVariant?join(root,variant,'fixed-work-'+fixedBudget+'.json'):join(root,variant==='index'?'index-sort-benchmark.json':variant+'-benchmark.json'),JSON.stringify(output,null,2));
console.log(JSON.stringify({...output,records:undefined},null,2));
