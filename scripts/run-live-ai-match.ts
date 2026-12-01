import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,renameSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {deflateSync,inflateSync} from 'node:zlib';
import {spawn} from 'node:child_process';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {uniformDecision} from './uct-uniform.ts';
import {macroTrace} from './macro-mcts.ts';
import {stochasticTrace} from './stochastic-mcts.ts';
import {roundHorizonTrace} from './round-horizon.ts';
import {terminalReviewTrace} from './terminal-review.ts';
import {neuralLeafTrace} from './neural-leaf-uct.ts';
import {prepareFixedOpening,restoreFixedOpening} from './fixed-opening.ts';
import type {FixedOpening} from './fixed-opening.ts';
import {wholeDieBudgetMs} from './live-match-budget.ts';
import type {Game,Action,Save} from '../src/game/types.ts';

const root=resolve(process.argv[2]??'outputs/ai-reward-match-20261111-2s');
const resume=process.argv.includes('--resume');
const protocol=JSON.parse(readFileSync(join(root,'protocol.json'),'utf8'));
const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');
const bytes=Object.fromEntries(protocol.builds.map((b:any)=>{
 const value=readFileSync(join(root,'cores',b.name+'.wasm'));assert.equal(sha(value),b.wasmSha256);return [b.name,value];
}));
const db=new DatabaseSync(join(root,'run.sqlite3'));
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS games(game INTEGER PRIMARY KEY,payload BLOB NOT NULL); CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY,game INTEGER,attempt INTEGER,error TEXT NOT NULL);');
if(protocol.fixedOpening)db.exec('CREATE TABLE IF NOT EXISTS openings(seed INTEGER PRIMARY KEY,payload BLOB NOT NULL);');
const savedRows=db.prepare('SELECT game,payload FROM games ORDER BY game').all();
assert.ok(resume||savedRows.length===0,'Preserve completed runs; use explicit --resume to continue');
const oldProtocol=db.prepare('SELECT value FROM metadata WHERE key=?').get('protocol');
if(resume&&oldProtocol)assert.deepEqual(JSON.parse(String(oldProtocol.value)),protocol,'Resume must preserve the exact experiment configuration');
const previousView=resume&&existsSync(join(root,'status.json'))?JSON.parse(readFileSync(join(root,'status.json'),'utf8')):null;
const startedAt=new Date().toISOString();
const view:any={status:'running',protocol,startedAt,updatedAt:startedAt,pid:process.pid,completed:0,wins:{new:0,old:0},games:protocol.matchups.map((g:any)=>({...g,status:'pending',history:[]})),currentGame:1};
if(resume){
 view.startedAt=previousView?.startedAt??startedAt;view.resumedAt=startedAt;
 for(const row of savedRows){
  const result=JSON.parse(inflateSync(row.payload as Uint8Array).toString()),task=protocol.matchups.find((g:any)=>g.game===result.game);
  assert.ok(task);assert.equal(task.seed,result.seed);assert.equal(task.newSeat,result.newSeat);
  assert.equal(result.macros.length,18);assert.ok(result.scores.every((s:number[])=>s.length===7));
  const history=result.history.map((h:any,i:number)=>({...h,actor:result.macros[i].actor,controller:result.macros[i].controller,round:result.macros[i].round,turn:result.macros[i].turn}));
  const old=previousView?.games.find((g:any)=>g.game===result.game);
  Object.assign(view.games[result.game-1],old??{},{...task,history,status:'complete',phase:'over',scores:result.scores,totals:result.totals,
   winnerController:result.winnerController,replay:result.replay,durationMs:result.durationMs,
   maximumMacroCoreMs:result.maximumMacroCoreMs,budgetWarnings:result.budgetWarnings});
  view.completed++;view.wins[result.winnerController]++;
 }
}
db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run('protocol',JSON.stringify(protocol));
function flush(){
 view.updatedAt=new Date().toISOString();
 writeFileSync(join(root,'status.tmp'),JSON.stringify(view));renameSync(join(root,'status.tmp'),join(root,'status.json'));
}
const guard=process.platform==='darwin'?spawn('caffeinate',['-dimsu','-w',String(process.pid)],{stdio:'ignore'}):null;
guard?.on('error',error=>{view.sleepGuardError=String(error);flush();});
view.sleepGuardPid=guard?.pid;flush();
const controller=(actor:number,seat:number)=>actor===seat?'new':'old';
const sum=(row:number[])=>row.reduce((a,b)=>a+b,0);
function publicView(state:Game,scores:number[][],seat:number){
 return {round:state.round,turn:state.turn,phase:state.phase,actor:state.actor,
  scores,totals:scores.map(sum),resources:state.players.map(p=>[p.food,p.iron,p.pearl,p.coin,p.seal]),
  pieces:state.players.map(p=>[p.courtiers.length,p.warriors.length,p.gardeners.length]),
  newScore:sum(scores[seat]),oldScore:sum(scores[1-seat])};
}
try{
 const openings=new Map<number,FixedOpening>();
 if(protocol.fixedOpening){
  const seeds=[...new Set<number>(protocol.matchups.map((g:any)=>g.seed))];
  view.status='preparing';view.preparation={completed:0,total:seeds.length,failedSeeds:[]};flush();
  if(protocol.fixedOpening.reuseExisting){
   view.preparation.reused=true;
   const control=await instantiateCore(bytes.old),candidate=await instantiateCore(bytes.new);
   for(const seed of seeds){
    const row=db.prepare('SELECT payload FROM openings WHERE seed=?').get(seed);
    assert.ok(row,'Missing imported fixed opening '+seed);
    const opening:FixedOpening=JSON.parse(inflateSync(row.payload as Uint8Array).toString());
    assert.equal(opening.seed,seed);
    assert.equal(opening.stateHash,protocol.fixedOpening.stateHashes[String(seed)]);
    restoreFixedOpening(opening,control,candidate);
    openings.set(seed,opening);view.preparation.completed++;view.preparation.currentSeed=seed;flush();
    console.log(JSON.stringify({openingReused:seed,stateHash:opening.stateHash}));
   }
  }else{
  assert.equal(protocol.fixedOpening.policy,'old');
  for(const seed of seeds){
   Object.assign(view.preparation,{currentSeed:seed,steps:0});
   for(let attempt=1;attempt<=3;attempt++){
    view.preparation.attempt=attempt;flush();
    try{
     const config={seed,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};
     const opening=await prepareFixedOpening(bytes.old,bytes.new,config,protocol.fixedOpening.budgetMs,decision=>{
      view.preparation.steps=decision.step+1;view.preparation.lastActor=decision.actor;flush();
     });
     db.prepare('INSERT OR REPLACE INTO openings VALUES(?,?)').run(seed,deflateSync(Buffer.from(JSON.stringify(opening))));
     openings.set(seed,opening);view.preparation.completed++;
     console.log(JSON.stringify({openingPrepared:seed,steps:opening.replay.actions.length,stateHash:opening.stateHash,spentMs:opening.spentMs}));
     delete view.preparation.error;flush();break;
    }catch(error){
     const message='Fixed opening: '+String(error);
     const game=protocol.matchups.find((g:any)=>g.seed===seed).game;
     db.prepare('INSERT INTO attempts(game,attempt,error) VALUES(?,?,?)').run(game,attempt,message);
     view.preparation.error=message;if(attempt===3)view.preparation.failedSeeds.push(seed);flush();
     console.error(JSON.stringify({openingSeed:seed,attempt,error:message}));
    }
   }
  }
  }
  view.status='running';view.preparation.finishedAt=new Date().toISOString();flush();
 }
 for(const task of protocol.matchups){
  const live=view.games[task.game-1];view.currentGame=task.game;
  if(live.status==='complete')continue;
  const opening=openings.get(task.seed);
  if(protocol.fixedOpening&&!opening){Object.assign(live,{status:'failed',error:'Could not prepare fixed opening after 3 attempts'});flush();continue;}
  for(let attempt=1;attempt<=3;attempt++){
   const [old,current,referee]=await Promise.all([instantiateCore(bytes.old),instantiateCore(bytes.new),instantiateCore(bytes.new)]);
   const config={seed:task.seed,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};
   let state=newGame(config);const actions:Action[]=[],decisions:any[]=[],macros:any[]=[];
   let macro:any=null;const begin=performance.now();
   delete live.error;
   delete live.lastMacro;delete live.lastAction;delete live.lastDecision;
   Object.assign(live,{status:'running',attempt,history:[],drafts:[],startedAt:new Date().toISOString(),...publicView(state,referee.scores(state),task.newSeat)});flush();
   try{
    if(opening){
     assert.deepEqual(opening.replay.config,config);
     state=restoreFixedOpening(opening,old,current);
     actions.push(...opening.replay.actions);decisions.push(...opening.decisions);
     Object.assign(live,{fixedOpeningHash:opening.stateHash,fixedOpeningSteps:actions.length,
      ...publicView(state,referee.scores(state),task.newSeat)});flush();
    }
    while(state.phase!=='over'){
     assert.ok(actions.length<1800,'Unexpected action-chain loop');
     if(!macro&&state.phase==='turn')macro={round:state.round,turn:state.turn,actor:state.actor,coreMs:0,wallMs:0,calls:0,startStep:actions.length,
      budgetMs:wholeDieBudgetMs(protocol,controller(state.actor,task.newSeat),state.round)};
     let action:Action;
     if(state.phase==='round')action={type:'next'};
     else{
      const who=controller(state.actor,task.newSeat);
      const budgetMs=macro?.budgetMs??protocol.budgetMs;
      view.thinking={controller:who,actor:state.actor,budgetMs,since:new Date().toISOString()};flush();
      const core=who==='new'?current:old;
      const build=protocol.builds.find((b:any)=>b.name===who),mode=build?.mode;
      const before=performance.now(),result=mode==='stochastic-mcts'||mode==='neural-uct'?uniformDecision(core,state,budgetMs):core.choose(state),wallMs=performance.now()-before;
      const trace=mode==='stochastic-mcts'?{macro:macroTrace(core,state),stochastic:stochasticTrace(core,state),
       horizon:build.horizonRound?roundHorizonTrace(core,state):undefined,
       terminalReview:build.terminalReview?terminalReviewTrace(core,state):undefined}:mode==='neural-uct'?{neuralLeaf:neuralLeafTrace(core,state)}:undefined;
      action=result.action;
      decisions.push({step:actions.length,actor:state.actor,round:state.round,turn:state.turn,phase:state.phase,controller:who,budgetMs,inDiceAction:!!macro,wallMs,...result,trace});
      live.lastDecision={controller:who,budgetMs,elapsedMs:result.elapsedMs,spentAfterMs:(result as any).spentAfterMs,
       iterations:(result as any).iterations,horizon:trace&&'horizon' in trace?trace.horizon:undefined,phase:state.phase};
      if(macro){macro.coreMs+=result.elapsedMs;macro.wallMs+=wallMs;macro.calls++;}
     }
     const label=formatAction(state,action).label;
     if(action.type==='draft')live.drafts.push({actor:state.actor,controller:controller(state.actor,task.newSeat),text:label,step:actions.length});
     const next=referee.advance(state,action);
     assert.deepEqual(old.advance(state,action),next,'Old C++ referee disagreement');
     assert.deepEqual(current.advance(state,action),next,'New C++ referee disagreement');
     actions.push(action);live.lastAction={controller:controller(state.actor,task.newSeat),text:label,step:actions.length};
     const scores=referee.scores(next);Object.assign(live,publicView(next,scores,task.newSeat));
     if(macro&&(next.turn!==macro.turn||next.round!==macro.round||next.phase==='round'||next.phase==='over')){
      macro.endStep=actions.length;macro.controller=controller(macro.actor,task.newSeat);macros.push(macro);
      live.history.push({move:macros.length,actor:macro.actor,controller:macro.controller,round:macro.round,turn:macro.turn,newScore:live.newScore,oldScore:live.oldScore});
      live.lastMacro=macro;macro=null;
     }
     state=next;view.thinking=null;flush();
     await new Promise<void>(done=>setImmediate(done));
    }
    assert.equal(actions.filter(a=>a.type==='place').length,18);assert.equal(macros.length,18);
    const scores=referee.scores(state);assert.deepEqual(old.scores(state),scores);assert.deepEqual(current.scores(state),scores);
    const totals=scores.map(sum),winner=totals[0]===totals[1]?state.order[0]:totals[0]>totals[1]?0:1;
    const replay:Save={version:1,rulesVersion:2,config,actions};
    let replayed=newGame(config);for(const a of actions)replayed=referee.advance(replayed,a);
    assert.deepEqual(replayed,state,'Complete replay mismatch');
    const result={...task,attempt,scores,totals,winner,winnerController:controller(winner,task.newSeat),replay,decisions,macros,
     fixedOpeningHash:opening?.stateHash,fixedOpeningSteps:opening?.replay.actions.length,history:live.history,durationMs:performance.now()-begin,
     maximumMacroCoreMs:Math.max(...macros.map(m=>m.coreMs)),budgetWarnings:macros.filter(m=>m.coreMs>(m.budgetMs??protocol.budgetMs)+50)};
    db.prepare('INSERT INTO games VALUES(?,?)').run(task.game,deflateSync(Buffer.from(JSON.stringify(result))));
    Object.assign(live,{status:'complete',winnerController:result.winnerController,replay,scores,totals,completedAt:new Date().toISOString(),durationMs:result.durationMs,maximumMacroCoreMs:result.maximumMacroCoreMs,budgetWarnings:result.budgetWarnings});
    view.completed++;view.wins[result.winnerController]++;flush();
    console.log(JSON.stringify({completed:task.game,new:totals[task.newSeat],old:totals[1-task.newSeat],winner:result.winnerController,maxMacroCoreMs:result.maximumMacroCoreMs}));break;
   }catch(error){
    const message=String(error);db.prepare('INSERT INTO attempts(game,attempt,error) VALUES(?,?,?)').run(task.game,attempt,message);
    Object.assign(live,{status:attempt<3?'retrying':'failed',error:message});view.thinking=null;flush();
    console.error(JSON.stringify({game:task.game,attempt,error:message}));
   }
  }
 }
 view.status=view.games.every((g:any)=>g.status==='complete')?'complete':'complete_with_errors';view.finishedAt=new Date().toISOString();view.thinking=null;flush();
 db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run('status',JSON.stringify(view));
}catch(error){view.status='failed';view.error=String(error);view.thinking=null;flush();throw error;}
finally{guard?.kill('SIGTERM');db.close();}
