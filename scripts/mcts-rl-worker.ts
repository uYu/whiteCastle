// Persistent worker. C++ owns rules, legal actions, transitions and all scores.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {deflateSync} from 'node:zlib';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from './uct-uniform.ts';
import {offlineFeatures} from './uct-value-offline.ts';
import {playPolicyGame} from './policy-selfplay.ts';
export function timingQuality(dice:Array<{id:string;actor:number;round:number;turn:number;coreMs:number;wallMs:number}>,budget:number) {
 const maxCoreMs=Math.max(...dice.map(m=>m.coreMs)),maxWallMs=Math.max(...dice.map(m=>m.wallMs));
 const timingWarnings=dice.filter(m=>m.coreMs>budget+80||m.wallMs>budget+150)
  .map(m=>({id:m.id,actor:m.actor,round:m.round,turn:m.turn,coreMs:m.coreMs,wallMs:m.wallMs,budgetMs:budget}));
 return {maxCoreMs,maxWallMs,timingWarnings,samplingAccepted:maxCoreMs<=budget+80};
}
if(process.argv[2]==='--check-timing'){
 console.log(JSON.stringify(timingQuality(JSON.parse(process.argv[3]),2000)));process.exit(0);
}
const runtime=resolve(process.argv[2]);
const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');
const key=(x:unknown)=>JSON.stringify(x);
const nn=await instantiateCore(readFileSync(resolve(runtime,'mcts.wasm')));
const baseline=await instantiateCore(readFileSync(resolve(runtime,'baseline-2s.wasm')));
const strong=await instantiateCore(readFileSync(resolve(runtime,'strongest-5s.wasm')));
const exported=nn.exports as any;let currentHash='';
let lastCheckpoint:any=null;
export async function play(task:any) {
 const start=performance.now(),weights=readFileSync(task.model);lastCheckpoint=null;
 assert.equal(sha(weights),task.modelSha256);assert.equal(weights.length,73760*4);
 if(currentHash!==task.modelSha256){new Float32Array(exported.memory.buffer,exported.rl_weights_ptr(),73760).set(new Float32Array(weights.buffer,weights.byteOffset,73760));currentHash=task.modelSha256;}
 assert.equal(exported.rl_reset(task.kind==='train'?1:0,task.seed^task.generation^0x37a118),73760);
 const frames:any[]=[],stats={searchCalls:0,cacheCalls:0,valueOnlyFrames:0,leafEvaluations:0,terminalHits:0,rootEdges:0,visitedRootEdges:0,
  tradeRootEdges:0,visitedTradeRootEdges:0,tradeActions:0,nnDecisions:0,macroDice:0,fallbacks:0,maxDepth:0};
 const decisions:any[]=[];
 const budget=task.kind==='train'?2000:5000;
 const config={seed:task.seed,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};
 const referee=strong;
 const kernel={actions:(s:Game)=>referee.actions(s),scores:(s:Game)=>referee.scores(s),advance:(s:Game,a:any)=>referee.advance(s,a),propose:(s:Game,o:any)=>{
  const own=task.kind==='train'&&task.opponent==='self'||s.actor===task.currentSeat;
  const legal=referee.actions(s);let action:any,elapsedMs=0,nodes=0,trace:any;
  if(legal.length===1)action=legal[0];
  else if(own){
   trace=uniformDecision(nn,s,o.totalMacroBudgetMs);({action,elapsedMs,nodes}=trace);
   assert.equal(trace.iterations,trace.rollouts+trace.terminalHits);
   if(trace.roots.length){
    assert.deepEqual(trace.roots.map((e:any)=>key(e.action)).sort(),legal.map(key).sort());
    assert.equal(trace.rootVisits,trace.rootLeafVisits+trace.roots.reduce((n:number,e:any)=>n+e.visits,0));
   }
   stats.searchCalls+=Number(trace.cacheHit===0);stats.cacheCalls+=Number(trace.cacheHit!==0);stats.nnDecisions++;
   stats.leafEvaluations+=trace.rollouts;stats.terminalHits+=trace.terminalHits;stats.fallbacks+=trace.fallback;
   stats.maxDepth=Math.max(stats.maxDepth,trace.maxDepth);
   stats.rootEdges+=trace.roots.length;stats.visitedRootEdges+=trace.roots.filter((e:any)=>e.visits>0).length;
   stats.tradeRootEdges+=trace.roots.filter((e:any)=>e.action.type==='trade').length;
   stats.visitedTradeRootEdges+=trace.roots.filter((e:any)=>e.action.type==='trade'&&e.visits>0).length;
   if(task.kind==='train'){
    const features=offlineFeatures(nn,s),extra=nn.run(s,20).reader,byAction=new Map<string,any>();
    for(let i=0,n=extra.n();i<n;i++){
     const a=decodeAction(extra),logit=extra.n(),f=Array.from({length:extra.n()},()=>[extra.n(),extra.n()]);
     byAction.set(key(a),{f,logit});
    }
    assert.equal(extra.index,extra.values.length);
    const roots=trace.roots.map((e:any)=>({action:e.action,visits:e.visits,...byAction.get(key(e.action))}));
    const visitSum=roots.reduce((n:number,e:any)=>n+e.visits,0);
    if(!visitSum)stats.valueOnlyFrames++;
    frames.push({step:s.steps,actor:s.actor,phase:s.phase,round:s.round,turn:s.turn,x:features.features,
     current:features.scores[0].reduce((a,b)=>a+b,0)-features.scores[1].reduce((a,b)=>a+b,0),
     roots,visits:visitSum,cacheHit:trace.cacheHit,remainingBeforeMs:trace.remainingBeforeMs});
   }
  }else{
   if(task.kind==='train')(baseline.exports as any).rl_budget(o.totalMacroBudgetMs);
   const choice=(task.kind==='train'?baseline:strong).choose(s);({action,elapsedMs,nodes}=choice);
  }
  decisions.push({step:s.steps,actor:s.actor,phase:s.phase,action,own,elapsedMs,cache:trace?.cacheHit??null,
   spentBefore:trace?.spentBeforeMs??null,spentAfter:trace?.spentAfterMs??null,remainingBefore:trace?.remainingBeforeMs??null});
  if(action.type==='trade')stats.tradeActions++;
  return {stateFeatures:[],stateHash:[],candidates:[{boundary:0,logit:0,probability:1,prefix:[action],actionFeatures:[]}],chosenIndex:0,
   nodes,elapsedMs,remainingBeforeMs:trace?.remainingBeforeMs??0,remainingAfterMs:trace?.remainingAfterMs??0,legalRootCount:trace?.roots.length??0,representedRootCount:trace?.roots.length??0};
 }};
 const result=await playPolicyGame({initialState:newGame(config),kernel,policyModelSha256:task.modelSha256,coreSha256:'mcts-runtime',
  batchPlanSha256:`${task.kind}:${task.batch}`,actionBudgetMs:budget,temperature:1,
  onBoundary:(checkpoint,state)=>{lastCheckpoint={replay:{version:1,rulesVersion:2,config,actions:checkpoint.actions.slice()},phase:state.phase,round:state.round,turn:state.turn,scores:referee.scores(state)};}});
 assert.ok(result.complete);assert.equal(result.checkpoint.macros.filter(m=>m.kind==='dice').length,18);
 const scores=referee.scores(result.state);assert.deepEqual(nn.scores(result.state),scores);
 let replayed=newGame(config);
 for(const action of result.checkpoint.actions)replayed=referee.advance(replayed,action);
 assert.equal(replayed.phase,'over');assert.deepEqual(referee.scores(replayed),scores);
 const dice=result.checkpoint.macros.filter(m=>m.kind==='dice');stats.macroDice=dice.length;
 // The C++ search allowance stays unchanged. Record outside-search wall-time
 // outliers without killing a day-long job. Reject core overruns for retry,
 // but return the completed replay and score instead of discarding evidence.
 const {maxCoreMs,maxWallMs,timingWarnings,samplingAccepted}=timingQuality(dice,budget);
 const payload={...task,model:undefined,completed:true,config,scores,totals:scores.map(row=>row.reduce((a,b)=>a+b,0)),frames,
  replay:{version:1,rulesVersion:2,config,actions:result.checkpoint.actions},macros:result.checkpoint.macros,decisions,stats,
  maxCoreMs,maxWallMs,timingWarnings,samplingAccepted,durationSeconds:(performance.now()-start)/1000,cppTransitions:result.checkpoint.actions.length};
 return {id:task.id,payload:deflateSync(Buffer.from(JSON.stringify(payload)),{level:6}).toString('base64')};
}
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let task:any;
 try{task=JSON.parse(line);console.log(JSON.stringify(await play(task)));}
 catch(error){console.log(JSON.stringify({id:task?.id,error:String(error),fatal:true,checkpoint:lastCheckpoint}));process.exitCode=1;break;}
}
