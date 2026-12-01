import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
const root=resolve(process.argv[2]??'outputs/mcts-terminal-review-20261114-5s');
const status=JSON.parse(readFileSync(join(root,'status.json'),'utf8')),protocol=status.protocol;
assert.equal(status.status,'complete');assert.equal(status.completed,10);
const db=new DatabaseSync(join(root,'run.sqlite3'),{readOnly:true});
const games=db.prepare('SELECT payload FROM games ORDER BY game').all().map(row=>JSON.parse(inflateSync(row.payload as Uint8Array).toString()));
const attempts=db.prepare('SELECT game,attempt,error FROM attempts').all();db.close();assert.equal(games.length,10);
mkdirSync(join(root,'replays'),{recursive:true});
const sum=(row:number[])=>row.reduce((s,x)=>s+x,0),mean=(row:number[])=>sum(row)/row.length;
for(const g of games){
 assert.equal(g.macros.length,18);assert.deepEqual(g.scores.map((s:number[])=>s.length),[7,7]);assert.deepEqual(g.scores.map(sum),g.totals);
 assert.ok(g.decisions.every((d:any)=>d.budgetMs===5000));assert.ok(g.macros.every((d:any)=>d.budgetMs===5000));
 writeFileSync(join(root,'replays',`game-${g.game}.json`),JSON.stringify(g.replay,null,2)+'\n');
 for(const d of g.decisions){const t=d.trace?.terminalReview;if(!t?.worlds)continue;
  assert.equal(d.controller,'new');assert.ok(t.candidates.length<=12);
  assert.equal(t.candidates.find((c:any)=>c.edge===t.selected).sum,Math.max(...t.candidates.map((c:any)=>c.sum)));
  assert.ok(t.rollouts>=t.worlds*t.candidates.length&&t.rollouts<(t.worlds+1)*t.candidates.length);
 }
}
const records=games.map(g=>({id:g.game,dataset:'终局复核 vs 原二轮MCTS · 固定5秒十局',source:{sqlite:join(root,'run.sqlite3'),game:g.game},save:g.replay,
 expectedTotals:g.totals,expectedScores:g.scores,versions:[0,1].map(p=>p===g.newSeat?'终局复核':'原版')}));
const resource=spawnSync(process.execPath,['--experimental-strip-types','scripts/audit-resource-macros.ts',join(root,'resource-actions')],{input:JSON.stringify(records),encoding:'utf8'});
assert.equal(resource.status,0,resource.stderr);
const actions=JSON.parse(readFileSync(join(root,'resource-actions/analysis.json'),'utf8'));
const resourceSummaries=actions.summaries;
const seeds=Array.from({length:5},(_,i)=>{const matches=games.filter(g=>g.seed===protocol.seedStart+i);assert.equal(matches.length,2);return mean(matches.map(g=>g.totals[g.newSeat]-g.totals[1-g.newSeat]));});
const paired=mean(seeds),sem=Math.sqrt(seeds.reduce((s,x)=>s+(x-paired)**2,0)/4/5);
const reviewers=games.flatMap(g=>g.decisions.filter((d:any)=>d.trace?.terminalReview?.candidates.length).map((d:any)=>d.trace.terminalReview));
const roles=Object.fromEntries(['new','old'].map(w=>{const seat=(g:any)=>w==='new'?g.newSeat:1-g.newSeat;return [w,{wins:games.filter(g=>g.winnerController===w).length,meanTotal:mean(games.map(g=>g.totals[seat(g)])),meanScores:Array.from({length:7},(_,i)=>mean(games.map(g=>g.scores[seat(g)][i])))}];}));
const result={scope:'Ten fresh games, five independent seeds with both seats. Shared real-clock 5s per complete dice action; selection/rule changes isolated from production.',protocol,
 roles,meanMargin:paired,seedPairedCI95:[paired-2.776*sem,paired+2.776*sem],ciMethod:'Student t, df4, five swapped-seat seed means; exploratory ten-game result, not confirmation of stable strength.',
 resourceSummaries,terminalReview:{calls:reviewers.length,completed:reviewers.filter((t:any)=>t.worlds>0).length,changed:reviewers.filter((t:any)=>t.worlds&&t.original!==t.selected).length,meanWorlds:mean(reviewers.map((t:any)=>t.worlds)),minWorlds:Math.min(...reviewers.map((t:any)=>t.worlds)),terminalRollouts:sum(reviewers.map((t:any)=>t.rollouts))},
 attempts,budgetWarnings:games.flatMap(g=>g.budgetWarnings),maximumMacroCoreMs:Math.max(...games.map(g=>g.maximumMacroCoreMs)),
 games:games.map(({decisions,...g})=>({...g,replayFile:`replays/game-${g.game}.json`}))};
