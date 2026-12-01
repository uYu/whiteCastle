import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,mkdtempSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame,DEFAULT_CONFIG} from '../src/game/engine.ts';
import {offlineFeatures,offlineValue} from '../scripts/uct-value-offline.ts';
const root=resolve('outputs/uct-value-offline-20261107'),available=existsSync(root+'/extract-core/manifest.json');
const options={skip:!available},bytes=available?readFileSync(root+'/extract-core/after.wasm'):new Uint8Array();
const sha=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex');
test('offline sparse public features exactly match the archived C++ encoder and ignore hidden order/RNG',options,async()=>{
 const current=await instantiateCore(bytes),old=await instantiateCore(readFileSync('outputs/policy-overnight-20261105/checkpoints/generation-12694/after.wasm'));
 const manifest=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8'));
 for(const round of [1,2,3]){
  const state=manifest.probes.find((p:any)=>p.round===round).state,actual=offlineFeatures(current,state);
  const {reader:r}=old.run(state,4);assert.equal(r.n(),4096);assert.equal(r.n(),3);
  for(let p=0;p<2;p++){
   assert.deepEqual(actual.scores[p],Array.from({length:7},()=>r.n()));
   const dense=Array(4096).fill(0);for(const [i,x]of actual.features[p])dense[i]=x;
   assert.deepEqual(dense,Array.from({length:4096},()=>r.n()));
  }
  const changed=structuredClone(state);changed.rng^=1234567;changed.decks.forEach((deck:any[])=>deck.reverse());
  assert.deepEqual(offlineFeatures(current,changed),actual);
 }
});
test('terminal value always uses exact C++ seven-component scores and bypasses the network',options,async()=>{
 const core=await instantiateCore(bytes),state=newGame(DEFAULT_CONFIG);state.phase='over';state.pending=[];
 state.players[0].point=27;state.players[0].food=7;state.players[1].point=4;
 const scores=core.scores(state),expected=scores[0].reduce((a,b)=>a+b,0)-scores[1].reduce((a,b)=>a+b,0);
 const result=offlineValue(core,state);assert.equal(result.current,expected);assert.equal(result.prediction0,expected);
 assert.equal(result.prediction1,-expected);assert.equal(result.residual,0);assert.equal(result.networkCalls,0);
});
test('registered splits group whole seeds, cover training generations, and reserve every strong-AI game',options,()=>{
 const plan=JSON.parse(readFileSync(root+'/data-plan.json','utf8')),seen=new Map();
 assert.equal(plan.records.length,1030);
 for(const row of plan.records){assert.ok(!seen.has(row.seed)||seen.get(row.seed)===row.split);seen.set(row.seed,row.split);
  if(row.sourcePurpose==='evaluation')assert.equal(row.split,'strong-test');}
 assert.equal(plan.records.filter((r:any)=>r.split==='strong-test').length,30);
 assert.equal(new Set(plan.records.filter((r:any)=>r.family==='historical-selfplay').map((r:any)=>r.generation)).size,100);
});
test('extractor replays source games in C++, keeps all 18 dice groups, and never samples terminal state',options,()=>{
 const dir=mkdtempSync(join(tmpdir(),'whitecastle-offline-data-'));
 for(const file of ['extract-core/after.wasm','frozen/strongest-legacy.wasm','experiment-protocol.json']){
  mkdirSync(dirname(join(dir,file)),{recursive:true});copyFileSync(join(root,file),join(dir,file));
 }
 const plan=JSON.parse(readFileSync(root+'/data-plan.json','utf8'));
 plan.records=[plan.records[0],{...plan.records.at(-1),index:1}];
 writeFileSync(join(dir,'data-plan.json'),JSON.stringify(plan));
 const run=spawnSync(process.execPath,['--experimental-strip-types',resolve('scripts/extract-uct-value-offline.mjs'),dir,'0','1'],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
 const report=JSON.parse(readFileSync(join(dir,'extracted-worker-0.json'),'utf8'));assert.equal(report.games.length,2);
 for(const game of report.games){const data=JSON.parse(gunzipSync(readFileSync(join(dir,game.data))));
  assert.equal(data.states.filter((s:any)=>s.stage==='dice').length,18);assert.ok(data.states.every((s:any)=>s.phase!=='over'));
  assert.equal(sha(readFileSync(join(dir,game.replay))),game.replaySha256);
 }
});
