import assert from 'node:assert/strict';
import {Codec,Reader,decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';

// Decode only; legal candidates, policy inference, PUCT and rollouts are all C++.
export function guidedDecision(core:NativeCore,state:Game,{total=5000,mode=1,exploration=1.5}={}){
  const input=new Codec(state).encode();input.push(64,128,total,mode,exploration);
  new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
  const size=core.exports.run(10,input.length,1);assert.ok(size>0,`Policy search rejected input: ${size}`);
  const r=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),size).slice());assert.equal(r.n(),1);
  const action=decodeAction(r),nodes=r.n(),elapsedMs=r.n(),remainingBeforeMs=r.n(),remainingAfterMs=r.n(),legalRoots=r.n(),candidates=r.n(),comparedRoots=r.n(),rollouts=r.n(),unfinished=r.n(),inferenceCalls=r.n(),cacheHit=r.n(),selectedVisits=r.n(),selectedMean=r.n();
  const trials=Array.from({length:candidates},()=>({root:decodeAction(r),logit:r.n(),prior:r.n(),visits:r.n(),rawSum:r.n(),exact:r.n()}));
  assert.equal(r.index,r.values.length);
  return {action,nodes,elapsedMs,remainingBeforeMs,remainingAfterMs,legalRoots,candidates,comparedRoots,rollouts,unfinished,inferenceCalls,cacheHit,selectedVisits,selectedMean,trials};
}
