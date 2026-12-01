import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,copyFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import vm from 'node:vm';

const root=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s');
const protocol=JSON.parse(readFileSync(join(root,'match/protocol.json'),'utf8'));
const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');
test('head-to-head uses frozen round-1 and round-2 draft programs and fifty fresh paired games',()=>{
 assert.equal(protocol.games,50);assert.equal(protocol.budgetMs,10000);assert.equal(protocol.fixedOpening,undefined);assert.equal(protocol.roundBudgetsMs,undefined);
 assert.deepEqual(protocol.builds.map((b:any)=>b.draftEndRound),[1,2]);
 for(const [i,b]of protocol.builds.entries()){
  for(const [ext,key]of [['cpp','sourceSha256'],['wasm','wasmSha256']]){
   const content=readFileSync(join(root,'match/cores',b.name+'.'+ext));assert.equal(sha(content),b[key]);
   assert.deepEqual(content,readFileSync(`outputs/mcts-draft-horizons-20261112-10s/round-${i+1}/cores/new.${ext}`));
  }
 }
 assert.equal(protocol.matchups.length,50);
 for(let i=0;i<50;i+=2){const a=protocol.matchups[i],b=protocol.matchups[i+1];assert.equal(a.seed,38600+i/2);assert.equal(b.seed,a.seed);assert.deepEqual([a.newSeat,b.newSeat],[0,1]);}
});

test('head-to-head monitor labels the second-round controller correctly and retains independent 1–9 curves',()=>{
 const html=readFileSync(join(root,'index.html'),'utf8');
 assert.ok(html.includes('一轮版 vs 二轮版'));assert.ok(html.includes('二轮版 · 第二轮末'));assert.ok(!html.includes('二轮版 · 终局'));
 assert.ok(!html.includes('二轮版搜至终局'));assert.ok(html.includes('每方各 9 动，互不等待'));
 const nodes=new Map<string,any>(),document={getElementById(id:string){if(!nodes.has(id))nodes.set(id,{style:{},textContent:'',innerHTML:'',setAttribute(){}});return nodes.get(id);}};
 const context=vm.createContext({document,Date,Math,JSON,Number,String,Object,Array,Promise,setTimeout(){}});
 const script=html.match(/<script>([\s\S]*?)<\/script>/)![1].replace(/poll\(\);\s*$/,'');
 vm.runInContext(script,context);
 context.fixture={suite:JSON.parse(readFileSync(join(root,'suite.json'),'utf8')),status:JSON.parse(readFileSync(join(root,'match/status.json'),'utf8'))};
 vm.runInContext('suite=fixture.suite;states={"head-to-head":fixture.status};render();',context);
 assert.match(nodes.get('oldName').innerHTML,/二轮版 · 第二轮末/);assert.match(nodes.get('variable').textContent,/一轮版搜至第一轮末，二轮版搜至第二轮末/);
 assert.match(nodes.get('liveChart').innerHTML,/第一轮 · 1–3 动/);assert.equal((nodes.get('games').innerHTML.match(/data-game=/g)||[]).length,50);
});

test('direct matchup smoke completes both seats with correct draft horizons and complete C++ replays/scores',()=>{
 const temp=mkdtempSync(join(tmpdir(),'wc-draft-h2h-'));
 try{
  mkdirSync(join(temp,'cores'));const p={...protocol,games:2,budgetMs:40,matchups:protocol.matchups.slice(0,2)};
  writeFileSync(join(temp,'protocol.json'),JSON.stringify(p));
  for(const who of ['new','old'])copyFileSync(join(root,'match/cores',who+'.wasm'),join(temp,'cores',who+'.wasm'));
  const run=spawnSync(process.execPath,['--experimental-strip-types','scripts/run-live-ai-match.ts',temp],{encoding:'utf8',timeout:120000});assert.equal(run.status,0,run.stderr);
  const status=JSON.parse(readFileSync(join(temp,'status.json'),'utf8'));assert.equal(status.status,'complete');assert.equal(status.completed,2);
  const db=new DatabaseSync(join(temp,'run.sqlite3'),{readOnly:true});
  for(const row of db.prepare('SELECT payload FROM games').all()){
   const g=JSON.parse(inflateSync(row.payload as Uint8Array).toString());assert.equal(g.macros.length,18);assert.deepEqual(g.scores.map((s:number[])=>s.length),[7,7]);
   assert.equal(g.replay.actions.filter((a:any)=>a.type==='draft').length,2);
   for(const d of g.decisions){const setup=d.round===1&&d.turn===0&&!d.inDiceAction;assert.equal(d.trace.horizon.endRound,setup?(d.controller==='new'?1:2):d.round===1?2:0);}
  }
  db.close();for(const g of status.games)for(const who of ['new','old'])assert.equal(g.history.filter((h:any)=>h.controller===who).length,9);
 }finally{rmSync(temp,{recursive:true,force:true});}
});
