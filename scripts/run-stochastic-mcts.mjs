// Complete-action-chain MCTS experiment; original C++ policy and terminal scores.
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {fork,spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {deflateSync,inflateSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from './uct-uniform.ts';
import {macroTrace} from './macro-mcts.ts';
import {stochasticTrace} from './stochastic-mcts.ts';
import {playPolicyGame} from './policy-selfplay.ts';
const worker=process.argv[2]==='worker',root=resolve(process.argv[worker?3:2]??'outputs/mcts-stochastic-20261108'),legacyMode=true;
const self=fileURLToPath(import.meta.url),sha=x=>createHash('sha256').update(x).digest('hex'),key=x=>JSON.stringify(x),pack=x=>deflateSync(Buffer.from(key(x))),unpack=x=>JSON.parse(inflateSync(x));
const readMeta=(db,k)=>JSON.parse(db.prepare('SELECT value FROM metadata WHERE key=?').get(k).value);
const meta=(db,k,v)=>db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run(k,key(v));
function frozen(db){for(const {name,sha256} of db.prepare('SELECT name,sha256 FROM sources WHERE kind=\'runtime\'').all())assert.equal(sha(readFileSync(name)),sha256,name);}

async function play(db,task){
 frozen(db);const protocol=readMeta(db,'protocol');const bytes=name=>{const row=db.prepare('SELECT bytes,sha256 FROM sources WHERE name=?').get(name);assert.equal(sha(row.bytes),row.sha256);return row.bytes;};
 const candidateBytes=bytes('candidate.wasm'),baselineBytes=bytes('baseline.wasm');assert.equal(sha(candidateBytes),protocol.candidateSha256);assert.equal(sha(baselineBytes),protocol.baselineSha256);
 const [candidate,baseline,referee]=await Promise.all([instantiateCore(candidateBytes),instantiateCore(baselineBytes),instantiateCore(baselineBytes)]);const decisions=[];let partial=null;
 const config={seed:task.seed,difficulty:'normal',humanFirst:true,yardSetup:'random'},begin=performance.now();
 const kernel={actions:s=>referee.actions(s),scores:s=>referee.scores(s),advance:(s,a)=>{const next=referee.advance(s,a);assert.deepEqual(candidate.advance(s,a),next);return next;},propose:(s,o)=>{
  const own=s.actor===task.candidateSeat,started=performance.now(),d=own?uniformDecision(candidate,s,o.totalMacroBudgetMs):baseline.choose(s);
  if(own){assert.equal(d.iterations,d.rollouts+d.terminalHits);if(d.roots.length){assert.equal(d.rootVisits,d.rootLeafVisits+d.roots.reduce((n,e)=>n+e.visits,0));assert.deepEqual(d.roots.map(e=>key(e.action)).sort(),referee.actions(s).map(key).sort());}}
  if(own&&protocol.mode==='stochastic'){const r=candidate.run(s,14).reader;assert.equal(r.n(),1);d.legacy={rootPlans:r.n(),candidateChains:r.n(),heuristicActions:r.n(),rollouts:r.n(),policyTransitions:r.n(),heuristicFallbacks:r.n()};assert.equal(r.index,r.values.length);}
  if(own){d.macro=macroTrace(candidate,s);d.stochastic=stochasticTrace(candidate,s);}
  decisions.push({step:s.steps,actor:s.actor,phase:s.phase,round:s.round,turn:s.turn,controller:own?(protocol.mode==='stochastic'?'stochastic-mcts':'pure-uct'):'legacy-1041',totalMacroBudgetMs:o.totalMacroBudgetMs,wallMs:performance.now()-started,...d});
  return {stateFeatures:[],stateHash:[],candidates:[{boundary:0,logit:0,probability:1,prefix:[d.action],actionFeatures:[]}],chosenIndex:0,nodes:d.nodes,elapsedMs:d.elapsedMs,remainingBeforeMs:d.remainingBeforeMs??0,remainingAfterMs:d.remainingAfterMs??0,legalRootCount:d.roots?.length??0,representedRootCount:d.roots?.length??0};
 }};
 const played=await playPolicyGame({initialState:newGame(config),kernel,policyModelSha256:protocol.mode==='stochastic'?'stochastic-legacy-strategy-mcts-no-network':'pure-uct-no-model',coreSha256:protocol.candidateSha256,batchPlanSha256:sha(key(protocol)),actionBudgetMs:5000,temperature:1,
  onBoundary:(checkpoint,state)=>{partial={id:task.id,replay:{version:1,rulesVersion:2,config,actions:checkpoint.actions},scores:referee.scores(state),phase:state.phase,round:state.round,turn:state.turn};process.send({type:'partial',id:task.id,payload:pack(partial).toString('base64')});}});
 assert.ok(played.complete);const scores=referee.scores(played.state);assert.deepEqual(candidate.scores(played.state),scores);const totals=scores.map(xs=>xs.reduce((a,b)=>a+b,0)),dice=played.checkpoint.macros.filter(m=>m.kind==='dice');assert.equal(dice.length,18);
 const payload={...task,scores,totals,config,replay:{version:1,rulesVersion:2,config,actions:played.checkpoint.actions},macros:played.checkpoint.macros,decisions,execution:played.checkpoint.records.map(r=>({actor:r.actor,macroId:r.macroId,step:r.step,coreElapsedMs:r.coreElapsedMs,executedPrefix:r.executedPrefix,revealed:r.revealed})),
  maxCoreMs:Math.max(...dice.map(m=>m.coreMs)),maxWallMs:Math.max(...dice.map(m=>m.wallMs)),durationSeconds:(performance.now()-begin)/1000,cppTransitions:played.checkpoint.actions.length};
 payload.samplingAccepted=payload.maxCoreMs<=5080;payload.timingWarnings=dice.filter(m=>m.coreMs>5080||m.wallMs>5150);
 return payload;
}

if(worker){
 const db=new DatabaseSync(resolve(root,'run.sqlite3'));frozen(db);
 process.on('message',async task=>{try{const p=await play(db,task);process.send({type:'result',id:task.id,payload:pack(p).toString('base64')});}catch(error){process.send({type:'fatal',id:task.id,error:String(error),stack:error.stack});}});
 process.on('disconnect',()=>{db.close();process.exit(0);});
}else{
 mkdirSync(root,{recursive:true});const db=new DatabaseSync(resolve(root,'run.sqlite3'));db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sources(name TEXT PRIMARY KEY,kind TEXT NOT NULL,sha256 TEXT NOT NULL,bytes BLOB NOT NULL); CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY,seed INTEGER,candidate_seat INTEGER,summary TEXT NOT NULL,payload BLOB NOT NULL); CREATE TABLE IF NOT EXISTS partials(id TEXT PRIMARY KEY,payload BLOB NOT NULL); CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY,game_id TEXT,attempt INTEGER,reason TEXT,payload BLOB);');
 if(!db.prepare("SELECT 1 FROM metadata WHERE key='protocol'").get()){
  const archived=legacyMode?resolve(root,'core'):resolve('outputs/uct-uniform-20261107/core'),build=JSON.parse(readFileSync(resolve(archived,'manifest.json'))),source=readFileSync(resolve(archived,legacyMode?'stochastic-mcts.cpp':'uct-uniform.cpp')),wasm=readFileSync(resolve(archived,'after.wasm'));
  assert.equal(sha(source),build.sourceSha256);assert.equal(sha(wasm),build.wasmSha256);assert.equal(sha(readFileSync('native/white_castle.cpp')),build.parentSourceSha256);assert.equal(sha(readFileSync('src/game/wasm/white-castle.wasm')),build.productionWasmSha256);assert.equal(sha(readFileSync(legacyMode?'scripts/macro-mcts.hpp':'scripts/uct-uniform.hpp')),build.headerSha256);assert.equal(sha(readFileSync('scripts/stochastic-prefix.hpp')),build.samplerSha256);assert.equal(sha(readFileSync('scripts/stochastic-macro.hpp')),build.hooksSha256);
  for(const forbidden of legacyMode?['convincinglyWorse(','Action search(','rlWeights','rlPriors','offlineFuture']:['resourceValueAt(','effectValue(','planTurn(','positionValue(','rankNodes(','rlWeights','rlPriors','offlineFuture'])assert.ok(!source.toString().includes(forbidden),forbidden);
  const legacy=readFileSync('outputs/uct-uniform-20261107/frozen/strongest-legacy.wasm');assert.equal(sha(legacy),'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6');
  const protocol={experiment:legacyMode?'mcts-stochastic-strategy-20261108-v0':'mcts-restart-20261108-pure-uct-v0',mode:legacyMode?'stochastic':'uniform',seeds:legacyMode?[130001000,130001001,130001002,130001003,130001004]:[130000000,130000001,130000002,130000003,130000004],games:10,independentOpenings:5,swappedSeats:true,budgetMs:5000,workers:4,maximumAttempts:3,
   candidateSha256:sha(wasm),baselineSha256:sha(legacy),sourceSha256:sha(source),productionSha256:build.productionWasmSha256,explorationScoreUnits:20,
   selection:'Enumerate every legal atomic action, visit unseen edges first, then UCT Q + 20 sqrt(2 ln(N+1)/n); maximize/minimize according to actual actor',
   rollout:'Uniform random legal actions for both actors to actual terminal; discarded incomplete simulations; no network or partial-state estimate',
   reward:'Actual C++ terminal score difference in root-player viewpoint, ties zero',finalChoice:'Most visited root edge, mean-margin tie break; exact chance-free solved subtrees use proven terminal minimax',
   budget:'One shared 5s complete dice action including exchanges, payment, resources and rewards; first-call reserve up to600ms, replan reserve up to100ms; caches/forced/exact solves may return early; no iteration/node quota',
   hiddenInformation:'Fresh canonical hidden-world sample per iteration, public-observation children; game-specific prototype, not a claim of full general ISMCTS',
   setup:'Same pure UCT controls setup and round-end choices; reference uses archived strongest normal AI',
   rules:'Verified engineering C++ rules, legal actions, transitions and seven-component scores only; TS used for opening preparation, bridge and orchestration',
   purpose:'Fresh starting benchmark for incremental MCTS improvements; no model fitting or production replacement',registeredAt:new Date().toISOString()};
  if(legacyMode){const validation=JSON.parse(readFileSync(resolve(root,'validation.json')));assert.equal(validation.status,'pass');protocol.selection='Complete action-chain public prefixes as UCT edges; distinct legal first-action coverage before alternative chains; same exploration scale20 and decaying legacy bias; actor viewpoint unchanged';protocol.rollout='Unchanged archived legacy rollout, normal width16, complete action-chain beam and original greedy fallback for both actors; terminal rewards only, unfinished simulations discarded';protocol.reward='Actual terminal score margin with same archived ±0.25 initiative tiebreak';protocol.setup='Legacy-strategy MCTS also controls setup and round-end choices';protocol.purpose='Supplement unchanged macro-action MCTS proposals with conditional Gumbel-Top-k sequence sampling; legacy value, root planner, UCT, coverage and terminal rollout unchanged; no model fitting';protocol.finalChoice='Most visited complete-chain branch, mean score tie break; proposal subsets are never treated as solved minimax';protocol.macroBoundary='Entire dice action or first random reveal/actor boundary, whichever happens first; small choices execute the selected cached prefix in the same shared budget';protocol.parentExperiment='mcts-macro-20261108';protocol.stochastic=build.stochastic;protocol.transplanted=build.transplanted;meta(db,'validation',validation);}
  db.exec('BEGIN');const save=db.prepare('INSERT INTO sources VALUES(?,?,?,?)');for(const [name,kind,bytes]of [['candidate.cpp','archive',source],['candidate.wasm','archive',wasm],['candidate-manifest.json','archive',readFileSync(resolve(archived,'manifest.json'))],['baseline.wasm','archive',legacy],['baseline.cpp','archive',readFileSync('outputs/uct-uniform-20261107/frozen/strongest-legacy.cpp')],...['scripts/run-stochastic-mcts.mjs','scripts/macro-mcts.ts','scripts/macro-mcts.hpp','scripts/uct-uniform.ts','scripts/policy-selfplay.ts','scripts/value-batch-plan.mjs','src/game/wasm/bridge.ts','src/game/types.ts','src/game/data.ts','src/game/engine.ts','src/game/yards.ts'].map(name=>[name,'runtime',readFileSync(name)])])save.run(name,kind,sha(bytes),bytes);
  if(legacyMode)for(const name of ['scripts/build-stochastic-mcts.mjs','scripts/check-stochastic-mcts.mjs','scripts/stochastic-prefix.hpp','scripts/stochastic-macro.hpp','scripts/stochastic-mcts.ts','tests/stochastic-prefix.cpp']){const bytes=readFileSync(name);save.run(name,'runtime',sha(bytes),bytes);}
  meta(db,'protocol',protocol);meta(db,'build',build);meta(db,'status',{status:'ready',completed:0});db.exec('COMMIT');
 }
 frozen(db);const protocol=readMeta(db,'protocol'),tasks=protocol.seeds.flatMap((seed,i)=>[0,1].map(candidateSeat=>({id:`stochastic-uct-${seed}-${candidateSeat}`,index:i*2+candidateSeat+1,seed,candidateSeat}))).filter(t=>!db.prepare('SELECT 1 FROM games WHERE id=?').get(t.id));
 const guard=spawn('/usr/bin/caffeinate',['-ims','-w',String(process.pid)],{stdio:'ignore'}),children=new Set();let cursor=0;
 meta(db,'status',{status:'running',pid:process.pid,caffeinatePid:guard.pid,completed:10-tasks.length,expected:10,startedAt:new Date().toISOString()});
 function makeWorker(){const child=fork(self,['worker',root],{execArgv:['--experimental-strip-types'],stdio:['ignore','ignore','pipe','ipc']});children.add(child);child.errorTail='';child.stderr.on('data',b=>{child.errorTail=(child.errorTail+b).slice(-8000);});child.on('error',()=>{});return child;}
 function run(child,task){return new Promise(resolveJob=>{let finished=false;const finish=result=>{if(finished)return;finished=true;clearTimeout(timer);child.off('message',onMessage);child.off('exit',onExit);resolveJob(result);};const onExit=(code,signal)=>finish({error:`worker exited ${code}/${signal}: ${child.errorTail}`});const onMessage=m=>{if(m.id!==task.id)return;if(m.type==='partial')db.prepare('INSERT OR REPLACE INTO partials VALUES(?,?)').run(task.id,Buffer.from(m.payload,'base64'));else if(m.type==='result')finish({payload:Buffer.from(m.payload,'base64')});else if(m.type==='fatal')finish({error:m.error,stack:m.stack});};const timer=setTimeout(()=>{finish({error:'Game exceeded six-minute watchdog'});child.kill('SIGTERM');},360000);child.on('message',onMessage);child.once('exit',onExit);try{child.send(task);}catch(error){finish({error:String(error)});}});}
 async function loop(){let child=makeWorker();const errors=[];while(cursor<tasks.length){const task=tasks[cursor++];let accepted=false;for(let attempt=1;attempt<=protocol.maximumAttempts;attempt++){
   const outcome=await run(child,task);if(outcome.payload){const p=unpack(outcome.payload);assert.equal(p.id,task.id);if(p.samplingAccepted){const summary={id:p.id,index:p.index,seed:p.seed,candidateSeat:p.candidateSeat,scores:p.scores,totals:p.totals,margin:p.totals[p.candidateSeat]-p.totals[1-p.candidateSeat],maxCoreMs:p.maxCoreMs,maxWallMs:p.maxWallMs,durationSeconds:p.durationSeconds};db.exec('BEGIN');db.prepare('INSERT INTO games VALUES(?,?,?,?,?)').run(p.id,p.seed,p.candidateSeat,key(summary),outcome.payload);db.prepare('DELETE FROM partials WHERE id=?').run(p.id);db.exec('COMMIT');const count=db.prepare('SELECT COUNT(*) AS n FROM games').get().n;meta(db,'status',{...readMeta(db,'status'),completed:count,updatedAt:new Date().toISOString()});console.log(key({completed:count,...summary}));accepted=true;break;}}
   const evidence=outcome.payload??db.prepare('SELECT payload FROM partials WHERE id=?').get(task.id)?.payload??null;db.prepare('INSERT INTO attempts(game_id,attempt,reason,payload) VALUES(?,?,?,?)').run(task.id,attempt,outcome.error??'core-budget-overrun',evidence);console.log(key({retry:task.id,attempt,error:outcome.error??'core-budget-overrun'}));child.kill('SIGTERM');children.delete(child);child=makeWorker();
  }if(!accepted)errors.push(task.id);}return errors;}
 try{const errors=(await Promise.all(Array.from({length:Math.min(protocol.workers,tasks.length)},()=>loop()))).flat();assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n,10,`Incomplete games: ${errors}`);meta(db,'status',{...readMeta(db,'status'),status:'complete',completed:10,finishedAt:new Date().toISOString()});}
 catch(error){meta(db,'status',{...readMeta(db,'status'),status:'failed',error:String(error)});throw error;}
 finally{for(const child of children){child.disconnect?.();child.kill('SIGTERM');}guard.kill('SIGTERM');db.close();}
}
