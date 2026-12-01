import assert from 'node:assert/strict';
import {decodeAction,type NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
export {replayOpeningExample} from './opening-joint.ts';
export function chooseOpeningLink(core:NativeCore,state:Game,recordReuse=false){
  assert.equal(state.round,1);assert.equal(state.config.difficulty,'normal');
  const {reader:r}=core.run(state,6,undefined,1),action=decodeAction(r),nodes=r.n(),elapsedMs=r.n();assert.equal(r.n(),2);
  const keys=['root','simulations','incomplete','horizonHits','maxDepth','reused','generated','cacheHit','expired','rootUseful','rootCovered','draftNodes','diceNodes','maximumTurn','pendingCutoffs','chosen','spentBefore','allowance','spentAfter',
    'activeDice','mainDone','certificates','eligibleEdges','eligibleFirst','excluded','fallbackReason','feasibilityNodes','feasibilityRemaining','chanceBlocked','linkedWitnessEdges','chosenLinkRate','chosenFullLinkRate','chosenProfit','chosenCertified','fullyLinkedEdges'];
  const diagnostics=Object.fromEntries(keys.map(k=>[k,r.n()]));
  const path=()=>{const n=r.n();assert.ok(Number.isInteger(n)&&n>=0&&n<=2000);return Array.from({length:n},()=>decodeAction(r));};
  const n=r.n();assert.ok(Number.isInteger(n)&&n>=0&&n<=10000);
  const candidates=Array.from({length:n},(_,index)=>({index,visits:r.n(),sum:r.n(),mean:r.n(),path:path(),exampleSalt:r.n(),exampleValue:r.n(),openingScores:Array.from({length:14},()=>r.n()),example:path(),certified:!!r.n(),linkSum:[r.n(),r.n()],linkedVisits:[r.n(),r.n()],linkedProfit:[r.n(),r.n()]}));
  if(recordReuse){
    assert.equal(r.n(),6021);
    diagnostics.previousEdges=r.n();
    diagnostics.previousCertificates=r.n();
    diagnostics.incompleteRoot=r.n();
  }
  assert.equal(r.index,r.values.length);assert.equal(diagnostics.pendingCutoffs,0);
  if(diagnostics.root>=0){
    assert.equal(diagnostics.rootUseful,diagnostics.rootCovered);const chosen=candidates[diagnostics.chosen];assert.deepEqual(action,chosen.path[0]);
    if(diagnostics.activeDice&&!diagnostics.mainDone&&diagnostics.certificates)assert.ok(chosen.certified,'A known main-action certificate cannot lose to terminal score');
    if(diagnostics.fullyLinkedEdges)assert.equal(chosen.linkedVisits[state.actor],chosen.visits,'All-observed linked plan must precede uncertain plans');
    for(const c of candidates){for(const actor of [0,1]){assert.ok(c.linkSum[actor]>=0&&c.linkSum[actor]<=c.visits+1e-10);assert.ok(c.linkedVisits[actor]>=0&&c.linkedVisits[actor]<=c.visits);}}
  }
  return {action,nodes,elapsedMs,diagnostics,candidates};
}
