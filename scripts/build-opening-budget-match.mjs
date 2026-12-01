import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';

const root=resolve(process.argv[2]??'outputs/mcts-opening-budget-20261112-10vs5');
assert.ok(!existsSync(join(root,'protocol.json')),'Preserve existing runs');
const sourceRun=resolve('outputs/mcts-fixed-opening-20261112-5s');
const parent=JSON.parse(readFileSync(join(sourceRun,'protocol.json'),'utf8'));
assert.equal(JSON.parse(readFileSync(join(sourceRun,'status.json'),'utf8')).status,'complete');
const core=parent.builds.find(b=>b.name==='new');
assert.equal(core.horizonRound,2);
const sha=x=>createHash('sha256').update(x).digest('hex');
mkdirSync(join(root,'cores'),{recursive:true});
for(const [ext,key]of [['cpp','sourceSha256'],['wasm','wasmSha256']]){
 const source=join(sourceRun,'cores/new.'+ext);assert.equal(sha(readFileSync(source)),core[key]);
 for(const who of ['new','old'])copyFileSync(source,join(root,'cores',who+'.'+ext));
}
const sourcePath=join(sourceRun,'run.sqlite3'),sourceDb=new DatabaseSync(sourcePath,{readOnly:true});
const saved=sourceDb.prepare('SELECT seed,payload FROM openings ORDER BY seed').all();sourceDb.close();
assert.equal(saved.length,10);
const stateHashes={},payloadHashes={};
const db=new DatabaseSync(join(root,'run.sqlite3'));db.exec('CREATE TABLE openings(seed INTEGER PRIMARY KEY,payload BLOB NOT NULL);');
for(const row of saved){
 const o=JSON.parse(inflateSync(row.payload).toString());assert.equal(o.seed,row.seed);
 assert.equal(o.replay.actions.filter(a=>a.type==='draft').length,2);
 assert.ok(o.replay.actions.every(a=>a.type!=='place'));
 stateHashes[String(row.seed)]=o.stateHash;payloadHashes[String(row.seed)]=sha(row.payload);
 db.prepare('INSERT INTO openings VALUES(?,?)').run(row.seed,row.payload);
}db.close();
const builds=['new','old'].map(name=>({...core,name}));
const protocol={schema:5,title:'同一截断 MCTS · 首轮 10 秒 vs 5 秒 · 20 局',games:20,budgetMs:5000,
 roundBudgetsMs:{new:{1:10000,2:5000,3:5000},old:{1:5000,2:5000,3:5000}},
 budgetScope:'Round budgets apply only inside a complete dice action. Standalone round-end reward decisions use the common 5000ms budget.',
 budgetDescription:'20 局 · 首轮每整动 10 秒 vs 5 秒 · 后两轮双方均 5 秒 · 连锁选择共享预算',
 seedStart:saved[0].seed,matchups:parent.matchups,builds,
 fixedOpening:{reuseExisting:true,policy:'imported',budgetMs:5000,sourceRun,sourceDatabaseSha256:sha(readFileSync(sourcePath)),
  sourcePolicyWasmSha256:parent.builds.find(b=>b.name==='old').wasmSha256,stateHashes,payloadHashes,
  storage:'Exact original compressed opening payloads copied into openings table in run.sqlite3'},
 labels:{new:'10 秒组 · 首轮 10 秒',old:'5 秒组 · 首轮 5 秒'},shortLabels:{new:'10 秒组',old:'5 秒组'},
 downloadPrefix:'mcts-opening-10s-vs-5s',
 description:'双方使用完全相同的第一轮截断 MCTS：第一轮搜至第二轮庭园结算结束，后两轮搜至终局。原样复用上一轮 10 个固定选牌后开局，各换座两局。唯一变量是第一轮完整骰子行动的共享预算：10 秒组 10 秒，5 秒组 5 秒；后两轮及独立轮末奖励选择均为 5 秒。单进程顺序对战，启用防休眠。',
 method:'Search-budget scaling experiment, not an equal-compute strength comparison. Both controllers use byte-identical validated round-2-horizon C++/Wasm. Reuse exact fixed-opening payloads, with no new setup search. Select the per-side, per-round budget once at dice-action start and reuse that value for every linked choice. No other search/rule/valuation parameter changes. Both cores validate every transition, complete replay and all seven final score components.'};
writeFileSync(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
copyFileSync('scripts/live-ai-match.html',join(root,'index.html'));
writeFileSync(join(root,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},
 games:protocol.matchups.map(g=>({...g,status:'pending',history:[]})),updatedAt:new Date().toISOString()}));
console.log(root);
