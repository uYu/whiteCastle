import assert from 'node:assert/strict';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
export function stockValue(core:NativeCore,state:Game){
 const r=core.run(state,28).reader;assert.equal(r.n(),1);
 const rows=Array.from({length:2},()=>({value:r.n(),previousValue:r.n(),scores:Array.from({length:7},()=>r.n())}));
 assert.equal(r.index,r.values.length);return rows;
}
