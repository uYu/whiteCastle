import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,copyFileSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import vm from 'node:vm';
const root=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s'),p=JSON.parse(readFileSync(join(root,'match/protocol.json'),'utf8'));
assert.equal(p.games,50);assert.equal(p.budgetMs,10000);assert.equal(p.fixedOpening,undefined);assert.equal(p.roundBudgetsMs,undefined);
assert.deepEqual(p.builds.map((b:any)=>b.draftEndRound),[2,2]);
for(const b of p.builds)for(const [ext,key]of [['cpp','sourceSha256'],['wasm','wasmSha256']])assert.equal(createHash('sha256').update(readFileSync(join(root,'match/cores',b.name+'.'+ext))).digest('hex'),b[key]);
for(let i=0;i<50;i+=2){assert.equal(p.matchups[i].seed,38700+i/2);assert.equal(p.matchups[i+1].seed,p.matchups[i].seed);assert.deepEqual([p.matchups[i].newSeat,p.matchups[i+1].newSeat],[0,1]);}
const html=readFileSync(join(root,'index.html'),'utf8'),nodes=new Map<string,any>();
assert.ok(!html.includes('一轮版'));assert.ok(!html.includes('只改变真实选牌'));assert.ok(html.includes('每方各 9 动，互不等待'));
const document={getElementById(id:string){if(!nodes.has(id))nodes.set(id,{style:{},textContent:'',innerHTML:'',setAttribute(){}});return nodes.get(id);}};
const context=vm.createContext({document,Date,Math,JSON,Number,String,Object,Array,Promise,setTimeout(){}});
vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)![1].replace(/poll\(\);\s*$/,''),context);
context.fixture={suite:JSON.parse(readFileSync(join(root,'suite.json'),'utf8')),status:JSON.parse(readFileSync(join(root,'match/status.json'),'utf8'))};
vm.runInContext('suite=fixture.suite;states={"optimized-head-to-head":fixture.status};render();',context);
assert.match(nodes.get('newName').innerHTML,/最优版 · 第2轮末/);assert.match(nodes.get('oldName').innerHTML,/昨日版 · 第二轮末/);
assert.match(nodes.get('variable').textContent,/双方均二轮选牌/);assert.equal((nodes.get('games').innerHTML.match(/data-game=/g)||[]).length,50);
const dir=mkdtempSync(join(tmpdir(),'whitecastle-optimized-smoke-'));
try{
 mkdirSync(join(dir,'cores'));writeFileSync(join(dir,'protocol.json'),JSON.stringify({...p,games:2,budgetMs:40,matchups:p.matchups.slice(0,2)}));
 for(const w of ['new','old'])copyFileSync(join(root,'match/cores',w+'.wasm'),join(dir,'cores',w+'.wasm'));
 const run=spawnSync(process.execPath,['--experimental-strip-types','scripts/run-live-ai-match.ts',dir],{encoding:'utf8',timeout:120000});assert.equal(run.status,0,run.stderr);
 const s=JSON.parse(readFileSync(join(dir,'status.json'),'utf8'));assert.equal(s.status,'complete');assert.equal(s.completed,2);
 const db=new DatabaseSync(join(dir,'run.sqlite3'),{readOnly:true});let calls=0;
 for(const r of db.prepare('SELECT payload FROM games').all()){
  const g=JSON.parse(inflateSync(r.payload as Uint8Array).toString());assert.equal(g.macros.length,18);assert.deepEqual(g.scores.map((x:any)=>x.length),[7,7]);
  for(const d of g.decisions){assert.equal(d.trace.horizon.endRound,d.round===1?2:0);assert.equal(d.trace.horizon.pendingCutoffs,0);calls++;}
  for(const w of ['new','old'])assert.equal(g.history.filter((h:any)=>h.controller===w).length,9);
 }
 db.close();console.log(JSON.stringify({passed:true,plannedGames:50,budgetMs:10000,bothDraftEndRound:2,smokeGames:2,validatedDecisionCalls:calls,independentNineMoveCurves:true}));
}finally{rmSync(dir,{recursive:true,force:true});}
