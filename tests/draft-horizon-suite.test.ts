import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {Codec,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import {roundHorizonTrace} from '../scripts/round-horizon.ts';
import type {Game} from '../src/game/types.ts';

const root=resolve(process.env.WC_DRAFT_SUITE??'outputs/mcts-draft-horizons-20261112-10s');
const suite=JSON.parse(readFileSync(join(root,'suite.json'),'utf8'));
const config={seed:38500,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};
const sha=(x:Uint8Array|string)=>createHash('sha256').update(x).digest('hex');
const paths=['draft-terminal','draft-r1','draft-r2'];
const bytes=paths.map(name=>readFileSync(join(root,'cores',name+'.wasm')));

test('two fifty-game groups share seeds, seats, ten-second budgets; only draft horizon differs',()=>{
 assert.equal(suite.totalGames,100);assert.equal(suite.groups.length,2);
 const protocols=suite.groups.map((g:any)=>JSON.parse(readFileSync(join(root,g.path,'protocol.json'),'utf8')));
 assert.deepEqual(protocols[0].matchups,protocols[1].matchups);
 for(const [index,p]of protocols.entries()){
  assert.equal(p.games,50);assert.equal(p.budgetMs,10000);assert.equal(p.fixedOpening,undefined);assert.equal(p.roundBudgetsMs,undefined);
  assert.equal(new Set(p.matchups.map((m:any)=>m.seed)).size,25);
  for(let i=0;i<50;i+=2){assert.equal(p.matchups[i].newSeat,0);assert.equal(p.matchups[i+1].newSeat,1);assert.equal(p.matchups[i].seed,p.matchups[i+1].seed);}
  for(const b of p.builds){assert.equal(sha(readFileSync(join(root,suite.groups[index].path,'cores',b.name+'.cpp'))),b.sourceSha256);
   assert.equal(sha(readFileSync(join(root,suite.groups[index].path,'cores',b.name+'.wasm'))),b.wasmSha256);}
  assert.equal(p.builds.find((b:any)=>b.name==='new').draftEndRound,index+1);assert.equal(p.builds.find((b:any)=>b.name==='old').draftEndRound,0);
 }
 const sources=paths.map(name=>readFileSync(join(root,'cores',name+'.cpp'),'utf8').replace(/constexpr int draftSearchEndRound=\d;/,'constexpr int draftSearchEndRound=X;'));
 assert.equal(sources[0],sources[1]);assert.equal(sources[1],sources[2]);
});

test('C++ stage boundaries and both complete garden settlements are correct; heuristic leaves stay unsolved',()=>{
 const dir=mkdtempSync(join(tmpdir(),'whitecastle-draft-cpp-'));
 try{
  const flags=['-std=c++20','-O1','-Wall','-Wextra','-Wpedantic','-Werror'];
  if(process.platform==='darwin'){
   const sdk=spawnSync('xcrun',['--show-sdk-path'],{encoding:'utf8'});assert.equal(sdk.status,0,sdk.stderr);
   flags.push('-isystem',join(sdk.stdout.trim(),'usr/include/c++/v1'));
  }
  const encoded=new Codec(newGame(config)).encode();
  for(const target of [1,2]){
   const binary=join(dir,'round-'+target);
   const build=spawnSync(process.env.CXX??'c++',[...flags,`-DHORIZON_SOURCE="${join(root,'cores/draft-r'+target+'.cpp')}"`,
    '-DTEST_DRAFT_STAGE',`-DHORIZON_END_ROUND=${target}`,'tests/round-horizon.cpp','-o',binary],{encoding:'utf8'});
   assert.equal(build.status,0,build.stderr);
   const run=spawnSync(binary,[],{input:encoded.length+'\n'+encoded.join(' '),encoding:'utf8'});
   assert.equal(run.status,0,run.stderr);console.log(run.stdout.trim());
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('actual draft searches return terminal / round-1 / round-2 values respectively',async()=>{
 const state=newGame(config);
 for(const [target,wasm]of bytes.entries()){
  const core=await instantiateCore(wasm),decision=uniformDecision(core,state,600),trace=roundHorizonTrace(core,state);
  assert.equal(trace.endRound,target);assert.equal(trace.pendingCutoffs,0);
  assert.ok(decision.iterations>0);
  if(target){assert.ok(trace.cutoffReturns>0);assert.equal(trace.terminalReturns,0);assert.ok(decision.roots.every(r=>!r.solved));}
  else{assert.equal(trace.cutoffReturns,0);assert.ok(trace.terminalReturns+decision.terminalHits>0);}
 }
});

test('post-draft first-round and later-round searches are identical under deterministic clocks',async()=>{
 const replay=JSON.parse(readFileSync('outputs/ai-reward-match-20261111-5s/status.json','utf8')).games[0].replay;
 const referee=await instantiateCore(bytes[0]),frames=new Map<number,Game>();let state=newGame(replay.config);
 for(const a of replay.actions){if(state.phase==='turn'&&!frames.has(state.round))frames.set(state.round,state);state=referee.advance(state,a);}
 assert.equal(frames.size,3);
 for(const state of frames.values()){
  const results=[];
  for(const wasm of bytes){let ticks=0;const core=await instantiateCore(wasm,()=>++ticks*.01);
   results.push(uniformDecision(core,state,120));assert.equal(roundHorizonTrace(core,state).endRound,state.round===1?2:0);}
  assert.deepEqual(results[1],results[0]);assert.deepEqual(results[2],results[0]);
 }
});

test('initial choices share the draft budget; first real dice action resets it and uses common horizon',async()=>{
 for(const [target,wasm]of bytes.entries()){
  let ticks=0;const core=await instantiateCore(wasm,()=>++ticks*.01),state=newGame(config);
  let s=state,previous:any=null,sameActorLinks=0;
  for(let step=0;s.phase!=='turn'&&step<30;step++){
   const decision=uniformDecision(core,s,180),trace=roundHorizonTrace(core,s);assert.equal(trace.endRound,target);
   if(previous&&previous.actor===s.actor){assert.equal(decision.spentBeforeMs,previous.result.spentAfterMs);sameActorLinks++;}
   previous={actor:s.actor,result:decision};s=core.advance(s,decision.action);
  }
  assert.equal(s.phase,'turn');assert.ok(sameActorLinks>0,'Fixture must exercise linked initial-resource choices');
  const firstDie=uniformDecision(core,s,180);assert.equal(firstDie.spentBeforeMs,0);assert.equal(roundHorizonTrace(core,s).endRound,2);
  const after=core.advance(s,firstDie.action);
  if(after.round===s.round&&after.turn===s.turn&&after.actor===s.actor){
   const linked=uniformDecision(core,after,180);assert.equal(linked.spentBeforeMs,firstDie.spentAfterMs);assert.equal(roundHorizonTrace(core,after).endRound,2);
  }
 }
});

test('both groups finish real drafts and full C++ replay/score checks in a small-budget smoke match',()=>{
 const temp=mkdtempSync(join(tmpdir(),'whitecastle-draft-smoke-'));
 try{
  for(const group of suite.groups){
   const original=join(root,group.path),dir=join(temp,group.path);mkdirSync(join(dir,'cores'),{recursive:true});
   const p=JSON.parse(readFileSync(join(original,'protocol.json'),'utf8'));p.games=2;p.budgetMs=40;p.matchups=p.matchups.slice(0,2);
   writeFileSync(join(dir,'protocol.json'),JSON.stringify(p));
   for(const who of ['new','old'])copyFileSync(join(original,'cores',who+'.wasm'),join(dir,'cores',who+'.wasm'));
   const run=spawnSync(process.execPath,['--experimental-strip-types','scripts/run-live-ai-match.ts',dir],{encoding:'utf8',timeout:120000});assert.equal(run.status,0,run.stderr);
   const status=JSON.parse(readFileSync(join(dir,'status.json'),'utf8'));assert.equal(status.status,'complete');assert.equal(status.completed,2);
   const db=new DatabaseSync(join(dir,'run.sqlite3'),{readOnly:true});
   for(const row of db.prepare('SELECT payload FROM games').all()){
    const g=JSON.parse(inflateSync(row.payload as Uint8Array).toString());assert.equal(g.replay.actions.filter((a:any)=>a.type==='draft').length,2);assert.equal(g.macros.length,18);
    assert.ok(g.decisions.every((d:any)=>d.budgetMs===40));assert.ok(g.scores.every((s:any)=>s.length===7));
    assert.equal(g.fixedOpeningHash,undefined);
    for(const d of g.decisions){const setup=d.round===1&&d.turn===0&&!d.inDiceAction;
     assert.equal(d.trace.horizon.endRound,setup?(d.controller==='new'?group.round:0):d.round===1?2:0);}
   }
   db.close();assert.equal(status.games[0].drafts.length,2);
   assert.ok(status.games.every((g:any)=>g.history.length===18&&g.history.filter((h:any)=>h.controller==='new').length===9&&g.history.filter((h:any)=>h.controller==='old').length===9));
   if(group.round===1){
    const edit=new DatabaseSync(join(dir,'run.sqlite3'));
    const first=edit.prepare('SELECT payload FROM games WHERE game=1').get()!.payload as Uint8Array,firstHash=sha(first);
    edit.exec('DELETE FROM games WHERE game=2');edit.close();
    status.status='running';status.completed=1;status.games[1].status='running';writeFileSync(join(dir,'status.json'),JSON.stringify(status));
    const continued=spawnSync(process.execPath,['--experimental-strip-types','scripts/run-live-ai-match.ts',dir,'--resume'],{encoding:'utf8',timeout:120000});assert.equal(continued.status,0,continued.stderr);
    const resumed=JSON.parse(readFileSync(join(dir,'status.json'),'utf8'));assert.equal(resumed.status,'complete');assert.equal(resumed.completed,2);
    const check=new DatabaseSync(join(dir,'run.sqlite3'),{readOnly:true});assert.equal(sha(check.prepare('SELECT payload FROM games WHERE game=1').get()!.payload as Uint8Array),firstHash);check.close();
    assert.equal(resumed.games[0].history.filter((h:any)=>h.controller==='new').length,9);assert.equal(resumed.games[0].decisions,undefined);
   }
  }
 }finally{rmSync(temp,{recursive:true,force:true});}
});

test('suite runs sequentially and continues the second group after an independent group failure',()=>{
 const temp=mkdtempSync(join(tmpdir(),'whitecastle-suite-failure-'));
 try{
  const groups=[{id:'broken',path:'broken'},{id:'good',path:'good'}];
  writeFileSync(join(temp,'suite.json'),JSON.stringify({groups}));writeFileSync(join(temp,'suite-status.json'),JSON.stringify({status:'ready'}));
  for(const g of groups){mkdirSync(join(temp,g.path,'cores'),{recursive:true});writeFileSync(join(temp,g.path,'status.json'),JSON.stringify({status:'ready',completed:0}));}
  writeFileSync(join(temp,'broken/protocol.json'),JSON.stringify({builds:[],matchups:[],games:0}));
  // Invalid Wasm forces a group-level failure, before its match loop can start.
  const broken={builds:[{name:'old',wasmSha256:'bad'}],matchups:[],games:0};writeFileSync(join(temp,'broken/protocol.json'),JSON.stringify(broken));
  const p=JSON.parse(readFileSync(join(root,'round-2/protocol.json'),'utf8'));p.games=1;p.budgetMs=30;p.matchups=p.matchups.slice(0,1);
  writeFileSync(join(temp,'good/protocol.json'),JSON.stringify(p));
  for(const who of ['new','old'])copyFileSync(join(root,'round-2/cores',who+'.wasm'),join(temp,'good/cores',who+'.wasm'));
  const run=spawnSync(process.execPath,['scripts/run-draft-horizon-suite.mjs',temp],{encoding:'utf8',timeout:120000});assert.equal(run.status,0,run.stderr);
  const status=JSON.parse(readFileSync(join(temp,'suite-status.json'),'utf8'));
  assert.equal(status.status,'complete_with_errors');assert.equal(status.groups[0].status,'failed');assert.equal(status.groups[1].status,'complete');
  assert.equal(status.groups[1].completed,1);assert.ok(Date.parse(status.groups[0].finishedAt)<=Date.parse(status.groups[1].startedAt));
 }finally{rmSync(temp,{recursive:true,force:true});}
});
