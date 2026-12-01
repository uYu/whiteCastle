// Orchestration only. All game rules, world sampling and observations are C++.
import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {createInterface} from 'node:readline';import {deflateSync} from 'node:zlib';
import {instantiateCore,Codec,encodeAction} from '../src/game/wasm/bridge.ts';
import type {Game,Action} from '../src/game/types.ts';import {newGame} from '../src/game/engine.ts';
import {operation,candidates} from './douzero-worker.ts';
const root=resolve(process.argv[2]),core=await instantiateCore(readFileSync(resolve(root,'core/after.wasm')));
const lines=createInterface({input:process.stdin,crlfDelay:Infinity}),input=lines[Symbol.asyncIterator]();
const emit=(m:any)=>process.stdout.write(JSON.stringify(m)+'\n');
const compressed=(type:string,value:any)=>emit({type,payload:deflateSync(Buffer.from(JSON.stringify(value))).toString('base64')});
const key=(x:unknown)=>JSON.stringify(x);
const reveal=(a:Game,b:Game)=>a.rng!==b.rng||a.decks.some((d,i)=>d.length!==b.decks[i].length);
const boundary=(a:Game,b:Game)=>b.phase==='over'||b.phase==='round'||a.actor!==b.actor||a.turn!==b.turn||a.round!==b.round||(a.phase==='draft'&&b.phase==='turn');
function entity(r:any){return Array.from({length:r.n()},()=>Array.from({length:20},()=>r.n()));}
const board=(s:Game,ego:number)=>entity(operation(core,s,22,[ego]));
function world(s:Game,salt:number){const codec=new Codec(s);codec.encode();return codec.decode(operation(core,s,20,[salt>>>0]));}
function after(s:Game,path:Action[],salt:number,worlds=2){const r=operation(core,s,21,[s.actor,worlds,salt>>>0,path.length,...path.flatMap(encodeAction)]);assert.equal(r.n(),worlds);const result=Array.from({length:worlds},()=>entity(r));assert.equal(r.index,r.values.length);return result;}
function apply(s:Game,path:Action[]){const original=s;for(const a of path){assert.ok(core.actions(s).some(x=>key(x)===key(a)));const next=core.advance(s,a),done=reveal(s,next)||boundary(original,next);s=next;if(done)break;}return s;}

