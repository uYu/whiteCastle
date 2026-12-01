import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';

const root=resolve(process.argv[2]??'outputs/mcts-draft-r1-vs-r2-20261113-10s');
assert.ok(!existsSync(join(root,'suite.json')),'Preserve existing experiments');
const parent=resolve('outputs/mcts-draft-horizons-20261112-10s');
assert.equal(JSON.parse(readFileSync(join(parent,'suite-status.json'),'utf8')).status,'complete');
const sha=x=>createHash('sha256').update(x).digest('hex');
const dir=join(root,'match');mkdirSync(join(dir,'cores'),{recursive:true});
const builds=[];
for(const [name,round]of [['new',1],['old',2]]){
 const p=JSON.parse(readFileSync(join(parent,'round-'+round,'protocol.json'),'utf8'));
 const source=p.builds.find(b=>b.name==='new');assert.equal(source.draftEndRound,round);
 for(const [ext,key]of [['cpp','sourceSha256'],['wasm','wasmSha256']]){
  const path=join(parent,'round-'+round,'cores/new.'+ext);assert.equal(sha(readFileSync(path)),source[key]);
  copyFileSync(path,join(dir,'cores',name+'.'+ext));
 }
 builds.push({...source,name});
}
const normalized=['new','old'].map(w=>readFileSync(join(dir,'cores',w+'.cpp'),'utf8').replace(/constexpr int draftSearchEndRound=\d;/,'constexpr int draftSearchEndRound=X;'));
assert.equal(normalized[0],normalized[1]);
const matchups=Array.from({length:50},(_,i)=>({game:i+1,seed:38600+Math.floor(i/2),newSeat:i%2}));
const protocol={schema:7,title:'一轮版 vs 二轮版 · 10 秒 · 50 局',games:50,budgetMs:10000,seedStart:38600,matchups,builds,
 labels:{new:'一轮版 · 选牌搜至第一轮末',old:'二轮版 · 选牌搜至第二轮末'},shortLabels:{new:'一轮版',old:'二轮版'},
 budgetDescription:'双方全程每整动共享 10 秒 · 25 个新种子换座 · 共 50 局',
 description:'直接对战：一轮版选牌及初始资源选择搜到第一轮庭园结算结束，二轮版搜到第二轮庭园结算结束。双方后续骰子策略相同：第一轮搜至第二轮末，后两轮搜至终局。每个完整骰子行动及其连锁选择共享 10 秒，选牌及初始资源链也共享 10 秒。25 个新种子 38600–38624，各交换座位共 50 局。单进程顺序运行，启用防休眠。',
 method:'Frozen validated C++/Wasm reused without rebuilding or modifying search. The only source difference is draftSearchEndRound=1 vs 2. Actual draft every game, no fixed opening. Both sides use identical post-draft dice search and 10000ms shared chain budgets. All transitions, full replays and all seven score components are validated by both C++ cores.',
 downloadPrefix:'mcts-draft-r1-vs-r2-10s'};
writeFileSync(join(dir,'protocol.json'),JSON.stringify(protocol,null,2));
copyFileSync('scripts/live-ai-match.html',join(dir,'index.html'));
writeFileSync(join(dir,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},games:matchups.map(g=>({...g,status:'pending',history:[]})),updatedAt:new Date().toISOString()}));
const suite={schema:1,title:'一轮版 vs 二轮版',groups:[{id:'head-to-head',path:'match',round:1,title:protocol.title,games:50}],totalGames:50,budgetMs:10000,
 description:protocol.description,createdAt:new Date().toISOString(),parentRun:parent};
writeFileSync(join(root,'suite.json'),JSON.stringify(suite,null,2));
writeFileSync(join(root,'suite-status.json'),JSON.stringify({status:'ready',updatedAt:new Date().toISOString(),groups:[{id:'head-to-head',status:'pending'}]}));
writeFileSync(join(root,'chart-history.json'),JSON.stringify({groups:{}}));
let page=readFileSync('scripts/live-draft-suite.html','utf8').replaceAll('新选牌','一轮版').replaceAll('老选牌','二轮版').replaceAll('新方','一轮版').replaceAll('老方','二轮版');
const replace=(a,b)=>{assert.ok(page.includes(a),a);page=page.replaceAll(a,b);};
replace('选牌搜索，看到哪一轮？','一轮版 vs 二轮版');
replace('一轮末与二轮末，分别挑战二轮版。相同思考时间、相同种子、交换座位，让选牌本身接受检验。','第一轮末选牌 vs 第二轮末选牌。双方全程 10 秒，25 个新种子换座，共 50 局。');
replace('对照：二轮版 · 搜至终局','对照：二轮版 · 搜至第二轮末');
replace('二轮版 · 终局','二轮版 · 第二轮末');
replace('一轮版搜到第${group.round}轮末，二轮版搜至终局','一轮版搜至第一轮末，二轮版搜至第二轮末');
replace('两组复用同一套种子。','一轮版与二轮版直接交手。');
replace(' · 2 组实验',' · 直接对战');
replace('共 2 组 · 每组 50 局','1 组 · 50 局');
replace('<span class="new">新</span> / <span class="old">老</span>','<span class="new">一轮版</span> / <span class="old">二轮版</span>');
replace('每 2 秒刷新 · 完整保存得分和回放','每 2 秒刷新 · <a href="../mcts-draft-horizons-20261112-10s/analysis.html">上轮100局分析</a>');
replace('</head>','<style>.groups{grid-template-columns:1fr}.group .between:nth-child(2){display:flex}.group-score{position:static}</style></head>');
writeFileSync(join(root,'index.html'),page);
console.log(root);
