import assert from 'node:assert/strict';
import {decodeAction,Reader,type NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game,Action} from '../src/game/types.ts';
export type TracePlan={root:Action;heuristic:number;anyMain:boolean;publicMain:boolean;terminal:boolean;retained:number;firstReveal:number;path:Action[]};
export type TraceTrial={index:number;active:boolean;publicMain:boolean;anyMain:boolean;terminal:boolean;samples:number;sum:number;mean:number;heuristic:number;salt:number;eliminatedWorld:number;eliminationBestMean:number;eliminationGap:number;root:Action;path:Action[]};
export function tracedChoice(core:NativeCore,s:Game){
  const {reader:r}=core.run(s,5),action=decodeAction(r),nodes=r.n(),elapsedMs=r.n();
  const keys=['candidates','worlds','active','reason','candidateWorlds','eliminated','replanning','remainingMs','allowanceMs','legalActions','generatedRoots','retainedRoots','comparedRoots','planLength','cacheHit'];
  const diagnostics=Object.fromEntries(keys.map(k=>[k,r.n()]));
  const count=()=>{const n=r.n();assert.ok(Number.isInteger(n)&&n>=0&&n<=100000);return n;};
  const path=()=>Array.from({length:count()},()=>decodeAction(r));
  const plan=():TracePlan=>({root:decodeAction(r),heuristic:r.n(),anyMain:!!r.n(),publicMain:!!r.n(),terminal:!!r.n(),retained:r.n(),firstReveal:r.n(),path:path()});
  assert.equal(r.n(),1);
  const trace={version:1,kind:r.n(),entered:!!r.n(),numericBest:r.n(),preferred:r.n(),guard:r.n(),alreadyMain:!!r.n(),baselineKnown:!!r.n(),diceSearch:!!r.n(),exactTerminal:!!r.n(),baseline:Array.from({length:4},()=>r.n()),
    generations:Array.from({length:count()},()=>({salt:r.n(),finished:r.n(),mainFinished:r.n(),returned:r.n(),mainReturned:r.n(),depths:Array.from({length:count()},()=>({depth:r.n(),children:r.n(),mainChildren:r.n(),kept:r.n(),mainKept:r.n()})),witnesses:Array.from({length:count()},plan),plans:Array.from({length:count()},plan)})),
    trials:Array.from({length:count()},(_,index):TraceTrial=>({index,active:!!r.n(),publicMain:!!r.n(),anyMain:!!r.n(),terminal:!!r.n(),samples:r.n(),sum:r.n(),mean:r.n(),heuristic:r.n(),salt:r.n(),eliminatedWorld:r.n(),eliminationBestMean:r.n(),eliminationGap:r.n(),root:decodeAction(r),path:path()})),
    sweeps:Array.from({length:count()},()=>({margin:r.n(),selected:r.n()}))};
  assert.equal(r.index,r.values.length);
  if(trace.kind===5){
    assert.ok(trace.numericBest>=0&&trace.preferred>=0);assert.deepEqual(action,trace.trials[trace.preferred].root);
    assert.equal(trace.trials.filter(t=>t.active).length,diagnostics.active);
    for(const t of trace.trials)if(t.samples)assert.ok(Math.abs(t.mean-t.sum/t.samples)<1e-10);
    if(trace.entered)assert.equal(trace.sweeps.find(x=>x.margin===.5)!.selected,trace.preferred);
  }
  return {action,nodes,elapsedMs,diagnostics,trace};
}
