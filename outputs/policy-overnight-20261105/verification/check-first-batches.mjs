// Read-only real-executor smoke: inspect/replay only the first two batches.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const destination=dirname(fileURLToPath(import.meta.url)),root=resolve(destination,'..');
const read=file=>JSON.parse(readFileSync(file,'utf8'));
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const key=value=>JSON.stringify(value);
const config=read(resolve(root,'overnight-config.json')),status=read(resolve(root,'overnight-status.json'));
assert.ok(status.completedBatches>=2,'Wait for two complete supervised batches');
assert.equal(config.hours,20);assert.equal(Date.parse(config.deadlineAt)-Date.parse(config.startedAt),20*3600000);
assert.equal(config.runnerPath,resolve(root,'executor/scripts/run-policy-training.mjs'));
assert.equal(config.runnerOptions.initialModel,resolve(root,'executor/initial-input.json'));
assert.equal(sha(config.runnerOptions.initialModel),config.initialModelSha256);
for(const file of config.runtimeFiles){assert.ok(file.path.startsWith(resolve(root,'executor')+'/'));assert.equal(sha(file.path),file.sha256);}
const runnerConfig=read(resolve(root,'config.json'));
assert.equal(runnerConfig.reportMode,'latest');
assert.equal(runnerConfig.candidatePolicy,'prefix-v1');assert.equal(runnerConfig.probabilityPolicy,'flat-v1');
const {instantiateCore}=await import(pathToFileURL(resolve(root,'executor/src/game/wasm/bridge.ts')).href);
const {newGame}=await import(pathToFileURL(resolve(root,'executor/src/game/engine.ts')).href);
const core=await instantiateCore(readFileSync(resolve(root,'initial/after.wasm')),()=>0);
let previousModel=sha(resolve(root,'initial/policy-model.json')),previousStep=0,transitions=0;
const batches=[];
for(let generation=1;generation<=2;generation++){
  const tag=`generation-${String(generation).padStart(4,'0')}`;
  const summary=read(resolve(root,'selfplay',tag,'summary.json'));
  const metrics=read(resolve(root,'checkpoints',tag,'training-metrics.json'));
  const build=read(resolve(root,'checkpoints',tag,'wasm-build.json'));
  assert.equal(summary.completed,10);assert.equal(summary.games.length,10);
  assert.equal(sha(resolve(root,'selfplay',tag,'input-policy-model.json')),previousModel);
  assert.equal(metrics.inputModelSha256,previousModel);
  assert.equal(metrics.optimizerRestored,generation>1);
  assert.equal(metrics.optimizerStep,previousStep+Number(metrics.updateAccepted??true));
  previousStep=metrics.optimizerStep;
  previousModel=sha(resolve(root,'checkpoints',tag,'policy-model.json'));
  assert.equal(metrics.outputModelSha256,previousModel);assert.equal(build.policyModelSha256,previousModel);
  assert.equal(build.candidatePolicy,'prefix-v1');assert.equal(build.probabilityPolicy,'flat-v1');
  assert.equal(sha(resolve(root,'checkpoints',tag,'after.wasm')),build.wasmSha256);
  const report=resolve(root,'reports',tag+'.html'),html=readFileSync(report,'utf8');
  assert.ok(html.includes('<base href="../">'));assert.equal((html.match(/<details><summary>种子 /g)??[]).length,10);
  const games=[];
  for(const game of summary.games){
    const save=read(game.replay);assert.equal(sha(game.replay),game.replaySha256);
    let state=newGame(save.config);
    for(const action of save.actions){assert.ok(core.actions(state).some(a=>key(a)===key(action)));state=core.advance(state,action);transitions++;}
    assert.equal(state.phase,'over');const components=core.scores(state);
    assert.deepEqual(components,game.componentScores);
    assert.deepEqual(components.map(row=>row.reduce((sum,x)=>sum+x,0)),game.scores);
    assert.ok(html.includes(`game-${game.seed}.json`));
    games.push({seed:game.seed,components,scores:game.scores,replay:game.replay,replaySha256:game.replaySha256});
  }
  batches.push({generation,report,modelSha256:previousModel,optimizerRestored:metrics.optimizerRestored,optimizerStep:metrics.optimizerStep,games});
}
const index=readFileSync(resolve(root,'overnight-reports.html'),'utf8');
assert.ok(index.includes('generation-0001.html')&&index.includes('generation-0002.html'));
assert.ok(existsSync(resolve(root,'overnight-supervisor.lock')));
const lock=read(resolve(root,'overnight-supervisor.lock'));
let processProbe='kill-zero succeeded';
try{process.kill(lock.pid,0);}catch(error){if(error.code!=='EPERM')throw error;processProbe='EPERM: sandbox cannot signal the external supervisor';}
const result={passed:true,supervisorPid:lock.pid,isolatedExecutor:true,snapshotFilesVerified:config.runtimeFiles.length,
  processProbe,
  hours:config.hours,startedAt:config.startedAt,deadlineAt:config.deadlineAt,observedCompletedBatches:status.completedBatches,
  firstBatchesReplayed:2,games:20,cppTransitions:transitions,allSevenScoreComponentsChecked:true,
  optimizerRestoredOnSecondBatch:true,allTenScoreTablesAndReplayLinksArchived:true,incrementalReportIndex:true,
  inputModelSha256:config.initialModelSha256,batches,completedAt:new Date().toISOString()};
writeFileSync(resolve(destination,'first-two-batches.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,batches:undefined},null,2));
