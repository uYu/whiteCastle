import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/neural-leaf-uct-20261115');
const status=JSON.parse(readFileSync(join(root,'status.json'),'utf8')),protocol=status.protocol;
assert.equal(status.status,'complete');assert.equal(status.completed,10);
const db=new DatabaseSync(join(root,'run.sqlite3'),{readOnly:true});
const games=db.prepare('SELECT payload FROM games ORDER BY game').all().map(row=>JSON.parse(inflateSync(row.payload as Uint8Array).toString()));
const attempts=db.prepare('SELECT game,attempt,error FROM attempts').all();db.close();assert.equal(games.length,10);
const sum=(row:number[])=>row.reduce((s,x)=>s+x,0),mean=(row:number[])=>row.length?sum(row)/row.length:0;
mkdirSync(join(root,'replays'),{recursive:true});
for(const g of games){
 assert.equal(g.macros.length,18);assert.deepEqual(g.scores.map((s:number[])=>s.length),[7,7]);assert.deepEqual(g.scores.map(sum),g.totals);
 assert.ok(g.decisions.every((d:any)=>d.budgetMs===5000));
 for(const d of g.decisions.filter((d:any)=>d.controller==='new')){
  const t=d.trace.neuralLeaf;assert.equal(t.attempted,t.committed+t.discarded);assert.equal(d.iterations,d.terminalHits+t.committed);assert.equal(d.rollouts,0);assert.equal(d.rolloutSteps,0);
 }
 writeFileSync(join(root,'replays',`game-${g.game}.json`),JSON.stringify(g.replay,null,2)+'\n');
}
const resourceRecords=games.map(g=>({id:g.game,dataset:'学习价值UCT vs 当前正式AI · 固定5秒十局',source:{sqlite:join(root,'run.sqlite3'),game:g.game},save:g.replay,
 expectedTotals:g.totals,expectedScores:g.scores,versions:[0,1].map(p=>p===g.newSeat?'学习价值UCT':'当前正式版')}));
const audit=spawnSync(process.execPath,['--experimental-strip-types','scripts/audit-resource-macros.ts',join(root,'resource-actions')],{input:JSON.stringify(resourceRecords),encoding:'utf8'});assert.equal(audit.status,0,audit.stderr);
const resources=JSON.parse(readFileSync(join(root,'resource-actions/analysis.json'),'utf8'));
const roles=Object.fromEntries(['new','old'].map(w=>{const p=(g:any)=>w==='new'?g.newSeat:1-g.newSeat;return [w,{wins:games.filter(g=>g.winnerController===w).length,meanScore:mean(games.map(g=>g.totals[p(g)])),components:Array.from({length:7},(_,i)=>mean(games.map(g=>g.scores[p(g)][i])))}];}));
const margins=Array.from({length:5},(_,i)=>{const gs=games.filter(g=>g.seed===protocol.seedStart+i);assert.equal(gs.length,2);return mean(gs.map(g=>g.totals[g.newSeat]-g.totals[1-g.newSeat]));});
const margin=mean(margins),sem=Math.sqrt(margins.reduce((s,x)=>s+(x-margin)**2,0)/4/5);
const calls=games.flatMap(g=>g.decisions.filter((d:any)=>d.controller==='new'));
const starts=games.flatMap(g=>g.macros.filter((m:any)=>m.controller==='new').map((m:any)=>g.decisions.find((d:any)=>d.step===m.startStep)));
const result={scope:'Frozen learned value head integrated into formula-free UCT; ten fresh system-level games against current default, not an isolated neural-head ablation.',protocol,
 roles,meanMargin:margin,seedPairedCI95:[margin-2.776*sem,margin+2.776*sem],seedMeans:margins,resourceSummaries:resources.summaries,
 neural:{calls:calls.length,learnedLeaves:sum(calls.map((d:any)=>d.trace.neuralLeaf.committed)),discarded:sum(calls.map((d:any)=>d.trace.neuralLeaf.discarded)),actualTerminalReturns:sum(calls.map((d:any)=>d.terminalHits)),maxDepth:Math.max(...calls.map((d:any)=>d.maxDepth)),
  startingActions:starts.length,fullyCoveredStarts:starts.filter((d:any)=>!d.roots.length||d.roots.every((r:any)=>r.visits>0)).length,visitedRootActions:sum(starts.map((d:any)=>d.roots.filter((r:any)=>r.visits>0).length)),legalRootActions:sum(starts.map((d:any)=>d.roots.length))},
 attempts,budgetWarnings:games.flatMap(g=>g.budgetWarnings),maximumMacroCoreMs:Math.max(...games.map(g=>g.maximumMacroCoreMs)),
 games:games.map(({decisions,...g})=>({...g,replayFile:`replays/game-${g.game}.json`}))};
