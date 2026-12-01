import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {Codec,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from './uct-uniform.ts';
import {roundHorizonTrace} from './round-horizon.ts';

const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s'),root=resolve(process.env.WC_PLANNER_ROOT??join(parent,'performance/pooled'));
const baseline=resolve(process.env.WC_PLANNER_BASELINE??join(parent,'match/cores'));
const checkEvaluation=process.env.WC_CHECK_EVALUATION==='1';
const build=JSON.parse(readFileSync(join(root,'build.json'),'utf8'));
const sha=(x:Uint8Array|string)=>createHash('sha256').update(x).digest('hex');
const bytes:any={};
for(const b of build.builds){
 assert.equal(sha(readFileSync(join(root,b.name+'.cpp'))),b.sourceSha256);
 bytes[b.name]=readFileSync(join(root,b.name+'.wasm'));assert.equal(sha(bytes[b.name]),b.wasmSha256);
 assert.equal(sha(readFileSync(join(baseline,b.name+'.cpp'))),b.parentSourceSha256);
 assert.equal(sha(readFileSync(join(baseline,b.name+'.wasm'))),b.parentWasmSha256);
}
const db=new DatabaseSync(join(parent,'match/run.sqlite3'),{readOnly:true}),games:any[]=[],records:any[]=[];
const sampleIds=[1,2,13,14,25,26,37,38,49,50];
for(const id of sampleIds)games.push(JSON.parse(inflateSync(db.prepare('SELECT payload FROM games WHERE game=?').get(id)!.payload as Uint8Array).toString()));db.close();
let planChecks=0,transitionChecks=0,legalChecks=0,scoreChecks=0,effectValueChecks=0;
const pendingKinds=new Set<string>(),memory:any[]=[];
// Deliberately keep the same instances across all ten games and Codec tables.
// A stopped clock is safe here: op 15 is bounded by its unchanged 3000-node cap.
const cores:any={};
for(const who of ['new','old'])cores[who]={before:await instantiateCore(readFileSync(join(baseline,who+'.wasm')),()=>0),after:await instantiateCore(bytes[who],()=>0)};
function evaluationValues(core:any,state:any){
 const {codec,reader:r}=core.run(state,20);assert.equal(r.n(),1);
 for(let player=0;player<2;player++){
  for(let kind=0;kind<3;kind++){assert.equal(r.n(),r.n());effectValueChecks++;}
  for(let depth=0;depth<5;depth++){
   for(let id=0;id<codec.effects.length;id++){
    const actual=r.n(),reference=r.n(),repeated=r.n();
    assert.ok(Number.isFinite(actual));assert.equal(actual,reference,`effect ${id},depth ${depth},player ${player}`);assert.equal(repeated,reference);effectValueChecks+=2;
   }
   for(let i=0;i<state.pending.length;i++){assert.equal(r.n(),r.n());effectValueChecks++;}
  }
 }
 assert.equal(r.index,r.values.length);
}
function poolStats(core:any,state:any){
 const r=core.run(state,19).reader;assert.equal(r.n(),1);
 const [slots,free,live,peakLive,acquired,recycled]=Array.from({length:6},()=>r.n());
 assert.equal(r.index,r.values.length);assert.equal(live,0);assert.equal(free,slots);assert.equal(slots,peakLive);
 assert.equal(acquired-recycled,slots);
 return {slots,free,live,peakLive,acquired,recycled,heapBytes:core.exports.memory.buffer.byteLength};
}
for(const g of games){
 let state=newGame(g.replay.config);
 for(const action of g.replay.actions){
  for(const p of state.pending)pendingKinds.add(p.kind);
  const expectedLegal=cores.new.before.actions(state),expectedNext=cores.new.before.advance(state,action),expectedScore=cores.new.before.scores(state);
  for(const who of ['new','old']){
   const {before,after}=cores[who];
   assert.deepEqual(after.actions(state),expectedLegal);legalChecks++;
   assert.deepEqual(after.advance(state,action),expectedNext);transitionChecks++;
   assert.deepEqual(after.scores(state),expectedScore);scoreChecks++;
   assert.deepEqual(after.run(state,15).reader.values,before.run(state,15).reader.values,`Plan mismatch game ${g.game}, step ${state.steps}, ${who}`);planChecks++;
   if(checkEvaluation)evaluationValues(after,state);
   poolStats(after,state);
  }
  state=expectedNext;
 }
 assert.equal(state.phase,'over');assert.deepEqual(cores.new.before.scores(state),g.scores);
 for(const who of ['new','old']){assert.deepEqual(cores[who].after.scores(state),g.scores);memory.push({game:g.game,controller:who,...poolStats(cores[who].after,state)});}
 records.push({game:g.game,seed:g.seed,newSeat:g.newSeat,scores:g.scores,totals:g.totals,actions:g.replay.actions.length,replayVerified:true});
 console.log(JSON.stringify({game:g.game,actions:g.replay.actions.length,planChecks,memory:memory.slice(-2)}));
}
// Fixed-work searches on hidden-order variants must still ignore the real deck
// order and real future RNG, while linked choices keep the same budget.
const hidden:any[]=[];
for(const who of ['new','old']){
 const state=newGame({seed:38612,difficulty:'normal',humanFirst:true,yardSetup:'random'}),changed=structuredClone(state);
 changed.rng^=0x1234567;changed.decks.forEach(d=>d.reverse());
 let tickA=0,tickB=0;
 const a=await instantiateCore(bytes[who],()=>++tickA*.02),b=await instantiateCore(bytes[who],()=>++tickB*.02);
 const first=uniformDecision(a,state,500);assert.deepEqual(first,uniformDecision(b,changed,500));
 const after=a.advance(state,first.action),linked=uniformDecision(a,after,500);
 assert.equal(after.actor,state.actor);assert.equal(linked.spentBeforeMs,first.spentAfterMs);
 assert.ok(linked.remainingBeforeMs<=first.remainingAfterMs+1e-6);
 assert.equal(roundHorizonTrace(a,after).endRound,who==='new'?1:2);
 hidden.push({controller:who,hiddenDeckAndRngIndependence:true,linkedBudgetShared:true,...poolStats(a,after)});
}
const dir=mkdtempSync(join(tmpdir(),'whitecastle-pooled-')),boundaries:any[]=[];
try{
 const flags=['-std=c++20','-O1','-Wall','-Wextra','-Wpedantic','-Werror'];
 if(process.platform==='darwin'){
  const sdk=spawnSync('xcrun',['--show-sdk-path'],{encoding:'utf8'});assert.equal(sdk.status,0,sdk.stderr);flags.push('-isystem',join(sdk.stdout.trim(),'usr/include/c++/v1'));
 }
 const encoded=new Codec(newGame(games[0].replay.config)).encode();
 for(const [i,who]of ['new','old'].entries()){
  const binary=join(dir,who),target=i+1;
  const built=spawnSync(process.env.CXX??'c++',[...flags,`-DHORIZON_SOURCE="${join(root,who+'.cpp')}"`,'-DTEST_DRAFT_STAGE',`-DHORIZON_END_ROUND=${target}`,'tests/round-horizon.cpp','-o',binary],{encoding:'utf8'});
  assert.equal(built.status,0,built.stderr);
  const run=spawnSync(binary,[],{input:encoded.length+'\n'+encoded.join(' '),encoding:'utf8'});assert.equal(run.status,0,run.stderr);
  boundaries.push({controller:who,endRound:target,passed:true,output:run.stdout.trim()});
 }
}finally{rmSync(dir,{recursive:true,force:true});}
const output={generatedAt:new Date().toISOString(),sampleIds,newGamesPlayed:0,productionChanged:false,
 scope:'Ten preselected complete archived games, every step compared against C++ frozen cores. Persistent pooled instances reused across different game/Codec tables. op15 compares all completed plans and values at identical 3000-node work limits.',
 planChecks,transitionChecks,legalChecks,scoreChecks,effectValueChecks,pendingKinds:[...pendingKinds],records,memory,hidden,boundaries,passed:true};
writeFileSync(join(root,'correctness.json'),JSON.stringify(output,null,2));console.log(JSON.stringify({...output,records:undefined,memory:undefined},null,2));
