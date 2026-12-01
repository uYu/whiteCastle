import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {resolve,join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineFeatures,offlineValue} from './uct-value-offline.ts';
import {e1Probe} from './e1-value-cutoff.ts';
const root=resolve(process.argv[2]??'outputs/value-opening-retrain-20261115-v2');
const manifest=JSON.parse(read(join(root,'dataset-manifest.json'),'utf8')),predictions=JSON.parse(read(join(root,'predictions.json'),'utf8'));
const [model,ref]=await Promise.all([instantiateCore(read(join(root,'model-core/opening-value.wasm'))),instantiateCore(read('src/game/wasm/white-castle.wasm'))]);
const report:any={status:'running',games:0,currentCppReplayTransitions:0,cases:0,terminalChecks:0,hiddenChecks:0,maxAbsolutePredictionError:0,maxManualError:0,scoreRows:[],newGames:0,newSearchCalls:0};
const sha=(x:any)=>createHash('sha256').update(x).digest('hex');
for(const g of manifest.games.filter((g:any)=>g.family==='retrospective-screen')){
 const raw=read(join(root,g.replay));assert.equal(sha(raw),g.replaySha256);const save=JSON.parse(raw.toString());
 const data=JSON.parse(gunzipSync(read(join(root,g.data))).toString()),wanted=new Map<number,any>(data.states.map((r:any)=>[r.step,r]));
 const byStep=new Map<number,any>(predictions.splits[g.split].filter((r:any)=>r.id===g.id).map((r:any)=>[r.step,r]));
 let s=newGame(save.config),hidden=false;
 for(const action of save.actions){
  if(wanted.has(s.steps)){
   const expected=wanted.get(s.steps),value=offlineValue(model,s),features=offlineFeatures(model,s);
   assert.deepEqual(features.features,expected.features);assert.deepEqual(features.scores,expected.current);
   const error=Math.abs(value.prediction0-byStep.get(s.steps).new);report.maxAbsolutePredictionError=Math.max(report.maxAbsolutePredictionError,error);assert.ok(error<1e-4,'C++ inference parity');
   assert.equal(value.prediction1,-value.prediction0);assert.equal(value.current,expected.baselineCurrent);
   const h=e1Probe(model,s,30)[0],he=Math.abs(h-expected.baselineManual);report.maxManualError=Math.max(report.maxManualError,he);assert.equal(he,0,'Weights cannot change manual baseline');
   if(!hidden){const altered=structuredClone(s);altered.config.seed+=234;altered.rng^=987654;for(const deck of altered.decks)deck.reverse();altered.log=[];
    assert.deepEqual(offlineFeatures(model,altered),features);assert.deepEqual(offlineValue(model,altered),value);report.hiddenChecks++;hidden=true;}
   report.cases++;
  }
  const next=ref.advance(s,action);assert.deepEqual(model.advance(s,action),next,'Only weights changed, rules identical');s=next;report.currentCppReplayTransitions++;
 }
 assert.equal(s.phase,'over');const scores=ref.scores(s);assert.deepEqual(scores,g.target);assert.deepEqual(model.scores(s),scores);
 const v=offlineValue(model,s);assert.equal(v.networkCalls,0);assert.equal(v.prediction0,v.current);report.terminalChecks++;
 report.scoreRows.push({id:g.id,seed:g.seed,scores,totals:g.scores,replay:g.replay});report.games++;
}
assert.equal(report.games,70);assert.equal(report.cases,1400);report.status='passed';report.modelSha256=sha(read(join(root,'model.json')));
write(join(root,'cpp-checks.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,scoreRows:undefined}));
