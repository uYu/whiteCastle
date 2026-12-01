import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,copyFileSync,rmSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {prepareFixedOpening,restoreFixedOpening,openingStateHash} from '../scripts/fixed-opening.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import {roundHorizonTrace} from '../scripts/round-horizon.ts';

const root=resolve(process.env.WC_FIXED_OPENING_MATCH??'outputs/mcts-fixed-opening-20261112-5s');
const available=existsSync(join(root,'protocol.json')),options={skip:!available};
if(process.env.WC_FIXED_OPENING_MATCH)assert.ok(available);
const bytes=(who:string)=>readFileSync(join(root,'cores',who+'.wasm'));
const config={seed:38400,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};

test('fixed setup is legal, control-generated for both seats, and consumes no die',options,async()=>{
 const opening=await prepareFixedOpening(bytes('old'),bytes('new'),config,80);
 assert.equal(opening.replay.actions.filter(a=>a.type==='draft').length,2);
 assert.equal(opening.replay.actions.filter(a=>a.type==='place').length,0);
 assert.ok(opening.decisions.every(d=>d.controller==='fixed-opening'&&d.sourceCore==='old'));
 assert.equal(opening.scores.length,2);assert.ok(opening.scores.every(s=>s.length===7));
 const hashes=[];
 for(const candidateSeat of [0,1]){
  const old=await instantiateCore(bytes('old')),candidate=await instantiateCore(bytes('new'));
  const state=restoreFixedOpening(opening,old,candidate);hashes.push(openingStateHash(state));
  assert.equal(state.round,1);assert.equal(state.turn,0);assert.equal(state.pending.length,0);
  const core=state.actor===candidateSeat?candidate:old,d=uniformDecision(core,state,80);
  assert.equal(d.spentBeforeMs,0,'Setup budget must not leak into first die');
  assert.equal(d.remainingBeforeMs,80);
  if(core===candidate)assert.equal(roundHorizonTrace(core,state).endRound,2);
 }
 assert.equal(hashes[0],hashes[1]);assert.equal(hashes[0],opening.stateHash);
});

test('live runner reuses one saved opening for two seats and retains complete C++ replays/scores',options,()=>{
 const dir=mkdtempSync(join(tmpdir(),'whitecastle-fixed-opening-'));
 try{
  mkdirSync(join(dir,'cores'));
  const p=JSON.parse(readFileSync(join(root,'protocol.json'),'utf8'));
  for(const who of ['old','new'])copyFileSync(join(root,'cores',who+'.wasm'),join(dir,'cores',who+'.wasm'));
  const protocol={...p,games:2,budgetMs:30,fixedOpening:{...p.fixedOpening,budgetMs:30},
   matchups:[{game:1,seed:38400,newSeat:0},{game:2,seed:38400,newSeat:1}]};
  writeFileSync(join(dir,'protocol.json'),JSON.stringify(protocol));
  const run=spawnSync(process.execPath,['--experimental-strip-types','scripts/run-live-ai-match.ts',dir],{
   encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
  assert.equal(run.status,0,run.stderr+'\n'+run.stdout);
  const status=JSON.parse(readFileSync(join(dir,'status.json'),'utf8'));
  assert.equal(status.status,'complete');assert.equal(status.completed,2);
  const db=new DatabaseSync(join(dir,'run.sqlite3'),{readOnly:true});
  const openings=db.prepare('SELECT payload FROM openings').all(),games=db.prepare('SELECT payload FROM games ORDER BY game').all();
  assert.equal(openings.length,1);assert.equal(games.length,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM attempts').get()!.n,0);
  const opening=JSON.parse(inflateSync(openings[0].payload as Uint8Array).toString());
  const results=games.map(g=>JSON.parse(inflateSync(g.payload as Uint8Array).toString()));db.close();
  for(const g of results){
   assert.equal(g.fixedOpeningHash,opening.stateHash);
   assert.deepEqual(g.replay.actions.slice(0,g.fixedOpeningSteps),opening.replay.actions);
   assert.equal(g.macros.length,18);assert.equal(g.replay.actions.filter((a:any)=>a.type==='place').length,18);
   assert.ok(g.scores.every((s:any)=>s.length===7));
   assert.ok(g.decisions.filter((d:any)=>d.stage==='opening').every((d:any)=>d.controller==='fixed-opening'));
   assert.ok(g.decisions.filter((d:any)=>d.controller==='new').every((d:any)=>d.phase!=='draft'));
  }
  assert.equal(results[0].fixedOpeningHash,results[1].fixedOpeningHash);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
