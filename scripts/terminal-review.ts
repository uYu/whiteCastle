import assert from 'node:assert/strict';
import {decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
export function terminalReviewTrace(core:NativeCore,state:Game){
 const r=core.run(state,27).reader;assert.equal(r.n(),1);
 const worlds=r.n(),rollouts=r.n(),interrupted=r.n(),original=r.n(),selected=r.n(),elapsedMs=r.n();
 const candidates=Array.from({length:r.n()},()=>({edge:r.n(),visits:r.n(),sum:r.n(),path:Array.from({length:r.n()},()=>decodeAction(r)),scoreSums:Array.from({length:2},()=>Array.from({length:7},()=>r.n()))}));
 assert.equal(r.index,r.values.length);
 if(worlds){assert.ok(candidates.length>=2);assert.equal(candidates.find(c=>c.edge===selected)?.sum,Math.max(...candidates.map(c=>c.sum)));}
 return {worlds,rollouts,interrupted,original,selected,elapsedMs,candidates};
}
