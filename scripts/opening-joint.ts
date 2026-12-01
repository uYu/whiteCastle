import assert from 'node:assert/strict';
import {Codec,Reader,decodeAction,encodeAction,CAP,type NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game,Action} from '../src/game/types.ts';
export function chooseOpening(core:NativeCore,state:Game){
  assert.equal(state.round,1,'Experimental opening interface stops at round1; use the normal core after that');
  assert.equal(state.config.difficulty,'normal','This offline prototype is validated at the normal 5s allowance');
  const {reader:r}=core.run(state,6,undefined,1);const action=decodeAction(r),nodes=r.n(),elapsedMs=r.n();assert.equal(r.n(),1);
  const keys=['root','simulations','incomplete','horizonHits','maxDepth','reused','generated','cacheHit','expired','rootUseful','rootCovered','draftNodes','diceNodes','maximumTurn','pendingCutoffs','chosen','spentBefore','allowance','spentAfter'];
  const diagnostics=Object.fromEntries(keys.map(k=>[k,r.n()]));
  const path=()=>{const n=r.n();assert.ok(Number.isInteger(n)&&n>=0&&n<=2000);return Array.from({length:n},()=>decodeAction(r));};
  const n=r.n();assert.ok(Number.isInteger(n)&&n>=0&&n<=10000);
  const candidates=Array.from({length:n},(_,index)=>({index,visits:r.n(),sum:r.n(),mean:r.n(),path:path(),exampleSalt:r.n(),exampleValue:r.n(),openingScores:Array.from({length:14},()=>r.n()),example:path()}));
  assert.equal(r.index,r.values.length);assert.equal(diagnostics.pendingCutoffs,0);
  if(diagnostics.root>=0){assert.equal(diagnostics.rootUseful,diagnostics.rootCovered);assert.deepEqual(action,candidates[diagnostics.chosen].path[0]);}
  return {action,nodes,elapsedMs,diagnostics,candidates};
}
export function replayOpeningExample(core:NativeCore,state:Game,candidate:ReturnType<typeof chooseOpening>['candidates'][number]){
  assert.ok(candidate.example.length>0);
  const codec=new Codec(state),input=codec.encode();input.push(candidate.exampleSalt,candidate.example.length,...candidate.example.flatMap(encodeAction));assert.ok(input.length<=CAP);
  new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
  const n=core.exports.run(7,input.length,1);assert.ok(n>0&&n<=CAP,`Example rejected: ${n}`);
  const reader=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice()),end=codec.decode(reader);assert.equal(reader.index,reader.values.length);
  assert.equal(end.round,2);assert.equal(end.phase,'turn');assert.equal(end.turn,0);assert.equal(end.pending.length,0);
  const scores=core.scores(end);assert.deepEqual([...scores[state.actor],...scores[1-state.actor]],candidate.openingScores);return end;
}