writeFileSync(join(root,'analysis.json'),JSON.stringify(result,null,2)+'\n');
const esc=(x:any)=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),n=(x:number)=>x.toFixed(2);
const table=(heads:string[],rows:any[][])=>'<div class="scroll"><table><tr>'+heads.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</table></div>';
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const direction=paired>0?'本批均分较高':'本批未获得均分改善';
let html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>完整行动链终局复核 · 五秒十局</title><style>body{font:15px/1.8 system-ui,"PingFang SC";max-width:1250px;margin:30px auto;padding:0 22px;background:#f6f6ef;color:#263f39}h1{font-size:27px}h2{font-size:19px;margin-top:30px}.card{border:1px solid #d8e2d1;border-radius:12px;background:#fffef8;padding:18px;margin:18px 0}.muted{color:#71806e;font-size:13px}a{color:#167c65}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px}td,th{padding:8px;border-bottom:1px solid #dce3d5;text-align:right;white-space:nowrap}th{background:#eaf0e2}td:first-child,th:first-child{text-align:left}summary{cursor:pointer}</style>
<h1>完整行动链终局复核 · 五秒十局</h1><div class="card"><b>实验版 ${roles.new.wins} : ${roles.old.wins} 原版；${direction}。</b><p>实验版均分${n(roles.new.meanTotal)}，原版${n(roles.old.meanTotal)}，平均分差${n(paired)}。按5个换座种子均值计算的约95%区间为 ${result.seedPairedCI95.map(n).join(' ～ ')}。本批只有5对种子，不能据此确认稳定棋力优势；正式默认AI未修改。</p></div>
<p>实验针对“资源的静态潜力可能高过派人后续收益”的问题：对原先使用截断叶子的骰子搜索，分配60%可用时间给原MCTS，40%给完整行动链的真实终局比较。最多12条已有候选，优先为6个不同合法首动作留位，再补入同一首动作的不同后续链。各候选采用相同未来，只有整批都到达真实终局才更新均值；剩余时间继续比较。</p><p>规则、资源与人物估值、旧续弈策略、选牌、后两轮搜索和预算缓存均沿用原版。没有首轮强制派人、职业或特定资源加分。候选终局复核仍受旧续弈策略及有限候选的局限影响。</p>
<h2>逐项得分均值</h2>`;
html+=table(['计分项','实验版','原版','实验版−原版'],labels.map((l,i)=>[l,n(roles.new.meanScores[i]),n(roles.old.meanScores[i]),n(roles.new.meanScores[i]-roles.old.meanScores[i])]));
html+='<h2>资源整备与人物推进</h2><p>分类按整条骰子行动合并；“仅资源”排除人物、晋升、直接分、影响力、取卡、灯笼与大名奖励进展。比例本身不是优化目标，应与终局收益一起判断。</p>';
html+=table(['版本','第一轮仅资源','第二轮仅资源','第三轮仅资源','总人物推进','均分'],resourceSummaries.map((s:any)=>[s.version,...s.byRound.map((r:any)=>r.resource+'/'+r.macros),s.personnel+'/90',n(s.meanScore)]));
html+='<h2>所有十局 · 双方逐项得分与回放</h2><div class="scroll"><table><tr><th>局/种子</th><th>版本/座位</th>'+labels.map(l=>'<th>'+l+'</th>').join('')+'<th>总分</th><th>完整回放</th></tr>';
for(const g of games)for(const p of [0,1])html+='<tr>'+[g.game+'/'+g.seed,(p===g.newSeat?'终局复核':'原版')+'/'+p,...g.scores[p],g.totals[p]].map(x=>'<td>'+esc(x)+'</td>').join('')+`<td><a href="replays/game-${g.game}.json">JSON存档</a></td></tr>`;
html+='</table></div><h2>搜索与预算核验</h2>';
html+=`<p>${result.terminalReview.calls}次复核调用，${result.terminalReview.completed}次完成至少一批共同未来比较，${result.terminalReview.changed}次改变原树搜索首选；平均${n(result.terminalReview.meanWorlds)}批共同未来，累计${result.terminalReview.terminalRollouts}次终局模拟。最长完整骰子行动 ${(result.maximumMacroCoreMs/1000).toFixed(3)}秒；超过预算加50ms容差的行动 ${result.budgetWarnings.length}次。失败尝试${attempts.length}次。</p>`;
html+='<p>所有实际动作均由双方C++核心核对推进，双方七项计分一致；每局存档完整重放至相同最终状态。固定局面测试验证隐藏信息隔离、连锁预算共享、完整批次均值选优，以及选牌和后两轮在相同工作量下与对照一致。</p>';
html+='<h2>结论的范围与下一步</h2><p>这次在相同总时间下给终局复核分配40%时间，同时减少了原树搜索时间；结果不能单独归因于“终局分好／不好”。12条复核候选仍由原树的访问数挑选，好行动链可能未进入名单；续弈也仍使用原静态估值。模拟确实到终局，只保证该条模拟的计分真实，不保证后续策略可靠。</p><p>若本批未改善，应保留原版，不据此调一个资源或职业权重。后续更值得拆开的实验是：在候选生成与续弈中校准“资源保留分＋未来用途”的估值，减少对同一资源两种用途同时奖励的倾向；同时让不同合法首动作及其资源、支付和奖励组合获得完整链比较机会。仍须用独立的固定5秒十局和逐项得分验证，不能以派人次数增加作为验收。</p>';
html+='<p><a href="analysis.json">完整计分与统计</a> · <a href="resource-actions/index.html">逐局逐行动资源明细</a> · <a href="fixed-position-checks.json">八个固定局面诊断</a> · <a href="protocol.json">冻结实验协议和构建哈希</a> · <a href="../opening-resources-20261114/index.html">此前估值调查</a></p></html>';
writeFileSync(join(root,'analysis.html'),html);
console.log(JSON.stringify({roles,meanMargin:paired,ci:result.seedPairedCI95,resources:resourceSummaries.map((s:any)=>({version:s.version,byRound:s.byRound})),terminalReview:result.terminalReview,budgetWarnings:result.budgetWarnings.length,report:join(root,'analysis.html')},null,2));
