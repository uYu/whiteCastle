import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';

const root=resolve(process.argv[2]??'outputs/mcts-fixed-opening-20261112-5s');
assert.ok(!existsSync(join(root,'protocol.json')),'Preserve existing runs');
const parentDir=resolve('outputs/mcts-round2-horizon-20261112-5s');
const parent=JSON.parse(readFileSync(join(parentDir,'protocol.json'),'utf8'));
assert.equal(JSON.parse(readFileSync(join(parentDir,'validation.json'),'utf8')).status,'pass');
const sha=x=>createHash('sha256').update(x).digest('hex');
mkdirSync(join(root,'cores'),{recursive:true});
for(const b of parent.builds)for(const [ext,key]of [['cpp','sourceSha256'],['wasm','wasmSha256']]){
 const path=join(parentDir,'cores',b.name+'.'+ext);assert.equal(sha(readFileSync(path)),b[key]);
 copyFileSync(path,join(root,'cores',b.name+'.'+ext));
}
const protocol={schema:4,title:'固定选牌 · 第一轮截断 vs 完整模拟 · 5 秒 20 局',
 games:20,budgetMs:5000,seedStart:38400,
 matchups:Array.from({length:20},(_,i)=>({game:i+1,seed:38400+Math.floor(i/2),newSeat:i%2})),
 builds:parent.builds.map(b=>b.name==='new'?{...b,
  horizonActivation:'Real round-1 decisions after a frozen, control-generated draft prefix; no experimental setup search'}:b),
 fixedOpening:{policy:'old',budgetMs:5000,storage:'openings table in run.sqlite3',
  method:'One legal control-generated draft/resource prefix per seed, restored exactly for both swapped-seat games. Fresh search instances after replay, with no inherited setup search budget.'},
 labels:{new:'实验 MCTS · 仅第一轮截断',old:'当前 MCTS · 完整模拟'},shortLabels:{new:'实验版',old:'当前版'},
 description:'先由当前版为每个种子完成双方选牌及初始资源分配。同一种子的两局重放完全相同的开局，交换实验席位。实验版仅第一轮决策搜至第二轮庭园结算结束；当前版始终模拟到终局，后两轮双方相同。10 个新种子共 20 局，每整动共享 5 秒，启用防休眠。',
 method:'Draft ablation of the validated round-2-horizon experiment. Both exact Wasm binaries are frozen and unchanged. Control MCTS prepares both seats once per seed; the complete setup prefix and state hash are saved in SQLite and replayed for both seat assignments. No first-die action is preselected. All searches use fresh per-game instances, shared 5000ms whole-die allowance and existing reward/chance handling. Every C++ transition, all seven score components and full replay (including setup) are checked.'};
writeFileSync(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
copyFileSync('scripts/live-ai-match.html',join(root,'index.html'));
writeFileSync(join(root,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},
 games:protocol.matchups.map(g=>({...g,status:'pending',history:[]})),updatedAt:new Date().toISOString()}));
console.log(root);
