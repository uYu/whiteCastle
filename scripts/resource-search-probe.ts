import assert from 'node:assert/strict';
import {CAP,Codec,Reader,decodeAction,encodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game,Action} from '../src/game/types.ts';
function request(core:NativeCore,state:Game,op:number,extra:number[]=[],difficulty=1){
 const codec=new Codec(state),input=[...codec.encode(),...extra];assert.ok(input.length<=CAP);
 new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
 const length=core.exports.run(op,input.length,difficulty);assert.ok(length>0&&length<=CAP,`Probe rejected request: ${length}`);
 return {codec,r:new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),length).slice())};
}
function readPlan(r:Reader){
 const value=r.n(),path=Array.from({length:r.n()},()=>decodeAction(r));
 const phase=r.n(),turn=r.n(),actor=r.n();
 const players=Array.from({length:2},()=>({people:Array.from({length:3},()=>r.n()),floors:r.n(),resources:Array.from({length:6},()=>r.n())}));
 return {value,path,phase,turn,actor,players};
}
export function traceResourceSearch(core:NativeCore,state:Game,difficulty=1,target:Action={type:'place',color:'black',side:'right',space:'domain-black'}){
 const {r}=request(core,state,12,encodeAction(target),difficulty);assert.equal(r.n(),2);
 const action=decodeAction(r),nodes=r.n(),elapsedMs=r.n();
 const worlds=r.n(),legalRoots=r.n(),generatedRoots=r.n(),retainedRoots=r.n(),comparedRoots=r.n(),reason=r.n();
 const generated=Array.from({length:r.n()},()=>Array.from({length:r.n()},()=>readPlan(r)));
 const finished=Array.from({length:r.n()},()=>Array.from({length:r.n()},()=>readPlan(r)));
 const trials=Array.from({length:r.n()},()=>{
  const plan=readPlan(r),salt=r.n(),active=Boolean(r.n()),chosen=Boolean(r.n());
  const outcomes=Array.from({length:r.n()},()=>({margin:r.n(),scores:Array.from({length:2},()=>Array.from({length:7},()=>r.n()))}));
  return {...plan,salt,active,chosen,outcomes,mean:outcomes.length?outcomes.reduce((sum,x)=>sum+x.margin,0)/outcomes.length:null};
 });
 assert.equal(r.index,r.values.length);assert.equal(trials.filter(t=>t.chosen).length,1);
 return {action,nodes,elapsedMs,worlds,legalRoots,generatedRoots,retainedRoots,comparedRoots,reason,generated,finished,trials};
}
export function replayResourceFuture(core:NativeCore,state:Game,path:Action[],generationSalt:number,futureSalt:number,width:number,work=2200){
 const {r,codec}=request(core,state,13,[generationSalt,futureSalt,width,work,path.length,...path.flatMap(encodeAction)]);
 assert.equal(r.n(),1);const complete=Boolean(r.n()),nodes=r.n(),sampledStart=codec.decode(r);
 const actions=Array.from({length:r.n()},()=>decodeAction(r));
 const scores=Array.from({length:2},()=>Array.from({length:7},()=>r.n()));assert.equal(r.index,r.values.length);
 return {complete,nodes,sampledStart,actions,scores};
}
