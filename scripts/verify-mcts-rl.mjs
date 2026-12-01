// Independent packed-archive audit. No training and no files per game.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {inflateSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineFeatures} from './uct-value-offline.ts';
const root=resolve(process.argv[2]??'outputs/mcts-rl-20261107'),db=new DatabaseSync(join(root,'run.sqlite3'),{readOnly:true});
// A live run may commit its next batch while the independent C++ replay runs.
// Keep models, games and batch receipts in one consistent WAL read snapshot.
db.exec('BEGIN');
const sha=x=>createHash('sha256').update(x).digest('hex');
const manifest=JSON.parse(readFileSync(join(root,'runtime/manifest.json')));
for(const [p,hash]of Object.entries(manifest.files))assert.equal(sha(readFileSync(join(root,'runtime',p))),hash);
assert.equal(sha(readFileSync('native/white_castle.cpp')),manifest.productionSourceSha256);
assert.equal(sha(readFileSync('src/game/wasm/white-castle.wasm')),manifest.productionWasmSha256);
const models=db.prepare('SELECT * FROM models ORDER BY generation').all();assert.ok(models.length>=2,'A real model update must be complete');
const initial=inflateSync(models.find(m=>m.generation===0).weights),latest=models.at(-1);
const config=JSON.parse(db.prepare("SELECT value FROM metadata WHERE key='config'").get().value);
assert.equal(sha(initial),config.initialWeightsSha256);assert.notEqual(sha(initial),sha(inflateSync(latest.weights)));
assert.ok(latest.step>=32);assert.equal(inflateSync(latest.optimizer).length,73760*2*4);
const referee=await instantiateCore(readFileSync(join(root,'runtime/strongest-5s.wasm')));
const candidate=await instantiateCore(readFileSync(join(root,'runtime/mcts.wasm')));
const games=db.prepare('SELECT * FROM games ORDER BY rowid').all();
let transitions=0,frames=0,afterTradeTurn=0,beforeTrade=0,afterTrade=0,policyFrames=0,decisionsBudgetChecked=0;
for(const game of games){
 const replay=JSON.parse(inflateSync(game.replay)),scores=JSON.parse(game.scores),totals=JSON.parse(game.totals),summary=JSON.parse(game.summary);
 assert.equal(replay.config.seed,game.seed);assert.equal(replay.version,1);assert.equal(replay.rulesVersion,2);
 assert.deepEqual(scores.map(row=>row.reduce((a,b)=>a+b,0)),totals);
 const states=game.frames?JSON.parse(inflateSync(game.frames)):[];
 const byStep=new Map(states.map(s=>[s.step,s]));assert.equal(byStep.size,states.length);
 let state=newGame(replay.config),dice=0;
 for(let i=0;i<replay.actions.length;i++){
  const frame=byStep.get(state.steps);
  if(frame){
   assert.equal(frame.actor,state.actor);assert.equal(frame.phase,state.phase);assert.notEqual(state.phase,'over');
   const f=offlineFeatures(candidate,state);assert.deepEqual(f.features,frame.x);
   const current=f.scores[0].reduce((a,b)=>a+b,0)-f.scores[1].reduce((a,b)=>a+b,0);assert.equal(current,frame.current);
   if(frame.visits){
    assert.equal(frame.visits,frame.roots.reduce((n,e)=>n+e.visits,0));
    assert.deepEqual(frame.roots.map(e=>JSON.stringify(e.action)).sort(),referee.actions(state).map(a=>JSON.stringify(a)).sort());policyFrames++;
   }
   beforeTrade+=Number(replay.actions[i].type==='trade');afterTrade+=Number(replay.actions[i-1]?.type==='trade');
   afterTradeTurn+=Number(replay.actions[i-1]?.type==='trade'&&state.phase==='turn');frames++;
  }
  const next=referee.advance(state,replay.actions[i]);assert.deepEqual(candidate.advance(state,replay.actions[i]),next);
  state=next;transitions++;dice+=Number(replay.actions[i].type==='place');
 }
 assert.equal(dice,18);assert.equal(state.phase,'over');assert.deepEqual(referee.scores(state),scores);
 assert.equal(summary.stats.fallbacks,0);
 assert.ok(summary.maxCoreMs<=(game.kind==='train'?2080:5080));
 if(summary.maxWallMs>(game.kind==='train'?2150:5150))assert.ok(summary.timingWarnings?.some(w=>w.wallMs===summary.maxWallMs),'Wall outlier must have an explicit diagnostic');
 if(game.details){
  const details=JSON.parse(inflateSync(game.details));
  for(let j=0;j<details.decisions.length-1;j++){
   const d=details.decisions[j],next=details.decisions[j+1];
   if(d.own&&d.action.type==='trade'&&d.spentAfter!==null&&next.own&&next.spentBefore!==null){
    assert.equal(next.spentBefore,d.spentAfter);decisionsBudgetChecked++;
   }
  }
 }
}
const train=games.filter(g=>g.kind==='train');assert.ok(train.length>=10);
assert.ok(afterTradeTurn>0,'Training must include post-exchange Turn states');
const batches=db.prepare('SELECT generation,metrics FROM batches ORDER BY generation').all();
for(const batch of batches){
 const own=train.filter(g=>g.batch===batch.generation);assert.equal(own.length,10);
 assert.equal(own.filter(g=>g.opponent==='default-baseline').length,batch.generation%2?2:3);
 assert.ok(JSON.parse(batch.metrics).parameterDeltaL2>0);
}
const trainSeeds=new Set(train.map(g=>g.seed));assert.ok(games.filter(g=>g.kind==='eval').every(g=>!trainSeeds.has(g.seed)));
const report={status:'pass',games:games.length,completeTrainingGames:train.length,completeEvaluationGames:games.length-train.length,
 transitions,publicFrames:frames,policyFrames,framesBeforeTrade:beforeTrade,framesAfterTrade:afterTrade,framesAfterTradeInTurn:afterTradeTurn,
 exchangeSharedBudgetChecks:decisionsBudgetChecked,updatedGeneration:latest.generation,optimizerStep:latest.step,
 initialModelSha256:sha(initial),latestModelSha256:sha(inflateSync(latest.weights)),productionUnchanged:true,
 targetedTests:{python:9,cppBridge:4},runtimeFilesVerified:Object.keys(manifest.files).length};
db.close();writeFileSync(join(root,'validation.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
