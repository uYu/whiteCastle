import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const root=resolve(process.argv[2]??'outputs/ai-reward-match-20261111-2s');
const budgetMs=Number(process.argv[3]??2000);
assert.ok(Number.isInteger(budgetMs)&&budgetMs>0&&budgetMs<=10000,'Invalid whole-action budget');
assert.ok(!existsSync(join(root,'protocol.json')),'Use a fresh match directory');
const sha=x=>createHash('sha256').update(x).digest('hex');
const repaired='outputs/resource-planning-20261111/reward-safe/stochastic';
const frozen='audits/strategy-normal-37000-1041dad8f879';
const mcts=JSON.parse(readFileSync(join(repaired,'manifest.json'),'utf8'));
const legacy=JSON.parse(readFileSync(join(frozen,'wasm-build.json'),'utf8'));
mkdirSync(join(root,'cores'),{recursive:true});

const original=readFileSync(join(frozen,'candidate-source.cpp'),'utf8');
assert.equal(sha(original),legacy.sourceSha256);
assert.equal(sha(readFileSync(join(frozen,'after.wasm'))),legacy.wasmSha256);
const needle='const double totalBudget = difficulty == 2 ? 8000 : 5000;';
assert.equal(original.split(needle).length,2);
const source=budgetMs===5000?original:original.replace(needle,`const double totalBudget = ${budgetMs};`);
const cpp=join(root,'cores/old.cpp'),wasm=join(root,'cores/old.wasm');
writeFileSync(cpp,source);
if(budgetMs===5000){copyFileSync(join(frozen,'after.wasm'),wasm);}else{
const result=spawnSync(process.env.EMXX??'em++',[cpp,...legacy.flags,'-o',wasm],{
 env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')},stdio:'inherit'});
if(result.error)throw result.error;assert.equal(result.status,0);
}
const mctsSource=readFileSync(join(repaired,'reward-safe.cpp'));
const mctsBytes=readFileSync(join(repaired,'after.wasm'));
assert.equal(sha(mctsSource),mcts.sourceSha256);assert.equal(sha(mctsBytes),mcts.wasmSha256);
writeFileSync(join(root,'cores/new.cpp'),mctsSource);writeFileSync(join(root,'cores/new.wasm'),mctsBytes);
const builds=[
 {name:'old',mode:'legacy',parentSourceSha256:legacy.sourceSha256,parentWasmSha256:legacy.wasmSha256,
  sourceSha256:sha(source),wasmSha256:sha(readFileSync(wasm)),flags:legacy.flags},
 {name:'new',mode:'stochastic-mcts',...mcts}
];
const protocol={schema:2,title:`修复 MCTS vs 旧最强 AI · ${budgetMs/1000} 秒 20 局`,games:20,budgetMs,seedStart:38200,
 matchups:Array.from({length:20},(_,i)=>({game:i+1,seed:38200+Math.floor(i/2),newSeat:i%2})),builds,
 labels:{new:'修复随机宏动作 MCTS',old:'旧最强 AI · 1041'},shortLabels:{new:'修复 MCTS',old:'旧强 AI'},
 description:`10 个固定种子，逐一种子交换座位，各打两局。双方每整动共享 ${budgetMs/1000} 秒，连锁选择复用剩余预算。单进程顺序对战，已启用防休眠。`,
 method:'Repaired stochastic macro UCT (op13, Gumbel top-k proposals, no learned model) versus frozen strongest legacy 1041. Candidate uses searchActions free-reward filter in tree, proposals and rollouts. Legacy uses the unmodified frozen core at 5000ms normal difficulty; other budgets change only totalBudget; retains original reserve, cache, exact stops, search widths and original stopping conditions. Both share real-clock whole-dice allowance across linked choices. Ten seeds paired by swapped seats; single sequential process, no concurrent search. All actions, state transitions, replays and seven-component scores validated by both C++ cores. Budget is recorded in budgetMs; 5000ms is the formal baseline evaluation allowance.'};
writeFileSync(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
copyFileSync('scripts/live-ai-match.html',join(root,'index.html'));
writeFileSync(join(root,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},games:protocol.matchups.map(g=>({...g,status:'pending',history:[]})),updatedAt:new Date().toISOString()}));
console.log(root);
