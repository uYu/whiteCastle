import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,copyFileSync,rmSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {restoreFixedOpening} from '../scripts/fixed-opening.ts';
import {wholeDieBudgetMs} from '../scripts/live-match-budget.ts';

const root=resolve(process.env.WC_OPENING_BUDGET_MATCH??'outputs/mcts-opening-budget-20261112-10vs5');
const available=existsSync(join(root,'protocol.json')),options={skip:!available};
if(process.env.WC_OPENING_BUDGET_MATCH)assert.ok(available);
const protocol=available?JSON.parse(readFileSync(join(root,'protocol.json'),'utf8')):undefined;
const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');

test('10-vs-5 schedule changes only the opening dice allowance',options,()=>{
 assert.equal(wholeDieBudgetMs(protocol,'new',1),10000);
 assert.equal(wholeDieBudgetMs(protocol,'old',1),5000);
 for(const round of [2,3])for(const who of ['new','old'])assert.equal(wholeDieBudgetMs(protocol,who,round),5000);
 assert.equal(wholeDieBudgetMs({budgetMs:5000},'new',1),5000);
 assert.throws(()=>wholeDieBudgetMs({budgetMs:10001},'new',1));
});

test('both programs are identical and all 10 prior openings are reused byte for byte',options,async()=>{
 const a=readFileSync(join(root,'cores/new.wasm')),b=readFileSync(join(root,'cores/old.wasm'));
 assert.deepEqual(a,b);
 for(const build of protocol.builds){
  assert.equal(sha(readFileSync(join(root,'cores',build.name+'.wasm'))),build.wasmSha256);
  assert.equal(sha(readFileSync(join(root,'cores',build.name+'.cpp'))),build.sourceSha256);
 }
 const db=new DatabaseSync(join(root,'run.sqlite3'),{readOnly:true});
 const source=new DatabaseSync(join(protocol.fixedOpening.sourceRun,'run.sqlite3'),{readOnly:true});
 const rows=db.prepare('SELECT seed,payload FROM openings ORDER BY seed').all();assert.equal(rows.length,10);
 const left=await instantiateCore(a),right=await instantiateCore(b);
 for(const row of rows){
  const original=source.prepare('SELECT payload FROM openings WHERE seed=?').get(row.seed)!;
  assert.deepEqual(row.payload,original.payload);
  assert.equal(sha(row.payload as Uint8Array),protocol.fixedOpening.payloadHashes[String(row.seed)]);
  const opening=JSON.parse(inflateSync(row.payload as Uint8Array).toString());
  const state=restoreFixedOpening(opening,left,right);
  assert.equal(state.round,1);assert.equal(state.turn,0);
  assert.equal(opening.stateHash,protocol.fixedOpening.stateHashes[String(row.seed)]);
 }db.close();source.close();
});

test('paired runner preserves openings and shares each scheduled budget across every linked choice',options,()=>{
 const dir=mkdtempSync(join(tmpdir(),'whitecastle-opening-budget-'));
 try{
  mkdirSync(join(dir,'cores'));
  for(const who of ['old','new'])copyFileSync(join(root,'cores',who+'.wasm'),join(dir,'cores',who+'.wasm'));
  const p={...protocol,games:2,budgetMs:30,roundBudgetsMs:{new:{1:60,2:30,3:30},old:{1:30,2:30,3:30}},
   matchups:protocol.matchups.slice(0,2)};
  writeFileSync(join(dir,'protocol.json'),JSON.stringify(p));
  const original=new DatabaseSync(join(root,'run.sqlite3'),{readOnly:true});
  const row=original.prepare('SELECT seed,payload FROM openings ORDER BY seed LIMIT 1').get()!;original.close();
  const setup=new DatabaseSync(join(dir,'run.sqlite3'));
  setup.exec('CREATE TABLE openings(seed INTEGER PRIMARY KEY,payload BLOB NOT NULL)');
  setup.prepare('INSERT INTO openings VALUES(?,?)').run(row.seed,row.payload);setup.close();
  const run=spawnSync(process.execPath,['--experimental-strip-types','scripts/run-live-ai-match.ts',dir],{encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
  assert.equal(run.status,0,run.stderr+'\n'+run.stdout);
  const status=JSON.parse(readFileSync(join(dir,'status.json'),'utf8'));
  assert.equal(status.status,'complete');assert.equal(status.completed,2);assert.equal(status.preparation.reused,true);
  const db=new DatabaseSync(join(dir,'run.sqlite3'),{readOnly:true});
  const gs=db.prepare('SELECT payload FROM games ORDER BY game').all().map(r=>JSON.parse(inflateSync(r.payload as Uint8Array).toString()));
  assert.equal(db.prepare('SELECT count(*) AS n FROM attempts').get()!.n,0);db.close();
  assert.equal(gs[0].fixedOpeningHash,gs[1].fixedOpeningHash);
  for(const g of gs){
   assert.equal(g.macros.length,18);assert.ok(g.scores.every((s:any)=>s.length===7));
   for(const m of g.macros){
    const expected=m.round===1&&m.controller==='new'?60:30;
    assert.equal(m.budgetMs,expected);
    const ds=g.decisions.filter((d:any)=>d.step>=m.startStep&&d.step<m.endStep);
    assert.ok(ds.length>0);assert.equal(ds[0].spentBeforeMs,0);
    ds.forEach((d:any,i:number)=>{
     assert.equal(d.budgetMs,expected);assert.equal(d.inDiceAction,true);
     assert.equal(d.remainingBeforeMs,Math.max(0,expected-d.spentBeforeMs));
     if(i)assert.equal(d.spentBeforeMs,ds[i-1].spentAfterMs);
    });
   }
   for(const d of g.decisions.filter((d:any)=>d.stage!=='opening'&&!d.inDiceAction))assert.equal(d.budgetMs,30);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
