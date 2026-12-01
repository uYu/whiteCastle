import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
const here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'..'),out=resolve(here,'crossplay');
mkdirSync(out,{recursive:true});
const {instantiateCore}=await import(pathToFileURL(resolve(root,'executor/src/game/wasm/bridge.ts')));
const {newGame}=await import(pathToFileURL(resolve(root,'executor/src/game/engine.ts')));
const {playPolicyGame,policyCandidates}=await import(pathToFileURL(resolve(root,'executor/scripts/policy-selfplay.ts')));
const sha=b=>createHash('sha256').update(b).digest('hex');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const last=JSON.parse(readFileSync(resolve(root,'overnight-status.json'))).completedBatches;
const paths=[resolve(root,'initial/after.wasm'),resolve(root,`checkpoints/generation-${String(last).padStart(4,'0')}/after.wasm`)];
const bytes=paths.map(p=>readFileSync(p)),hashes=bytes.map(sha);
const games=[];let transitions=0;
for(let pair=0;pair<5;pair++)for(let swap=0;swap<2;swap++){
  const seed=6100000+pair,newSeat=swap;
  // A fresh instance per game also resets each core's C++ macro-budget cache.
  const cores=await Promise.all(bytes.map(b=>instantiateCore(b)));
  const ref=await instantiateCore(bytes[0],()=>0);
  const kernel={actions:s=>ref.actions(s),advance:(s,a)=>ref.advance(s,a),scores:s=>ref.scores(s),
    propose:(s,o)=>policyCandidates(cores[s.actor===newSeat?1:0],s,o)};
  const config={seed,difficulty:'normal',humanFirst:true,yardSetup:'random'};
  const played=await playPolicyGame({initialState:newGame(config),kernel,policyModelSha256:'overnight-paired-evaluation-common-rng-v1',
    coreSha256:hashes.join(':'),batchPlanSha256:'fresh-five-openings-two-seat-assignments',
    actionBudgetMs:5000,temperature:1,probabilityPolicy:'flat-v1'});
  assert.ok(played.complete);
  const scores=ref.scores(played.state),totals=scores.map(r=>r.reduce((a,b)=>a+b,0));
  let replay=newGame(config);
  for(const a of played.checkpoint.actions){
    assert.ok(ref.actions(replay).some(x=>JSON.stringify(x)===JSON.stringify(a)));
    replay=ref.advance(replay,a);transitions++;
  }
  assert.equal(replay.phase,'over');assert.deepEqual(ref.scores(replay),scores);
  const macros=played.checkpoint.macros.filter(m=>m.kind==='dice');assert.equal(macros.length,18);
  assert.ok(macros.some(m=>m.coreMs>0),'Policy inference must use the real deadline clock');
  assert.ok(macros.every(m=>m.coreMs<=5050));
  assert.ok(played.checkpoint.records.every(r=>r.legalRootCount===r.representedRootCount));
  for(const r of played.checkpoint.records)r.actorCoreSha256=hashes[r.actor===newSeat?1:0];
  const tag=`game-${seed}-new-seat-${newSeat}`;
  const save={rulesVersion:2,config,actions:played.checkpoint.actions};
  const replayBytes=Buffer.from(JSON.stringify(save));
  writeFileSync(resolve(out,tag+'.json'),replayBytes);
  writeFileSync(resolve(out,tag+'.data.json.gz'),gzipSync(JSON.stringify({purpose:'evaluation-only',training:false,
    inputCores:hashes,newSeat,config,...played.checkpoint}),{level:6}));
  const game={seed,newSeat,scores:totals,newScore:totals[newSeat],oldScore:totals[1-newSeat],margin:totals[newSeat]-totals[1-newSeat],
    breakdown:scores.map(r=>Object.fromEntries(labels.map((k,i)=>[k,r[i]]))),replay:tag+'.json',replaySha256:sha(replayBytes),
    diceMacros:macros.length,maximumMacroCoreMs:Math.max(...macros.map(m=>m.coreMs))};
  games.push(game);console.log(JSON.stringify(game));
}
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const result={purpose:'Fresh old-vs-final policy cross-play, not baseline training',games:10,uniqueOpenings:5,
  swappedModelSeats:true,temperature:1,completeDiceActionBudgetMs:5000,candidatePolicy:'prefix-v1',probabilityPolicy:'flat-v1',
  old:'Night-run starting policy (previous generation 3)',new:`Night-run final generation ${last}`,corePaths:paths,coreSha256:hashes,
  newWins:games.filter(g=>g.margin>0).length,draws:games.filter(g=>g.margin===0).length,newLosses:games.filter(g=>g.margin<0).length,
  newMean:mean(games.map(g=>g.newScore)),oldMean:mean(games.map(g=>g.oldScore)),meanMargin:mean(games.map(g=>g.margin)),
  pairedMeanMargins:Array.from({length:5},(_,i)=>mean(games.slice(i*2,i*2+2).map(g=>g.margin))),
  cppReplayTransitions:transitions,allSevenScoreComponentsChecked:true,allLegalFirstActionsRepresented:true,
  limits:'Only five independent openings and stochastic policy sampling. Exploratory comparison, not a reliable population win-rate estimate.',results:games};
writeFileSync(resolve(out,'results.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,results:undefined}));
