// Transport/orchestration only. Every legal move, transition and score is C++.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {deflateSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {instantiateCore, Codec, Reader, CAP, decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game, Action} from '../src/game/types.ts';
import {newGame} from '../src/game/engine.ts';

export function operation(core:NativeCore,state:Game,op:number,extra:number[]=[]) {
 const input=[...new Codec(state).encode(),...extra],e=core.exports;
 assert.ok(input.length<CAP);
 new Float64Array(e.memory.buffer,e.input_ptr(),input.length).set(input);
 const n=e.run(op,input.length,1);assert.ok(n>=0,`C++ rejected op ${op}: ${n}`);
 return new Reader(new Float64Array(e.memory.buffer,e.output_ptr(),n).slice());
}
export function candidates(core:NativeCore,state:Game,extra=32,ms=40,salt=1) {
 const r=operation(core,state,18,[extra,ms,salt]);
 assert.equal(r.n(),1);assert.equal(r.n(),20);assert.equal(r.n(),7);
 const entities=Array.from({length:r.n()},()=>Array.from({length:20},()=>r.n()));
 const roots=r.n(),count=r.n(),nodes=r.n(),elapsedMs=r.n();
 const plans=Array.from({length:count},()=>{
  const boundary=r.n(),length=r.n(),path:Action[]=[],features:number[][]=[];
  for(let i=0;i<length;i++){path.push(decodeAction(r));features.push(Array.from({length:7},()=>r.n()));}
  return {boundary,path,features};
 });
 assert.equal(r.index,r.values.length);assert.ok(plans.length>=roots);
 assert.equal(new Set(plans.map(p=>JSON.stringify(p.path[0]))).size,roots);
 return {entities,roots,nodes,elapsedMs,plans};
}
const key=(a:unknown)=>JSON.stringify(a);
const counter=(s:Game)=>(s.round-1)*6+s.turn;
const reveal=(a:Game,b:Game)=>a.rng!==b.rng||a.decks.some((d,i)=>d.length!==b.decks[i].length);

export async function game(core:NativeCore,baseline:NativeCore,task:any,
 request:(message:any)=>Promise<any>,emit:(message:any)=>void) {
 const config={seed:task.seed,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};
 let state=newGame(config),salt=task.seed|0,macro:any=null,started=0,diceStarted=false;
 const actions:Action[]=[],frames:any[]=[],macros:any[]=[];
 const begin=performance.now(),budget=task.kind==='train'?2000:5000;
 assert.ok(task.kind!=='train'||task.opponent==='self','Training must be 100% current selfplay');
 for(let iteration=0;state.phase!=='over';iteration++) {
  assert.ok(iteration<3000,'Unexpected game length');
  if(!macro){if(state.phase==='turn')diceStarted=true;
   const kind=state.phase==='round'||state.turn===6?'round-end':diceStarted?'dice':'setup';
   macro={kind,round:state.round,turn:state.turn,actor:state.actor,calls:0,coreMs:0,modelMs:0};started=performance.now();}
  const before=state,legal=core.actions(state);assert.ok(legal.length);
  const own=task.kind==='train'||state.actor===task.seat;
  let path:Action[];
  if(legal.length===1)path=[legal[0]];
  else if(own){
   // All choices within a dice action share the same wall-clock allowance.
   const remaining=Math.max(0,budget-(performance.now()-started));
   salt=(Math.imul(salt,1664525)+1013904223)|0;
   const p=candidates(core,state,remaining>100?task.extra:0,Math.min(40,Math.floor(remaining/10)),salt);
   const t=performance.now();
   const choice=await request({type:'act',id:task.id,entities:p.entities,actions:p.plans.map(x=>x.features),epsilon:task.epsilon});
   macro.modelMs+=performance.now()-t;macro.coreMs+=p.elapsedMs;macro.calls++;
   assert.equal(choice.version,task.version);assert.ok(Number.isInteger(choice.index)&&p.plans[choice.index]);
   const selected=p.plans[choice.index];path=selected.path;
   if(task.kind==='train')frames.push({board:p.entities,action:selected.features,actor:state.actor,
    boundary:selected.boundary,roots:p.roots,candidates:p.plans.length,q:choice.q,version:choice.version});
  }else{const d=baseline.choose(state);path=[d.action];macro.coreMs+=d.elapsedMs;}
  for(const action of path){
   assert.ok(core.actions(state).some(a=>key(a)===key(action)),'Illegal proposed move');
   const old=state;state=core.advance(state,action);actions.push(action);
   const done=macro.kind==='dice'?counter(state)!==counter(before)||state.phase==='over'||state.phase==='round':
    macro.kind==='round-end'?state.round!==macro.round||state.phase==='over':state.phase==='turn'||state.actor!==macro.actor;
   if(reveal(old,state)||done||state.actor!==old.actor)break;
  }
  const boundary=macro.kind==='dice'?counter(state)!==counter(before)||state.phase==='over'||state.phase==='round':
   macro.kind==='round-end'?state.round!==macro.round||state.phase==='over':state.phase==='turn'||state.actor!==macro.actor;
  if(boundary){macro.wallMs=performance.now()-started;macros.push(macro);macro=null;}
 }
 assert.equal(actions.filter(a=>a.type==='place').length,18);
 assert.equal(macros.filter(m=>m.kind==='dice').length,18);
 const scores=core.scores(state),winner=operation(core,state,19).n();
 // Every saved archive is replayed and scored by C++ before acceptance.
 let replayed=newGame(config);
 for(const action of actions){assert.ok(core.actions(replayed).some(a=>key(a)===key(action)));replayed=core.advance(replayed,action);}
 assert.equal(replayed.phase,'over');assert.deepEqual(core.scores(replayed),scores);
 // Replay was verified entirely in RAM. No actions, state snapshots or replay
 // payload leave the worker; selected training examples are transient IPC only.
 return {...task,scores,totals:scores.map(xs=>xs.reduce((a,b)=>a+b,0)),winner,frames,macros,
  duration:(performance.now()-begin)/1000};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const root=resolve(process.argv[2]),core=await instantiateCore(readFileSync(resolve(root,'core/after.wasm')));
 // A fresh baseline instance per game prevents a prior game's plan cache leaking.
 const strong=readFileSync('outputs/uct-uniform-20261107/frozen/strongest-legacy.wasm');
 const input=createInterface({input:process.stdin,crlfDelay:Infinity})[Symbol.asyncIterator]();
 const emit=(m:any)=>process.stdout.write(JSON.stringify(m)+'\n');
 while(true){const line=await input.next();if(line.done)break;let task:any;
  try{task=JSON.parse(line.value);const baseline=task.kind==='train'?core:await instantiateCore(strong);
   const result=await game(core,baseline,task,async m=>{emit(m);const reply=await input.next();if(reply.done)throw Error('Controller disconnected');return JSON.parse(reply.value);},emit);
   emit({type:'result',id:task.id,payload:deflateSync(Buffer.from(JSON.stringify(result))).toString('base64')});
  }catch(error){emit({type:'error',id:task?.id,error:String(error)});}
 }
}