writeFileSync(join(root,'analysis.json'),JSON.stringify(result,null,2)+'\n');
const source=readFileSync(join(root,'cores/new.cpp'),'utf8'),build=JSON.parse(readFileSync(join(root,'build.json'),'utf8'));
for(const banned of ['resourceValueAt(', 'effectValue(', 'planTurn(', 'positionValue(', 'rankNodes(', 'legacyBias', 'roundHorizonValue('])assert.ok(!source.includes(banned));
assert.equal(createHash('sha256').update(readFileSync(join(root,'model.json'))).digest('hex'),build.modelSha256);
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'],n=(x:number)=>x.toFixed(2);
const esc=(x:any)=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const table=(heads:any[],rows:any[][])=>'<div class="scroll"><table><tr>'+heads.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</table></div>';
let html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>减少手工公式：学习价值UCT</title><style>body{font:15px/1.8 system-ui,"PingFang SC";max-width:1250px;margin:30px auto;padding:0 22px;background:#f5f5ee;color:#203d36}h1{font-size:27px}h2{font-size:19px;margin-top:30px}.card{background:#fffef8;border:1px solid #d8e1d1;border-radius:12px;padding:18px;margin:18px 0}.muted{font-size:13px;color:#71836f}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px}th,td{padding:8px;border-bottom:1px solid #dce4d5;text-align:right;white-space:nowrap}th{background:#eaf0e2}th:first-child,td:first-child{text-align:left}a{color:#167b63}summary{cursor:pointer}</style>
<h1>减少手工公式：学习价值UCT首次接入</h1><div class="card"><b>实验版 ${roles.new.wins} : ${roles.old.wins} 当前正式版。</b><p>均分${n(roles.new.meanScore)}对${n(roles.old.meanScore)}，平均分差${n(margin)}；5对换座种子均值的约95%区间为 ${result.seedPairedCI95.map(n).join(' ～ ')}。这批是完整系统试验，十局不足以确认稳定棋力，正式AI未自动替换。</p></div>
<p>本轮按用户方向停止了“相加改取较高者”的人工公式校准，保留其中已完成的一局计分与回放，未当作十局验收。随后构建独立分支，物理移除策略性的手工估值，复用已有冻结价值网络完成搜索接入。本轮没有新训练，没有增加职业、资源或首轮战术偏好。</p>
<h2>哪些依赖已移除，哪些仍保留</h2>`;
html+=table(['位置','本轮分支'],[['资源／钱印的边际价值、人物潜力、灯笼／庭园估值','移除'],['未完成奖励的启发式加分、原子链长度惩罚','移除'],['启发式束搜索候选、按启发式加权的随机前缀','移除'],['原手工策略续弈、第二轮末启发式叶子','移除'],['非终局叶子','冻结的4096→16→1网络预测真实终局分差'],['真实终局','C++真实七项计分，跳过网络'],['规则、合法动作、确定无损奖励剪枝','保留；与当前C++规则实现一致'],['探索常数20、时间预留、缓存、公共信息边界','保留通用搜索参数，没有职业／路线分数偏好']]);
html+='<p>输入使用公开局面事实及合法性查询，网络参数从历史真实终局分差学习。当前C++分差只是残差模型的基底，未来部分由网络预测；50是训练时的数值缩放，不是资源或职业奖励。学习到的估值仍可能有偏差，因此“没有手写资源加分”不等于已经学得正确。</p>';
html+='<h2>模型与试验边界</h2><p>复用2026-11-07离线验证的价值头，参数冻结，不以这批对战调整模型。此前强对手留出集的分差预测RMSE由21.28降至19.42，自弈留出集改善尚不稳定；离线预测信号不能冒充棋力收益。5个新环境种子570001–570005与模型数据不重合，各交换座位，双方每完整骰子行动共享5秒。</p><p>此分支使用原子动作UCT，当前正式版使用完整行动链束搜索；本轮同时改变搜索结构和叶子评估，不能把胜负单独归因于价值头。相同UCT的均匀续弈对照也已构建，但本轮未将它冒充为完成的强度对战。随机／唯一动作回退、缓存执行和真正搜索分开记录。</p>';
html+='<h2>七项得分均值</h2>'+table(['计分项','学习价值UCT','当前正式版','差值'],labels.map((l,i)=>[l,n(roles.new.components[i]),n(roles.old.components[i]),n(roles.new.components[i]-roles.old.components[i])]));
html+='<h2>资源整备与人物推进</h2><p>按完整骰子行动分类。资源比例只是诊断指标，验收仍看真实终局收益。</p>'+table(['版本','首轮仅资源','二轮仅资源','三轮仅资源','人物推进/90','均分'],resources.summaries.map((s:any)=>[s.version,...s.byRound.map((r:any)=>r.resource+'/'+r.macros),s.personnel,n(s.meanScore)]));
html+='<h2>全部十局：双方逐项计分与可重放存档</h2><div class="scroll"><table><tr><th>局/种子</th><th>版本/座位</th>'+labels.map(l=>'<th>'+l+'</th>').join('')+'<th>总分</th><th>完整回放</th></tr>';
for(const g of games)for(const p of [0,1])html+='<tr>'+[g.game+'/'+g.seed,(p===g.newSeat?'学习价值UCT':'当前正式版')+'/'+p,...g.scores[p],g.totals[p]].map(x=>'<td>'+esc(x)+'</td>').join('')+`<td><a href="replays/game-${g.game}.json">JSON存档</a></td></tr>`;
html+='</table></div><h2>机制与预算验证</h2>';
html+=`<p>累计${result.neural.learnedLeaves.toLocaleString()}次提交的学习叶子估值，${result.neural.actualTerminalReturns.toLocaleString()}次真实终局／精确子树返回，最大树深${result.neural.maxDepth}。${result.neural.fullyCoveredStarts}/${result.neural.startingActions}次整动起始搜索覆盖全部根动作，共访问${result.neural.visitedRootActions}/${result.neural.legalRootActions}条根动作。没有把网络预测标记为已解子树。</p><p>最长完整骰子行动${(result.maximumMacroCoreMs/1000).toFixed(3)}秒，超过预算加50ms容差${result.budgetWarnings.length}次，失败尝试${attempts.length}次。每步规则推进由双方C++核心核对，每局存档完整重放至相同最终状态。</p>`;
html+='<p>六项针对性检查通过：手工依赖物理移除；与独立离线核心逐特征／逐预测一致；隐藏牌序和未来RNG隔离；合法首动作覆盖及连锁共享预算；只有真实终局支持精确解；既有完整存档规则和计分一致。另有一次1秒完整链预检，结果只用于检查机制，不作棋力判断。</p>';
html+='<h2>后续优化应围绕学习闭环</h2><p>当前只接入冻结价值头，尚无学习到的策略先验，也没有新自弈训练。若棋力不足，应检查模型对搜索产生的新局面是否可靠，并以真实终局回报与有效搜索访问分布更新价值／策略。避免重新加入资源或职业补丁来解释一批输局。</p><p>新的早期训练采样按每完整骰子行动2.0秒、连锁共享剩余时间；对手约25%默认基线、75%当前模型自弈。正式棋力评测仍用双方5秒、独立新种子换座十局，全部保存逐项得分与回放。本轮未启动长训。</p>';
html+='<p><a href="analysis.json">完整统计与计分</a> · <a href="resource-actions/index.html">全部逐行动明细</a> · <a href="build.json">移除依赖及模型来源</a> · <a href="protocol.json">冻结试验协议</a> · <a href="preflight.json">短预算预检</a> · <a href="../uct-value-offline-20261107/index.html">已有价值头离线验证</a> · <a href="../stock-value-20261115/native/stopped.html">已停止的人工公式试验记录</a></p></html>';
writeFileSync(join(root,'analysis.html'),html);
console.log(JSON.stringify({...result,games:undefined,protocol:undefined},null,2));
