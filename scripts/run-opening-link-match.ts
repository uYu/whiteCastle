import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,renameSync,mkdirSync,existsSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {chooseOpeningLink} from './opening-link.ts';
import type {Game,Action,Save} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/opening-link-match-20261117-10s');
const protocol=JSON.parse(read(join(root,'protocol.json'),'utf8'));
const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');
const atomic=(path:string,x:any)=>{write(path+'.tmp',JSON.stringify(x));renameSync(path+'.tmp',path);};
const sum=(x:number[])=>x.reduce((a,b)=>a+b,0);
for(const d of ['games','replays','checkpoints'])mkdirSync(join(root,d),{recursive:true});
const role=(actor:number,seat:number)=>actor===seat?'new':'old';
const res=['food','iron','pearl','coin','seal'] as const;
function snapshot(s:Game,actor:number){const p=s.players[actor];return {resources:res.map(r=>p[r]),people:[p.courtiers.length,p.warriors.length,p.gardeners.length],floors:p.courtiers.reduce((n,c)=>n+c.floor,0),point:p.point,influence:p.influence,card:p.card.id,lanterns:p.lanterns.length,favors:s.daimyo.taken.filter(x=>x===actor).length};}
const workerIndex=process.argv.indexOf('--worker');
if(workerIndex>=0){
 const worker=Number(process.argv[workerIndex+1]),batch=Number(process.argv[workerIndex+2]);
 const bytes:any={};for(const b of protocol.builds){bytes[b.name]=read(join(root,'cores',b.name+'.wasm'));assert.equal(sha(bytes[b.name]),b.wasmSha256);}
 const live:any={worker,batch,pid:process.pid,status:'starting'};
 const flush=()=>{live.updatedAt=new Date().toISOString();atomic(join(root,`worker-${worker}.json`),live);};flush();
 try{
 for(const task of protocol.matchups.filter((g:any)=>g.batch===batch&&(g.game-1)%protocol.workers===worker)){
  if(existsSync(join(root,'games',`game-${task.game}.json`)))continue;
  const cores:any={old:await instantiateCore(bytes.old),new:await instantiateCore(bytes.new)},ref=await instantiateCore(bytes.old);
  const config={seed:task.seed,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};
  let state=newGame(config),macro:any=null;const actions:Action[]=[],decisions:any[]=[],macros:any[]=[],history:any[]=[];
  const started=performance.now();Object.assign(live,{...task,status:'running',macros:0,steps:0,startedAt:new Date().toISOString()});flush();
  while(state.phase!=='over'){
   assert.ok(actions.length<1800,'Action loop');
   if(!macro&&state.phase==='turn')macro={actor:state.actor,controller:role(state.actor,task.newSeat),round:state.round,turn:state.turn,startStep:actions.length,start:snapshot(state,state.actor),gain:res.map(()=>0),actions:[],labels:[],coreMs:0,wallMs:0,cpuMs:0,calls:0};
   let action:Action;
   if(state.phase==='round')action={type:'next'};
   else{
    const controller=role(state.actor,task.newSeat),useV2=controller==='new'&&state.round===1;
    Object.assign(live,{round:state.round,turn:state.turn,phase:state.phase,actor:state.actor,controller,search:useV2?'v2':'default',thinkingSince:new Date().toISOString()});flush();
    const cpu=process.cpuUsage(),begin=performance.now();
    const result=useV2?chooseOpeningLink(cores[controller],state):cores[controller].choose(state);
    const wallMs=performance.now()-begin,used=process.cpuUsage(cpu),cpuMs=(used.user+used.system)/1000;
    action=result.action;
    // Keep complete candidate and feasibility logs for later diagnosis.
    decisions.push({step:actions.length,actor:state.actor,round:state.round,turn:state.turn,phase:state.phase,controller,search:useV2?'v2':'default',wallMs,cpuMs,...result});
    if(useV2)assert.ok((result as any).diagnostics.spentAfter<=10050,'v2 shared allowance exceeded');
    if(macro){macro.coreMs+=result.elapsedMs;macro.wallMs+=wallMs;macro.cpuMs+=cpuMs;macro.calls++;}
    live.lastDecision={elapsedMs:result.elapsedMs,wallMs,cpuMs,cpuRatio:cpuMs/wallMs};
   }
   const before=macro?snapshot(state,macro.actor):null,label=formatAction(state,action).label;
   const next=ref.advance(state,action);
   assert.deepEqual(cores.old.advance(state,action),next,'Default rule mismatch');
   assert.deepEqual(cores.new.advance(state,action),next,'v2 rule mismatch');
   actions.push(action);
   if(macro){
    macro.actions.push(action);macro.labels.push(label);const after=snapshot(next,macro.actor);res.forEach((_,i)=>macro.gain[i]+=Math.max(0,after.resources[i]-before!.resources[i]));
    if(next.turn!==macro.turn||next.round!==macro.round||next.phase==='round'||next.phase==='over'){
     macro.end=after;macro.endStep=actions.length;macro.main=after.people.some((x:number,i:number)=>x>macro.start.people[i])||after.floors>macro.start.floors;
     macro.other=after.point>macro.start.point||after.influence>macro.start.influence||after.card!==macro.start.card||after.lanterns>macro.start.lanterns||after.favors>macro.start.favors;
     macro.resource=!macro.main&&!macro.other&&macro.gain.some((x:number)=>x>0);
     macro.category=macro.main?'主行动':macro.resource?'只拿资源':macro.other?'其他进展':'无上述进展';
     assert.ok(macro.coreMs<=10050,`Whole dice allowance exceeded: ${macro.coreMs}`);
     macros.push(macro);history.push({round:macro.round,turn:macro.turn,actor:macro.actor,controller:macro.controller,category:macro.category,scores:ref.scores(next)});macro=null;
    }
   }
   state=next;Object.assign(live,{steps:actions.length,macros:macros.length,lastAction:label,thinkingSince:null,scores:ref.scores(state),history});flush();
   atomic(join(root,'checkpoints',`game-${task.game}.json`),{...task,replay:{version:1,rulesVersion:2,config,actions},macros,phase:state.phase,round:state.round,turn:state.turn});
  }
  assert.equal(macros.length,18);assert.equal(actions.filter(a=>a.type==='place').length,18);
  const scores=ref.scores(state);assert.deepEqual(cores.new.scores(state),scores);assert.deepEqual(cores.old.scores(state),scores);
  const totals=scores.map(sum),winner=totals[0]===totals[1]?state.order[0]:totals[0]>totals[1]?0:1;
  const replay:Save={version:1,rulesVersion:2,config,actions};let replayed=newGame(config);for(const a of actions)replayed=ref.advance(replayed,a);assert.deepEqual(replayed,state);
  const result={...task,scores,totals,winner,winnerController:role(winner,task.newSeat),equalScore:totals[0]===totals[1],replay,macros,decisions,history,durationMs:performance.now()-started,cppReplayVerified:true,maximumMacroCoreMs:Math.max(...macros.map(m=>m.coreMs))};
  atomic(join(root,'replays',`game-${task.game}.json`),replay);atomic(join(root,'games',`game-${task.game}.json`),result);
  Object.assign(live,{status:'game_complete',totals,winner:result.winnerController});flush();
  console.log(JSON.stringify({game:task.game,batch,seed:task.seed,v2:totals[task.newSeat],default:totals[1-task.newSeat],winner:result.winnerController,maximumMacroCoreMs:result.maximumMacroCoreMs}));
 }
 live.status='complete';flush();
 }catch(error){live.status='failed';live.error=String(error);flush();throw error;}
}else{
 assert.equal(JSON.parse(read(join(root,'checks.json'),'utf8')).fullRoundBudgetParity,true);
 const guard=process.platform==='darwin'?spawn('caffeinate',['-dimsu','-w',String(process.pid)],{stdio:'ignore'}):null;guard?.on('error',()=>{});
 const startedAt=new Date().toISOString();let status='running',error:string|undefined;
 function report(){
  const games=readdirSync(join(root,'games')).filter(f=>/^game-\d+\.json$/.test(f)).map(f=>JSON.parse(read(join(root,'games',f),'utf8'))).sort((a,b)=>a.game-b.game);
  const workers=Array.from({length:protocol.workers},(_,i)=>{try{return JSON.parse(read(join(root,`worker-${i}.json`),'utf8'));}catch{return null;}});
  const rows=games.flatMap(g=>[0,1].map(actor=>({game:g.game,batch:g.batch,seed:g.seed,actor,controller:role(actor,g.newSeat),scores:g.scores[actor],total:g.totals[actor],resource:g.macros.filter((m:any)=>m.actor===actor&&m.round===1&&m.resource).length,main:g.macros.filter((m:any)=>m.actor===actor&&m.round===1&&m.main).length})));
  const summaries=['new','old'].map(controller=>{const mine=rows.filter(r=>r.controller===controller);return {controller,games:mine.length,wins:games.filter(g=>g.winnerController===controller).length,meanScore:mine.length?mine.reduce((s,r)=>s+r.total,0)/mine.length:null,firstRoundMacros:mine.length*3,resource:mine.reduce((s,r)=>s+r.resource,0),main:mine.reduce((s,r)=>s+r.main,0),allResourceGames:mine.filter(r=>r.resource===3).length,allNoMainGames:mine.filter(r=>r.main===0).length};});
  const timing=games.flatMap(g=>g.decisions.filter((d:any)=>d.wallMs>1000));
  const cpuRatio=timing.length?timing.reduce((s,d)=>s+d.cpuMs,0)/timing.reduce((s,d)=>s+d.wallMs,0):null;
  const view={status,error,startedAt,updatedAt:new Date().toISOString(),pid:process.pid,completed:games.length,total:50,protocol,workers,summaries,equalScoreGames:games.filter(g=>g.equalScore).length,cpuRatio,lowCpuDecisions:timing.filter(d=>d.cpuMs/d.wallMs<.8).length,rows,games:games.map(({decisions,replay,...g})=>({...g,replayPath:`replays/game-${g.game}.json`,recordPath:`games/game-${g.game}.json`}))};
  atomic(join(root,'status.json'),view);
  write(join(root,'scores.csv'),[['game','batch','seed','seat','version',...protocol.scoreLabels,'total','round1_resource_only','round1_main'],...rows.map(r=>[r.game,r.batch,r.seed,r.actor,protocol.labels[r.controller],...r.scores,r.total,r.resource,r.main])].map(r=>r.join(',')).join('\n')+'\n');
  return view;
 }
 try{
  for(let batch=1;batch<=5;batch++){
   console.log(JSON.stringify({startingBatch:batch}));
   const children=Array.from({length:protocol.workers},(_,worker)=>spawn(process.execPath,['--experimental-strip-types','scripts/run-opening-link-match.ts',root,'--worker',String(worker),String(batch)],{stdio:'inherit'}));
   const timer=setInterval(report,2000);
   try{await Promise.all(children.map(child=>new Promise<void>((done,fail)=>{child.once('error',fail);child.once('exit',code=>code===0?done():fail(Error('Worker exited '+code)));})));}finally{clearInterval(timer);}
   const view=report();assert.equal(view.completed,batch*10,'Batch incomplete');console.log(JSON.stringify({batchComplete:batch,summaries:view.summaries,cpuRatio:view.cpuRatio}));
  }
  status='complete';report();
 }catch(e){status='failed';error=String(e);report();throw e;}finally{guard?.kill();}
}
