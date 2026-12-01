import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,appendFileSync,renameSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {e1Decision,e1Probe} from './e1-value-cutoff.ts';
import {offlineValue} from './uct-value-offline.ts';
import type {Action,Game,Save} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/value-cutoff-e1-20261115');
const sha=(x:any)=>createHash('sha256').update(x).digest('hex');
const freeze=JSON.parse(read(join(root,'freeze.json'),'utf8'));
for(const file of freeze.files)assert.equal(sha(read(file.path)),file.sha256,`Frozen file changed: ${file.path}`);
assert.equal(JSON.parse(read(join(root,'qualification.json'),'utf8')).status,'passed');
assert.ok(!existsSync(join(root,'run-started.json')),'No automatic retries or restarts');
write(join(root,'run-started.json'),JSON.stringify({at:new Date().toISOString(),pid:process.pid,freezeSha256:sha(read(join(root,'freeze.json')))}));
for(const dir of ['replays','games','observations','partial'])mkdirSync(join(root,dir),{recursive:true});
const bytes=read(join(root,'cores/common.wasm')),a0bytes=read(join(root,'cores/a0.wasm'));
const status:any={status:'running',stage:'offline_gate',completed:0,games:[],startedAt:new Date().toISOString(),pid:process.pid};
const atomic=(path:string,data:any)=>{write(path+'.tmp',JSON.stringify(data,null,2));renameSync(path+'.tmp',path);};
const flush=()=>{status.updatedAt=new Date().toISOString();atomic(join(root,'status.json'),status);};flush();
const guard=process.platform==='darwin'?spawn('caffeinate',['-dimsu','-w',String(process.pid)],{stdio:'ignore'}):null;
guard?.on('error',e=>{status.sleepGuardError=String(e);flush();});
const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
const results:any[]=[];
async function game(stage:string,id:number,seed:number,vSeat:number|null){
 const [c0,c1,ref,a0]=await Promise.all([instantiateCore(bytes),instantiateCore(bytes),instantiateCore(bytes),instantiateCore(a0bytes)]);
 const config={seed,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const,dieSetup:'random-v1' as const};
 let state=newGame(config),macro:any=null,macroId=0,setup=true,observation:Game|null=null;
 const actions:Action[]=[],decisions:any[]=[],macros:any[]=[],setupSpent=[0,0];
 const setupIds=[++macroId,++macroId];
 const key=`${stage}-${String(id).padStart(2,'0')}`,begin=performance.now();
 status.current={key,id,seed,vSeat,phase:state.phase,round:state.round,turn:state.turn,step:0};flush();
 while(state.phase!=='over'){
  assert.ok(actions.length<1800,'Action-chain loop');
  if(state.phase==='turn'&&setup)setup=false;
  if(state.round===3&&state.turn===0&&state.phase==='turn'&&state.pending.length===0&&observation===null){
   observation=structuredClone(state);atomic(join(root,'observations',key+'.json'),observation);
  }
  if(!setup&&!macro){
   assert.ok(state.phase==='turn'||state.phase==='round','Unowned action chain');
   macro={id:++macroId,kind:state.phase==='round'?'settlement':'dice',round:state.round,turn:state.turn,actor:state.actor,spentMs:0,coreMs:0,startStep:actions.length,calls:0};
  }
  let action:Action;
  if(state.phase==='round')action={type:'next'};
  else{
   const actor=state.actor,mode=vSeat===actor?1:0,core=actor===0?c0:c1;
   const spent:number=setup?setupSpent[actor]:macro.spentMs,token=setup?setupIds[actor]:macro.id;
   const start=performance.now(),d=e1Decision(core,state,mode,token,spent,5000),trace=e1Probe(core,state,29);
   const elapsed=performance.now()-start;
   assert.equal(trace[0],1);assert.equal(trace[3],0,'Invalid horizon leaf');assert.equal(trace[4],0,'Invalid macro path');assert.equal(trace[5],0,'Live planner pool leak');
   if(mode===0)assert.equal(trace[1],0,'B-H must never use model in search');
   assert.equal(d.spentBeforeMs,spent,'Outer shared budget was refreshed');
   assert.equal(trace[7],mode,'Frozen controller mode');
   const entry={step:actions.length,actor,mode,macro:token,setup,wallMs:elapsed,...d,trace};decisions.push(entry);
   if(setup)setupSpent[actor]+=elapsed;else{macro.spentMs+=elapsed;macro.coreMs+=d.elapsedMs;macro.calls++;}
   const consumed=setup?setupSpent[actor]:macro.spentMs;
   appendFileSync(join(root,'partial',key+'.decisions.ndjson'),JSON.stringify(entry)+'\n');
   assert.ok(consumed<=5050,`Hard macro budget alarm ${consumed}ms token${token}`);
   action=d.action;
  }
  assert.ok(ref.actions(state).some(a=>JSON.stringify(a)===JSON.stringify(action)),'Illegal action');
  const next:Game=ref.advance(state,action);assert.deepEqual(a0.advance(state,action),next,'Current C++ rule disagreement');
  actions.push(action);appendFileSync(join(root,'partial',key+'.actions.ndjson'),JSON.stringify(action)+'\n');
  // Always leave a directly loadable checkpoint if execution stops midgame.
  atomic(join(root,'partial',key+'.json'),{version:1,rulesVersion:2,config,actions});
  if(macro){
   const done=macro.kind==='settlement'?(next.phase==='turn'||next.phase==='over'):
    (next.round!==macro.round||next.turn!==macro.turn||next.phase==='round'||next.phase==='over');
   if(done){macro.endStep=actions.length;macros.push(macro);macro=null;}
  }
  state=next;
  Object.assign(status.current,{phase:state.phase,round:state.round,turn:state.turn,step:actions.length,macro:macro?{...macro}:null,setupSpent});flush();
  await new Promise<void>(done=>setImmediate(done));
 }
 assert.ok(observation,'Missing actual round-3 initial observation');
 assert.equal(actions.filter(a=>a.type==='place').length,18);assert.equal(macros.filter(m=>m.kind==='dice').length,18);
 const scores=ref.scores(state);assert.deepEqual(a0.scores(state),scores);
 const replay:Save={version:1,rulesVersion:2,config,actions};
 let replayed=newGame(config);for(const a of actions)replayed=a0.advance(replayed,a);
 assert.deepEqual(replayed,state,'Full current C++ replay mismatch');
 const totals=scores.map(sum),winner=totals[0]===totals[1]?state.order[0]:totals[0]>totals[1]?0:1;
 const result={key,stage,id,seed,vSeat,scores,totals,winner,replayPath:`replays/${key}.json`,cppReplayVerified:true,
  durationMs:performance.now()-begin,setupSpent,macros,decisions,budgetWarnings:[...macros.filter(m=>m.spentMs>5000),...setupSpent.flatMap((spentMs,actor)=>spentMs>5000?[{kind:'setup',actor,spentMs}]:[])]};
 atomic(join(root,result.replayPath),replay);atomic(join(root,'games',key+'.json'),result);
 results.push(result);status.games.push({key,stage,id,seed,vSeat,scores,totals,winner,budgetWarnings:result.budgetWarnings,cppReplayVerified:true,replayPath:result.replayPath});
 status.completed++;flush();console.log(JSON.stringify({completed:key,seed,scores,totals,maxMacroMs:Math.max(...macros.map(m=>m.spentMs)),budgetWarnings:result.budgetWarnings.length}));
 return result;
}
function rng(seed:number){let x=seed>>>0;return()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return (x>>>0)/4294967296;};}
const rmse=(xs:number[])=>Math.sqrt(xs.reduce((a,b)=>a+b,0)/xs.length);
try{
 for(let i=1;i<=30;i++)await game('offline',i,810000+i,null);
 // No model error analysis until every sealed selfplay game is completed and replayed.
 status.stage='offline_analysis';flush();
 const inference=await instantiateCore(bytes),rows:any[]=[];
 for(const g of results){
  const s=JSON.parse(read(join(root,'observations',g.key+'.json'),'utf8'));
  assert.equal(s.round,3);assert.equal(s.turn,0);assert.equal(s.phase,'turn');assert.equal(s.pending.length,0);
  const v=offlineValue(inference,s),legacy=e1Probe(inference,s,30)[0],target=g.totals[0]-g.totals[1];
  rows.push({seed:g.seed,target,learned:v.prediction0,legacy,current:v.current,learnedSE:(v.prediction0-target)**2,legacySE:(legacy-target)**2,currentSE:(v.current-target)**2});
 }
 const metrics={learned:rmse(rows.map(x=>x.learnedSE)),legacy:rmse(rows.map(x=>x.legacySE)),current:rmse(rows.map(x=>x.currentSE))};
 const random=rng(20261115),bootstrap:number[]=[];
 for(let b=0;b<20000;b++){const sample=Array.from({length:30},()=>rows[Math.floor(random()*30)]);bootstrap.push(rmse(sample.map(x=>x.legacySE))-rmse(sample.map(x=>x.learnedSE)));}
 bootstrap.sort((a,b)=>a-b);const quantile=(q:number)=>{const p=q*(bootstrap.length-1),lo=Math.floor(p);return bootstrap[lo]+(bootstrap[Math.ceil(p)]-bootstrap[lo])*(p-lo);};
 const ci=[quantile(.025),quantile(.975)];
 const budgetPass=results.every(g=>g.budgetWarnings.length===0);
 const pass=metrics.learned<metrics.legacy&&metrics.learned<metrics.current&&ci[0]>0&&budgetPass;
 const offline={status:pass?'passed':'failed',budgetPass,rows,rmse:metrics,improvement:metrics.legacy-metrics.learned,bootstrapCI95:ci,resamples:20000,analysisSeed:20261115};
 atomic(join(root,'offline-analysis.json'),offline);status.offline=offline;
 if(pass){
  status.stage='match_gate';flush();
  for(let i=1;i<=10;i++)await game('match',i,820000+Math.ceil(i/2),(i-1)%2);
  const gs=results.filter(g=>g.stage==='match'),pairs=Array.from({length:5},(_,i)=>gs.slice(i*2,i*2+2).map(g=>g.totals[g.vSeat]-g.totals[1-g.vSeat]).reduce((a,b)=>a+b,0)/2);
  const mean=pairs.reduce((a,b)=>a+b,0)/5,se=Math.sqrt(pairs.reduce((a,b)=>a+(b-mean)**2,0)/4/5),ci=[mean-2.776445105*se,mean+2.776445105*se];
  const coverage=gs.every(g=>g.decisions.filter((d:any)=>!d.cacheHit).every((d:any)=>d.roots.every((r:any)=>r.visits>0)));
  const match={pairs,mean,ci95:ci,wins:gs.filter(g=>g.winner===g.vSeat).length,coveragePass:coverage,budgetPass:gs.every(g=>g.budgetWarnings.length===0),pass:mean>0&&ci[0]>0&&coverage&&gs.every(g=>g.budgetWarnings.length===0)};
  atomic(join(root,'match-analysis.json'),match);status.match=match;
 }
 status.status='complete';status.stage=pass?'match_gate_complete':'stopped_at_offline_gate';status.finishedAt=new Date().toISOString();delete status.current;flush();
}catch(e){status.status='failed';status.error=String(e);status.finishedAt=new Date().toISOString();flush();console.error(e);process.exitCode=1;}
finally{guard?.kill('SIGTERM');}