if(process.argv.includes('--check')){
 const frozen=await instantiateCore(readFileSync('outputs/douzero-action-links-20261109/core/after.wasm'));
 let s=newGame({seed:925031,difficulty:'normal',humanFirst:true,yardSetup:'random'}),checked=0;
 const start=performance.now();
 while(s.phase!=='over'){
  const legal=core.actions(s);assert.deepEqual(legal,frozen.actions(s));
  const proposals=candidates(core,s,0,40,checked+1);
  for(const p of proposals.plans.slice(0,2)){
   const actual=after(s,p.path,991),hidden=structuredClone(s);hidden.rng^=777;hidden.config.seed+=99;hidden.decks.forEach(d=>d.reverse());
   assert.deepEqual(actual,after(hidden,p.path,991));
   for(let w=0;w<2;w++)assert.deepEqual(actual[w],board(apply(world(s,(991^Math.imul(w+1,0x85ebca6b))>>>0),p.path),s.actor));
  }
  const a=legal[(checked*13+5)%legal.length];const next=core.advance(s,a);assert.deepEqual(next,frozen.advance(s,a));s=next;checked++;
 }
 assert.deepEqual(core.scores(s),frozen.scores(s));
 emit({checkedStates:checked,hiddenPermutationInvariant:true,sampledAfterstatesMatchActualBranches:true,cppRulesUnchanged:true,seconds:(performance.now()-start)/1000});lines.close();
}else{
 let task:any;
 try{
  task=JSON.parse((await input.next()).value!);let salt=task.seed|0;
  const random=()=>{salt=(Math.imul(salt,1664525)+1013904223)|0;return (salt>>>0)/4294967296;};
  const baseline=task.kind==='eval'?await instantiateCore(readFileSync('outputs/uct-uniform-20261107/frozen/strongest-legacy.wasm')):core;
  const request=async(value:any)=>{compressed('act',value);const reply=await input.next();if(reply.done)throw Error('Controller disconnected');const choice=JSON.parse(reply.value);assert.equal(choice.version,task.version);return choice;};
  let usedFork=false,branches=0,fallbacks=0,maxMacroMs=0;const pairRecords:any[]=[],allFrames:any[]=[];
  const forkAt=Math.floor(random()*18);let primaryDice=0;
  async function finish(initial:Game,primary:boolean){
   let s=initial,macroActive=false,macroStart=0,dice=false;const frames:any[]=[],actions:Action[]=[];
   for(let step=0;s.phase!=='over';step++){
    assert.ok(step<3000);const before=s,legal=core.actions(s);assert.ok(legal.length);
    if(!macroActive){macroStart=performance.now();macroActive=true;dice=s.phase==='turn'||(!primary&&s.phase==='resolve'&&s.turn<6);}
    const own=task.kind==='train'||s.actor===task.seat;let path:Action[];
    if(legal.length===1)path=[legal[0]];
    else if(own){
     const budget=task.kind==='train'?2000:5000,remaining=Math.max(0,budget-(performance.now()-macroStart));
     random();const p=candidates(core,s,remaining>200?32:0,Math.min(40,Math.floor(remaining/10)),salt);
     const sampleSalt=salt>>>0;
     let choice:any;
     if(remaining<250){choice={index:Math.floor(random()*p.plans.length),fallback:true};fallbacks++;}
     else{
      const boards=p.plans.map(x=>after(s,x.path,sampleSalt,2));
      choice=await request({boards,epsilon:task.kind==='train'?task.epsilon:0,deadlineMs:Date.now()+Math.max(0,budget-(performance.now()-macroStart)-150),id:task.id,nonce:sampleSalt});
      assert.ok(p.plans[choice.index]);if(choice.fallback)fallbacks++;
     }
     const index=choice.index;path=p.plans[index].path;
     // One fork per primary game; never recursively fork a continuation.
     if(primary&&task.kind==='train'&&!usedFork&&s.phase==='turn'&&primaryDice>=forkAt&&p.plans.length>1){
      const paused=performance.now();usedFork=true;
      let alternative=Math.floor(random()*(p.plans.length-1));if(alternative>=index)alternative++;
      const common=(sampleSalt^0x85ebca6b)>>>0,ego=s.actor,results:any[]=[];
      for(const pick of [index,alternative]){
       const initialWorld=world(s,common),endpoint=apply(initialWorld,p.plans[pick].path);
       const b=board(endpoint,ego),result=await finish(endpoint,false);branches++;
       allFrames.push({board:b,actor:ego,winner:result.winner});results.push({board:b,won:result.winner===ego});
      }
      pairRecords.push({a:results[0].board,b:results[1].board,label:Number(results[0].won)-Number(results[1].won)});
      macroStart+=performance.now()-paused;
     }
    }else path=[baseline.choose(s).action];
    const ego=s.actor;s=apply(s,path);actions.push(...path);
    // Candidate paths stop on the same boundary as apply(). Unique/legacy paths
    // contain one step. Thus actions is an exact, C++-replayable RAM archive.
    if(own&&task.kind==='train'&&legal.length>1)frames.push({board:board(s,ego),actor:ego});
    if(boundary(before,s)){
     if(dice){const elapsed=performance.now()-macroStart;maxMacroMs=Math.max(maxMacroMs,elapsed);if(primary)primaryDice++;}
     macroActive=false;
    }
   }
   const scores=core.scores(s),winner=operation(core,s,19).n();
   let replay=initial;for(const a of actions)replay=core.advance(replay,a);assert.equal(replay.phase,'over');assert.deepEqual(core.scores(replay),scores);
   if(task.kind==='train')for(const f of frames)allFrames.push({...f,winner});
   return {scores,winner,actions};
  }
  const config={seed:task.seed,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};
  const started=performance.now(),result=await finish(newGame(config),true);
  assert.equal(result.actions.filter(a=>a.type==='place').length,18);
  assert.ok(maxMacroMs<=(task.kind==='train'?2250:5250),'Full dice budget exceeded');
  compressed('result',{...task,scores:result.scores,totals:result.scores.map(x=>x.reduce((a,b)=>a+b,0)),winner:result.winner,
   frames:allFrames,pairs:pairRecords,branches,fallbacks,maxMacroMs,duration:(performance.now()-started)/1000,
   ...(task.kind==='eval'?{config,replay:result.actions}:{})});
 }catch(error){emit({type:'error',id:task?.id,errorType:error instanceof Error?error.name:'Error'});process.exitCode=1;}
 lines.close();
}
