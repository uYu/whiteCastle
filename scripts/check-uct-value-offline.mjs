import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
const root=resolve(process.argv[2]??'outputs/uct-value-offline-20261107');
const read=p=>JSON.parse(readFileSync(p,'utf8')),sha=x=>createHash('sha256').update(x).digest('hex');
const manifest=read(resolve(root,'dataset-manifest.json')),predictions=read(resolve(root,'predictions.json'));
const {instantiateCore}=await import(pathToFileURL(resolve(root,'executor/src/game/wasm/bridge.ts')).href);
const {newGame}=await import(pathToFileURL(resolve(root,'executor/src/game/engine.ts')).href);
const {offlineFeatures,offlineValue}=await import(pathToFileURL(resolve(root,'executor/scripts/uct-value-offline.ts')).href);
const bytes=readFileSync(resolve(root,'value-core/after.wasm')),build=read(resolve(root,'value-core/manifest.json'));
assert.equal(sha(bytes),build.wasmSha256);assert.equal(sha(readFileSync(resolve(root,'model.json'))),build.modelSha256);
assert.equal(build.modelSha256,predictions.modelSha256);
const core=await instantiateCore(bytes),referee=await instantiateCore(readFileSync(resolve(root,'frozen/strongest-legacy.wasm')));
const selected=['train','validation','selfplay-test'].flatMap(split=>manifest.games.filter(g=>g.split===split).slice(0,12))
 .concat(manifest.games.filter(g=>g.split==='strong-test'));
const cases=[],terminalChecks=[];let transitions=0,hiddenChecks=0,maxError=0;
for(const game of selected){
 const payload=JSON.parse(gunzipSync(readFileSync(resolve(root,game.data))));
 const desired=[...new Set([0,Math.floor(payload.states.length/2),payload.states.length-1])].map(i=>payload.states[i]);
 const byStep=new Map(desired.map(s=>[s.step,s]));
 const numpy=new Map(predictions.splits[game.split].filter(row=>row.id===game.id).map(row=>[row.step,row]));
 const save=read(resolve(root,game.replay));let state=newGame(save.config);
 for(const action of save.actions){
  const expected=byStep.get(state.steps);
  if(expected){
   assert.deepEqual(offlineFeatures(core,state),{scores:expected.current,features:expected.features});
   const before=performance.now(),actual=offlineValue(core,state),wallMs=performance.now()-before;
   const prediction=numpy.get(state.steps);assert.ok(prediction);
   const error=Math.abs(actual.prediction0-prediction.prediction);maxError=Math.max(maxError,error);
   assert.ok(error<.001,'C++/NumPy prediction mismatch');assert.equal(actual.prediction1,-actual.prediction0);
   assert.equal(actual.current,prediction.current);assert.equal(actual.networkCalls,2);
   if(hiddenChecks<12){
    const hidden=structuredClone(state);hidden.rng=(hidden.rng^0x1234567)>>>0;hidden.decks.forEach(deck=>deck.reverse());
    assert.deepEqual(offlineValue(core,hidden),actual);hiddenChecks++;
   }
   cases.push({id:game.id,seed:game.seed,split:game.split,step:state.steps,phase:state.phase,wallMs,...actual,
    numpyPrediction:prediction.prediction,absoluteError:error});
  }
  const next=referee.advance(state,action);assert.deepEqual(core.advance(state,action),next);state=next;transitions++;
 }
 assert.equal(state.phase,'over');assert.deepEqual(core.scores(state),game.target);
 const exact=game.scores[0]-game.scores[1],actual=offlineValue(core,state);
 assert.equal(actual.prediction0,exact);assert.equal(actual.residual,0);assert.equal(actual.networkCalls,0);
 terminalChecks.push({id:game.id,exact,prediction:actual.prediction0});
}
writeFileSync(resolve(root,'cpp-checks.json'),JSON.stringify({status:'pass',modelSha256:build.modelSha256,wasmSha256:build.wasmSha256,
 games:selected.length,transitions,hiddenChecks,maxAbsolutePredictionError:maxError,cases,terminalChecks,
 inferenceTiming:'Whole JS codec + C++ public feature extraction and symmetric two-perspective head call; not pure in-tree inference'},null,2)+'\n');
console.log(JSON.stringify({games:selected.length,transitions,hiddenChecks,cases:cases.length,maxAbsolutePredictionError:maxError}));
