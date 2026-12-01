import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/mcts-optimized-vs-yesterday-20261113-10s');
const finishPartial=process.argv.includes('--finish-build')&&existsSync(join(root,'suite-status.json'))&&
 JSON.parse(readFileSync(join(root,'suite-status.json'),'utf8')).status==='ready'&&!existsSync(join(root,'match/run.sqlite3'))&&!existsSync(join(root,'index.html'));
assert.ok(!existsSync(join(root,'suite.json'))||finishPartial,'Preserve existing experiments');
const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s');
const optimized=join(parent,'performance/eval-player'),yesterday=resolve('outputs/mcts-draft-horizons-20261112-10s/round-2');
const candidate=JSON.parse(readFileSync(join(optimized,'build.json'),'utf8')).builds.find(b=>b.draftEndRound===2);
const prior=JSON.parse(readFileSync(join(yesterday,'protocol.json'),'utf8')).builds.find(b=>b.name==='new');
assert.equal(candidate.name,'old');assert.equal(prior.draftEndRound,2);
assert.equal(prior.wasmSha256,'cffe2e5354da09cd337c971a7c38dfcbbedd304cfe042f273b4492e5fd52f4fa');
const sha=x=>createHash('sha256').update(x).digest('hex'),dir=join(root,'match');mkdirSync(join(dir,'cores'),{recursive:true});
const builds=[];
for(const [name,meta,from,stem]of [['new',candidate,optimized,'old'],['old',prior,join(yesterday,'cores'),'new']]){
 for(const [ext,key]of [['cpp','sourceSha256'],['wasm','wasmSha256']]){
  const source=join(from,stem+'.'+ext),bytes=readFileSync(source);assert.equal(sha(bytes),meta[key]);
  if(ext==='cpp')assert.match(bytes.toString(),/constexpr int draftSearchEndRound=2;/);
  copyFileSync(source,join(dir,'cores',name+'.'+ext));
 }
 builds.push({...meta,name,mode:'stochastic-mcts',horizonRound:2,draftEndRound:2,
  parentDirectory:from,parentFileStem:stem,
  dicePolicy:'Both real round-1 dice/reward searches end after round-2 garden settlement; real rounds 2 and 3 search to terminal.'});
}
for(const file of ['correctness.json','native-evaluation-checks.json','boundaries.json'])assert.equal(JSON.parse(readFileSync(join(optimized,file),'utf8')).passed,true);
assert.equal(JSON.parse(readFileSync(join(optimized,'fixed-work-5000.json'),'utf8')).fullDecisionTraceAndActionChainChecksPassed,true);
const matchups=Array.from({length:50},(_,i)=>({game:i+1,seed:38700+Math.floor(i/2),newSeat:i%2}));
const protocol={schema:8,title:'最优版 vs 昨日版 · 二轮选牌 · 10 秒 · 50 局',games:50,budgetMs:10000,seedStart:38700,matchups,builds,
 labels:{new:'最优版 · 节点＋估值复用 · 二轮选牌',old:'昨日版 · 原二轮选牌'},shortLabels:{new:'最优版',old:'昨日版'},
 budgetDescription:'双方全程每整动共享 10 秒 · 均选牌搜到第二轮末 · 25 个新种子换座 · 共 50 局',
 description:'最优版采用已验证的临时节点／State 容量复用和严格依赖一致时的玩家估值复用；昨日版直接使用 2026-11-12 冻结的二轮选牌 Wasm（cffe2e5354da）。双方选牌与初始资源链均搜至第二轮庭园结算结束；第一轮骰子行动搜至第二轮末，后两轮搜至终局。每个整动及其连锁选择共享 10 秒。25 个新种子 38700–38724，逐种子交换座位，单进程顺序执行，防休眠随任务释放。',
 method:'Frozen verified optimized round-2-draft core (eval-player/old) versus the original Nov-12 round-2-draft core (round-2/cores/new). No rebuilding, retraining, horizon/valuation/candidate/sampling/budget change. Actual draft in every game; no fixed opening. Both C++ cores validate every real transition and final seven-part score; complete replays and diagnostics are stored for all 50 games.',
 sampleGameIds:[1,2,13,14,25,26,37,38,49,50],downloadPrefix:'optimized-vs-yesterday-r2-10s'};
writeFileSync(join(dir,'protocol.json'),JSON.stringify(protocol,null,2));
copyFileSync('scripts/live-ai-match.html',join(dir,'index.html'));
writeFileSync(join(dir,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},games:matchups.map(g=>({...g,status:'pending',history:[]})),updatedAt:new Date().toISOString()}));
const suite={schema:1,title:protocol.title,groups:[{id:'optimized-head-to-head',path:'match',round:2,title:protocol.title,games:50}],totalGames:50,budgetMs:10000,
 description:protocol.description,createdAt:new Date().toISOString(),parentRun:parent};
writeFileSync(join(root,'suite.json'),JSON.stringify(suite,null,2));
writeFileSync(join(root,'suite-status.json'),JSON.stringify({status:'ready',updatedAt:new Date().toISOString(),groups:[{id:suite.groups[0].id,status:'pending'}]}));
writeFileSync(join(root,'chart-history.json'),JSON.stringify({groups:{}}));
let page=readFileSync(join(parent,'index.html'),'utf8').replaceAll('一轮版','最优版').replaceAll('二轮版','昨日版');
const replace=(from,to)=>{assert.ok(page.includes(from),from);page=page.replaceAll(from,to);};
replace('<title>选牌搜索 · 双组实验台</title>','<title>最优版 vs 昨日版 · 二轮选牌 · 10 秒</title>');
replace('第一轮末选牌 vs 第二轮末选牌。双方全程 10 秒，25 个新种子换座，共 50 局。','节点＋估值复用版 vs 昨日冻结版。双方二轮选牌，全程每整动 10 秒，25 个新种子换座，共 50 局。');
replace('<h3>选牌搜到第${g.round}轮末</h3>','<h3>最优版 vs 昨日版</h3>');
replace('`实验 ${group.round===1?\'01\':\'02\'} · 选牌搜到第${group.round}轮末`','`实验 01 · 双方二轮选牌`');
replace('只改变真实选牌的搜索终点','只改变工程实现');
replace('初始资源选择跟随选牌终点。庭园奖励全部结算后再截断，用原局面估值回传。','最优版复用节点容量与未变化的玩家估值；昨日版保留原实现。相同工作量下完整决策与行动链已验证一致。');
replace('选牌之后，两边策略完全相同','双方选牌与骰子搜索策略相同');
replace('`最优版搜至第一轮末，昨日版搜至第二轮末`','`双方均二轮选牌，仅比较工程提速`');
replace('每 2 秒刷新 · <a href="analysis.html">本轮50局结果与逐项得分</a>','每 2 秒刷新 · <a href="../mcts-draft-r1-vs-r2-20261113-10s/performance/eval-player/index.html">提速验证</a> · <a href="analysis.html">最终统计</a>');
writeFileSync(join(root,'index.html'),page);
writeFileSync(join(root,'analysis.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>对战最终统计</title><body style="font:16px/1.8 system-ui;max-width:900px;margin:40px auto;padding:20px"><h1>50 局对战进行中</h1><p>最终统计将在对战结束后自动生成，固定采样 10 局并列出双方全部七项得分。实时得分、逐局明细和存档下载请查看 <a href="index.html">监控页面</a>。</p></body></html>');
console.log(JSON.stringify({root,builds:builds.map(({name,draftEndRound,wasmSha256})=>({name,draftEndRound,wasmSha256})),games:50,budgetMs:10000,seeds:[38700,38724]},null,2));
