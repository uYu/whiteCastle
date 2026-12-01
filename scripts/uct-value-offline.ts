import assert from 'node:assert/strict';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
export function offlineFeatures(core:NativeCore,state:Game) {
 const {reader:r}=core.run(state,16);
 assert.equal(r.n(),1);assert.equal(r.n(),4096);assert.equal(r.n(),3);
 const scores:number[][]=[],features:Array<Array<[number,number]>>=[];
 for(let p=0;p<2;p++){
  scores.push(Array.from({length:7},()=>r.n()));
  features.push(Array.from({length:r.n()},()=>[r.n(),r.n()] as [number,number]));
 }
 assert.equal(r.index,r.values.length);return {scores,features};
}
export function offlineValue(core:NativeCore,state:Game) {
 const {reader:r}=core.run(state,17);assert.equal(r.n(),1);
 const current=r.n(),residual=r.n(),prediction0=r.n(),prediction1=r.n(),networkCalls=r.n();
 assert.equal(r.index,r.values.length);return {current,residual,prediction0,prediction1,networkCalls};
}
