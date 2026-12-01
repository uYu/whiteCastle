// Offline root re-search: fifty archived draft states, no new match play.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,renameSync,mkdirSync,existsSync,copyFileSync as copy,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {instantiateCore,Codec,Reader,encodeAction,CAP} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {chooseOpeningLink,replayOpeningExample} from './opening-link.ts';
import type {Game,Action} from '../src/game/types.ts';
const out=resolve(process.argv[2]??'outputs/opening-select-value-20261118'),source=resolve('outputs/opening-link-match-20261117-10s');
const build=JSON.parse(read(join(out,'build.json'),'utf8')),prior=JSON.parse(read(join(source,'protocol.json'),'utf8'));
const sha=(x:Uint8Array|string)=>createHash('sha256').update(x).digest('hex'),sum=(x:number[])=>x.reduce((a,b)=>a+b,0);
const atomic=(path:string,x:any)=>{write(path+'.tmp',JSON.stringify(x));renameSync(path+'.tmp',path);};
for(const dir of ['roots','cases','replays','archives'])mkdirSync(join(out,dir),{recursive:true});
const bytes:any={};for(const b of build.builds){bytes[b.name]=read(join(out,'cores',b.name+'.wasm'));assert.equal(sha(bytes[b.name]),b.wasmSha256);}
const audit=await instantiateCore(bytes.audit);
function sampledRoot(root:Game,salt:number){
 const codec=new Codec(root),input=codec.encode();input.push(salt,0);assert.ok(input.length<CAP);
 new Float64Array(audit.exports.memory.buffer,audit.exports.input_ptr(),input.length).set(input);
 const n=audit.exports.run(7,input.length,1);assert.ok(n>0&&n<CAP);
 const r=new Reader(new Float64Array(audit.exports.memory.buffer,audit.exports.output_ptr(),n).slice());const s=codec.decode(r);assert.equal(r.index,r.values.length);return s;
}
const resources=['food','iron','pearl','coin','seal'] as const;
const snap=(s:Game,p:number)=>{const x=s.players[p];return {resources:resources.map(k=>x[k]),people:[x.courtiers.length,x.warriors.length,x.gardeners.length],floors:x.courtiers.reduce((a,c)=>a+c.floor,0),card:x.card.id,point:x.point,influence:x.influence,lanterns:x.lanterns.length,favors:s.daimyo.taken.filter(x=>x===p).length};};
function replayPlan(root:Game,salt:number,actions:Action[]){
 let state=sampledRoot(root,salt),macro:any=null,setup:any=null;const macros:any[]=[],drafts:any[]=[];
 for(let step=0;step<actions.length;step++){
  if(!setup&&state.phase==='turn')setup={players:[0,1].map(p=>snap(state,p)),scores:audit.scores(state)};
  if(!macro&&state.phase==='turn')macro={actor:state.actor,turn:state.turn,start:snap(state,state.actor),gain:[0,0,0,0,0],actions:[],labels:[]};
  const action=actions[step],before=macro?snap(state,macro.actor):null;
  if(action.type==='draft')drafts.push({actor:state.actor,card:state.starts[action.index]});
  const label=formatAction(state,action).label,next=audit.advance(state,action);
  if(macro){macro.actions.push(action);macro.labels.push(label);const after=snap(next,macro.actor);resources.forEach((_,i)=>macro.gain[i]+=Math.max(0,after.resources[i]-before!.resources[i]));
   if(next.turn!==macro.turn||next.round!==state.round||next.phase==='round'){
    macro.end=after;macro.main=after.people.some((x:number,i:number)=>x>macro.start.people[i])||after.floors>macro.start.floors;
    const other=after.card!==macro.start.card||after.point>macro.start.point||after.influence>macro.start.influence||after.lanterns>macro.start.lanterns||after.favors>macro.start.favors;
    macro.resource=!macro.main&&!other&&macro.gain.some((x:number)=>x>0);macros.push(macro);macro=null;
   }
  }state=next;
 }
 assert.equal(state.round,2);assert.equal(state.turn,0);assert.equal(state.phase,'turn');assert.equal(state.pending.length,0);assert.equal(macros.length,6);assert.ok(setup);
 return {setup,drafts,macros,endState:state,scores:audit.scores(state)};
}
const workerAt=process.argv.indexOf('--worker');
if(workerAt>=0){
 const worker=Number(process.argv[workerAt+1]);
 const protocol=JSON.parse(read(join(out,'protocol.json'),'utf8'));
 const status:any={worker,pid:process.pid,status:'running'};const flush=()=>{status.updatedAt=new Date().toISOString();atomic(join(out,`worker-${worker}.json`),status);};
 try{
 for(const task of protocol.cases.filter((t:any)=>(t.game-1)%protocol.workers===worker)){
  if(existsSync(join(out,'cases',`case-${task.game}.json`)))continue;
  const record=JSON.parse(read(join(out,'roots',`case-${task.game}.json`),'utf8')),root:Game=record.state;
  const variants:any={};const order=task.game%2?['old','new']:['new','old'];
  for(const variant of order){
   Object.assign(status,{game:task.game,seed:task.seed,variant,phase:'search',since:new Date().toISOString()});flush();
   const core=await instantiateCore(bytes[variant]);const cpu=process.cpuUsage(),begin=performance.now();
   const result=chooseOpeningLink(core,root),wallMs=performance.now()-begin,used=process.cpuUsage(cpu),cpuMs=(used.user+used.system)/1000;
   const t=result.diagnostics;assert.equal(t.spentBefore,0);assert.ok(t.spentAfter<=10050);assert.equal(t.rootUseful,t.rootCovered);
   for(const action of audit.actions(root))assert.ok(result.candidates.some(c=>JSON.stringify(c.path[0])===JSON.stringify(action)&&c.visits>0),'All draft first actions must receive samples');
   const chosen=result.candidates[t.chosen];assert.ok(chosen.example.length);assert.equal(chosen.example.filter(a=>a.type==='place').length,6);
   const expected=replayOpeningExample(core,root,chosen),parsed=replayPlan(root,chosen.exampleSalt,chosen.example);
   assert.deepEqual(parsed.scores,audit.scores(expected));assert.deepEqual(new Codec(parsed.endState).encode(),new Codec(expected).encode());
   // Both chosen public setup prefixes also execute on the exact same
   // sampled world (salt zero). Future example worlds are logged separately.
   let publicEnd=sampledRoot(root,0);for(const a of chosen.path)publicEnd=audit.advance(publicEnd,a);
   const selectedFirst=chosen.path[0];assert.equal(selectedFirst.type,'draft');
   variants[variant]={variant,...result,wallMs,cpuMs,cpuRatio:cpuMs/wallMs,parsed,selectedCard:root.starts[selectedFirst.index],commonWorldPrefixEnd:{players:[0,1].map(p=>snap(publicEnd,p)),scores:audit.scores(publicEnd)},rootSha256:record.rootSha256};
   atomic(join(out,'replays',`${variant}-${task.game}.json`),{schema:1,kind:'archived-root-sampled-opening-plan',core:variant,rootFile:`roots/case-${task.game}.json`,rootSha256:record.rootSha256,salt:chosen.exampleSalt,actions:chosen.example,expectedRound2StartScores:parsed.scores,stopsAt:'round2 start after round1 settlement; never continues to terminal'});
   Object.assign(status,{phase:'replayed',simulations:t.simulations,chosen:t.chosen,chosenProfit:t.chosenProfit,cpuRatio:cpuMs/wallMs});flush();
  }
  atomic(join(out,'cases',`case-${task.game}.json`),{...task,actor:root.actor,rootSha256:record.rootSha256,variants});
  console.log(JSON.stringify({case:task.game,seed:task.seed,cardChanged:variants.old.selectedCard.id!==variants.new.selectedCard.id,oldSimulations:variants.old.diagnostics.simulations,newSimulations:variants.new.diagnostics.simulations}));
 }
 status.status='complete';flush();
 }catch(error){status.status='failed';status.error=String(error);flush();throw error;}
}else{
 assert.equal(JSON.parse(read(join(out,'checks.json'),'utf8')).fullRoundBudgetParity,true);
 if(!existsSync(join(out,'protocol.json'))){
  const inputs:any[]=[],cases:any[]=[];
  const inputManifest=JSON.parse(read(join(source,'manifest.json'),'utf8'));for(const f of inputManifest.files)assert.equal(sha(read(join(source,f.path))),f.sha256);
  for(const task of prior.matchups){
   const file=join(source,'games',`game-${task.game}.json`),g=JSON.parse(read(file,'utf8'));inputs.push({file,sha256:sha(read(file))});
   const d=g.decisions.find((d:any)=>d.controller==='new'&&d.phase==='draft');assert.ok(d);
   let state=newGame(g.replay.config);for(const a of g.replay.actions.slice(0,d.step))state=audit.advance(state,a);
   assert.equal(state.phase,'draft');assert.equal(state.actor,task.newSeat);
   const rootSha256=sha(JSON.stringify(state));atomic(join(out,'roots',`case-${task.game}.json`),{...task,sourceStep:d.step,rootSha256,state,sourcePrefix:g.replay.actions.slice(0,d.step)});
   copy(join(source,'replays',`game-${task.game}.json`),join(out,'archives',`game-${task.game}.json`));
   cases.push({...task,rootSha256,sourceStep:d.step});
  }
  copy(join(source,'scores.csv'),join(out,'archived-terminal-scores.csv'));
  atomic(join(out,'protocol.json'),{schema:1,cases,caseCount:50,batchSize:10,budgetMs:10000,workers:2,labels:{old:'旧v2',new:'价值分配版'},method:'Paired cold-tree root search on the exact archived v2 draft decision state from each of 50 old games. Both variants share real-clock 10000ms setup allowance, with original 600ms reserve. Alternate execution order per root. Search builds differ only in openingSelect. Replay chosen public setup prefix on common salt zero; replay the already-produced complete first-round example on its recorded salt. Stop at round2 start, never play a new complete game.',limitations:'Selected full examples can have different hidden-world salts across variants; their score/main-action statistics are descriptive plans, not paired realized outcomes, terminal score improvements or win rates. Original 50 complete-match terminal score tables and replays are retained.',inputs});
 }
 const guard=process.platform==='darwin'?spawn('caffeinate',['-dimsu','-w',String(process.pid)],{stdio:'ignore'}):null;guard?.on('error',()=>{});
 let state='running',error:string|undefined;const startedAt=new Date().toISOString();
 const refresh=()=>{
  const complete=readdirSync(join(out,'cases')).filter(f=>/^case-\d+\.json$/.test(f)).length;
  const workers=[0,1].map(i=>{try{return JSON.parse(read(join(out,`worker-${i}.json`),'utf8'));}catch{return null;}});
  atomic(join(out,'status.json'),{status:state,error,startedAt,updatedAt:new Date().toISOString(),completed:complete,total:50,batchesComplete:Math.floor(complete/10),workers});
 };
 const timer=setInterval(refresh,2000);refresh();
 try{
  const children=[0,1].map(worker=>spawn(process.execPath,['--experimental-strip-types','scripts/run-opening-select-value.ts',out,'--worker',String(worker)],{stdio:'inherit'}));
  await Promise.all(children.map(child=>new Promise<void>((done,fail)=>{child.once('error',fail);child.once('exit',code=>code===0?done():fail(Error('Worker exit '+code)));})));
  assert.equal(readdirSync(join(out,'cases')).filter(f=>/^case-\d+\.json$/.test(f)).length,50);state='complete';
 }catch(e){state='failed';error=String(e);throw e;}finally{clearInterval(timer);refresh();guard?.kill();}
}
