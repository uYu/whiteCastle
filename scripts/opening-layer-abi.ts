import assert from 'node:assert/strict';
import {CAP,Codec,Reader,decodeAction,encodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game,Action} from '../src/game/types.ts';
export function layerCall(core:NativeCore,s:Game,op:number,extra:number[]=[]){
 const codec=new Codec(s),input=codec.encode();input.push(...extra);assert.ok(input.length<=CAP);
 new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
 const n=core.exports.run(op,input.length,1);assert.ok(n>0&&n<=CAP,`Diagnostic op${op} rejected: ${n}`);
 return {codec,r:new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice())};
}
export function layerParts(core:NativeCore,s:Game,actor:number){
 const {r}=layerCall(core,s,30);assert.equal(r.n(),1);
 const players=Array.from({length:2},()=>({parts:Array.from({length:7},()=>r.n()),evaluate:r.n(),position:r.n(),value:r.n()}));assert.equal(r.index,r.values.length);
 const terms=players[actor].parts.map((v,i)=>v-players[1-actor].parts[i]);
 assert.ok(Math.abs(terms.reduce((a,b)=>a+b,0)-players[actor].position)<1e-9);
 return {terms,hand:players[actor].position,policy:players[actor].value,players};
}
export function layerBoundary(core:NativeCore,root:Game,end:Game){
 const phase=['draft','turn','resolve','round','over'].indexOf(root.phase);
 const {r}=layerCall(core,end,31,[root.actor,phase,root.round,root.turn,root.rng,root.decks[0].length,root.decks[1].length]);
 assert.equal(r.n(),1);const result={complete:!!r.n(),chance:!!r.n(),pending:r.n()};assert.equal(r.index,r.values.length);return result;
}
export function layerContinuation(core:NativeCore,root:Game,path:Action[],world:number,policy:number){
 const {r,codec}=layerCall(core,root,40,[world,policy,path.length,...path.flatMap(encodeAction)]);assert.equal(r.n(),1);
 const nodes=r.n(),plans=r.n(),finishedCandidates=r.n(),fallbacks=r.n(),elapsedMs=r.n();
 const sampledRoot=codec.decode(r),actions=Array.from({length:r.n()},()=>decodeAction(r)),cutoff=codec.decode(r);assert.equal(r.index,r.values.length);
 assert.equal(cutoff.phase,'turn');assert.equal(cutoff.round,3);assert.equal(cutoff.turn,0);assert.equal(cutoff.pending.length,0);
 return {nodes,plans,finishedCandidates,fallbacks,elapsedMs,sampledRoot,actions,cutoff};
}
export const observableState=(s:Game)=>({...s,log:[]});
