import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]),sha=b=>createHash('sha256').update(b).digest('hex');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;
const results=[];
for(const arm of ['learned-prior','uniform-prior']){
 const dir=join(root,arm),parts=[0,1].map(w=>read(join(dir,`results-worker-${w}.json`)));
 assert.ok(parts.every(p=>p.status==='complete'));
 const games=parts.flatMap(p=>p.results).sort((a,b)=>a.seed-b.seed||a.candidateSeat-b.candidateSeat);
 assert.equal(games.length,10);assert.equal(new Set(games.map(g=>`${g.seed}:${g.candidateSeat}`)).size,10);
 let inferenceCalls=0,rollouts=0,searchCalls=0,fullRoots=0,initialCalls=0,initialFull=0,zeroBudget=0,visitsTop=[],rootCoverage=[],cppTransitions=0;
 for(const g of games){
  assert.equal(sha(readFileSync(join(dir,g.replay))),g.replaySha256);
  assert.deepEqual(g.breakdown.map(row=>Object.values(row).reduce((a,b)=>a+b,0)),g.scores);
  const data=JSON.parse(gunzipSync(readFileSync(join(dir,g.replay.replace('.replay.json','.data.json.gz')))).toString());
  for(const d of data.decisions.filter(d=>d.controller===arm)){
   inferenceCalls+=d.inferenceCalls;rollouts+=d.rollouts;
   if(!d.candidates)continue;
   searchCalls++;fullRoots+=Number(d.comparedRoots===d.legalRoots);zeroBudget+=Number(d.remainingBeforeMs<1);
   rootCoverage.push(d.comparedRoots/d.legalRoots);
   if(d.phase==='turn'&&d.remainingBeforeMs>4500){initialCalls++;initialFull+=Number(d.comparedRoots===d.legalRoots);}
   assert.equal(d.trials.length,d.candidates);
   assert.ok(Math.abs(d.trials.reduce((s,t)=>s+t.prior,0)-1)<1e-9);
   assert.equal(d.trials.reduce((s,t)=>s+t.visits,0),d.rollouts);
   assert.equal(new Set(d.trials.map(t=>JSON.stringify(t.root))).size,d.legalRoots);
   if(arm==='uniform-prior')assert.ok(d.trials.every(t=>Math.abs(t.prior-1/d.candidates)<1e-10));
   if(d.rollouts)visitsTop.push(Math.max(...d.trials.map(t=>t.visits))/d.rollouts);
  }
  cppTransitions+=g.cppReplayTransitions;
 }
 const pairs=Array.from({length:5},(_,i)=>mean(games.filter(g=>g.seed===6400000+i).map(g=>g.margin)));
 const summary={arm,status:'complete',protocol:parts[0].protocol,games:10,uniqueOpenings:5,
  wins:games.filter(g=>g.margin>0).length,draws:games.filter(g=>g.margin===0).length,losses:games.filter(g=>g.margin<0).length,
  candidateMean:mean(games.map(g=>g.candidateScore)),baselineMean:mean(games.map(g=>g.baselineScore)),meanMargin:mean(pairs),pairedMeanMargins:pairs,
  candidateDiceCoreMeanMs:mean(games.map(g=>g.candidateDiceCoreMeanMs)),baselineDiceCoreMeanMs:mean(games.map(g=>g.baselineDiceCoreMeanMs)),
  maximumDiceCoreMs:Math.max(...games.map(g=>g.maximumDiceCoreMs)),maximumDiceWallMs:Math.max(...games.map(g=>g.maximumDiceWallMs)),
  budgetViolations:games.flatMap(g=>g.budgetViolations),inferenceCalls,completedTerminalRollouts:rollouts,searchCalls,fullRootComparisons:fullRoots,
  freshDiceSearchCalls:initialCalls,freshDiceFullRootComparisons:initialFull,zeroBudgetCalls:zeroBudget,meanRootComparisonFraction:mean(rootCoverage),
  meanTopCandidateVisitFraction:mean(visitsTop),cppReplayTransitions:cppTransitions,allGameScoreSumsChecked:true,allDeclaredRootsPresent:true,results:games};
 writeFileSync(join(dir,'results.json'),JSON.stringify(summary,null,2)+'\n');results.push(summary);
}
const [learned,uniform]=results;
assert.equal(learned.protocol.guidedHash,uniform.protocol.guidedHash);
assert.equal(learned.protocol.modelSha256,uniform.protocol.modelSha256);
const pairedGain=learned.pairedMeanMargins.map((m,i)=>m-uniform.pairedMeanMargins[i]);
const overview={learned:{...learned,results:undefined},uniform:{...uniform,results:undefined},
 learnedMinusUniformMargin:mean(pairedGain),pairedMarginDifference:pairedGain,
 caveat:'Two ten-game arms, same five openings with swapped seats, not direct learned-vs-uniform games. Small samples and real-clock workload variations; no claim of stable superiority.'};
writeFileSync(join(root,'findings.json'),JSON.stringify(overview,null,2)+'\n');
const csv=[['组别','种子','候选席位','版本',...labels,'总分'].join(',')];
let tables='';
for(const r of results){
 const name=r.arm==='learned-prior'?'策略先验＋搜索':'均匀先验搜索';
 tables+=`<h2>${name}：全部十局</h2>`;
 for(const [i,g] of r.results.entries()){
  tables+=`<details open><summary>第 ${i+1} 局 · 种子 ${g.seed} · 候选席位 ${g.candidateSeat} · 分差 ${g.margin>0?'+':''}${g.margin}</summary><table><tr><th>版本</th>${labels.map(l=>`<th>${l}</th>`).join('')}<th>总分</th></tr>`;
  for(const seat of [g.candidateSeat,1-g.candidateSeat]){
   const version=seat===g.candidateSeat?name:'旧AI 1041';
   tables+=`<tr><td>${version}</td>${labels.map(k=>`<td>${g.breakdown[seat][k]}</td>`).join('')}<td>${g.scores[seat]}</td></tr>`;
   csv.push([name,g.seed,g.candidateSeat,version,...labels.map(k=>g.breakdown[seat][k]),g.scores[seat]].join(','));
  }
  tables+=`</table><p><a href="${r.arm}/${g.replay}">完整重放</a> · <a href="${r.arm}/${g.replay.replace('.replay.json','.data.json.gz')}">所有先验、访问次数和搜索诊断</a></p></details>`;
 }
}
writeFileSync(join(root,'all-game-scores.csv'),'\uFEFF'+csv.join('\n')+'\n');
const summary=`<table><tr><th>版本</th><th>胜 / 平 / 负</th><th>候选均分</th><th>1041均分</th><th>平均分差</th><th>行动平均秒数</th><th>终局模拟次数</th></tr>${results.map(r=>`<tr><td>${r.arm==='learned-prior'?'策略先验＋搜索':'均匀先验搜索'}</td><td>${r.wins} / ${r.draws} / ${r.losses}</td><td>${r.candidateMean.toFixed(1)}</td><td>${r.baselineMean.toFixed(1)}</td><td>${r.meanMargin.toFixed(1)}</td><td>${(r.candidateDiceCoreMeanMs/1000).toFixed(3)}</td><td>${r.completedTerminalRollouts.toLocaleString()}</td></tr>`).join('')}</table>`;
const component=`<table><tr><th>七项平均分差</th><th>策略先验＋搜索</th><th>均匀先验搜索</th></tr>${labels.map(k=>`<tr><td>${k}</td>${results.map(r=>`<td>${mean(r.results.map(g=>g.breakdown[g.candidateSeat][k]-g.breakdown[1-g.candidateSeat][k])).toFixed(1)}</td>`).join('')}</tr>`).join('')}</table>`;
const diag=`<table><tr><th>搜索核验</th><th>策略先验</th><th>均匀先验</th></tr>${[
 ['C++重放步数',...results.map(r=>r.cppReplayTransitions)],['完整行动预算异常',...results.map(r=>r.budgetViolations.length)],
 ['全体搜索调用首动作比较比例均值',...results.map(r=>(r.meanRootComparisonFraction*100).toFixed(1)+'%')],
 ['新鲜落骰搜索全覆盖 / 调用数',...results.map(r=>`${r.freshDiceFullRootComparisons} / ${r.freshDiceSearchCalls}`)],
 ['候选最大访问份额均值',...results.map(r=>(r.meanTopCandidateVisitFraction*100).toFixed(1)+'%')],
 ['最大C++完整行动耗时(ms)',...results.map(r=>r.maximumDiceCoreMs.toFixed(2))]
 ].map(row=>`<tr>${row.map((v,i)=>`<${i?'td':'th'}>${v}</${i?'td':'th'}>`).join('')}</tr>`).join('')}</table>`;
let conclusion='策略先验＋搜索尚未跨过旧强基准。';
if(learned.wins>5&&learned.meanMargin>0)conclusion='策略先验＋搜索在这组小样本中领先旧强基准，仍需独立扩样。';
if(mean(pairedGain)<0)conclusion+=' 本批均匀先验对照表现更好，尚未显示这份学得先验带来收益。';
const text=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>白城 AI · 策略＋搜索对照</title><style>body{max-width:1200px;margin:36px auto;padding:20px;font:16px/1.75 system-ui;background:#f5f4ed;color:#233b37}h1{line-height:1.3}table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:8px;text-align:right;border-bottom:1px solid #dde5df}td:first-child,th:first-child{text-align:left}section,details{background:white;padding:20px;border-radius:12px;margin:18px 0}summary{font-weight:650;cursor:pointer}.lead{font-size:23px;font-weight:650}.note{padding:16px;border-left:4px solid #bc812e;background:#fff2d5}a{color:#176c8e}code{overflow-wrap:anywhere}</style>
<h1>白城 AI：策略先验＋终局搜索</h1><p class="lead">${conclusion}</p><section>${summary}</section>
<p>前一轮 0 胜 10 负测的是裸策略。这次新增独立的 C++ 搜索入口，模型权重仍是夜训最终第 12694 代，不改规则、合法动作或七项计分，也没有改生产默认 AI。</p>
<h2>这次怎样把策略接入搜索</h2><section><p>公开状态 → 合法行动链候选 → 固定策略 logits / softmax 先验 → 首动作覆盖 → PUCT 分配终局模拟 → 原生产通用 rollout 到实际 Over → 按真实终局分差均值选择 → 缓存已选行动链。</p><p>策略只引导先验和预算，不把 logit 当终局价值；没有价值头、职业战术或末手特判。每个合法首动作先尝试完成一次终局比较，随后使用 Q＋1.5P√(N＋1)/(n＋1) 分配模拟；Q 使用 tanh(分差/20)，最终选择比较原始终局分差均值。不同候选的第 n 次模拟使用相同隐藏情景盐；未完成的模拟丢弃，不记零分。</p><p>这是行动链候选上的根部 PUCT 蒙特卡洛搜索，没有实现整局深层 MCTS 树或 AlphaZero 的价值学习。候选束宽 64、候选目标数 128、先验温度 T=1；合法首动作不因候选数被删除，剩余预算控制终局模拟次数。确定真实终局、唯一动作和计划缓存允许提前返回。</p></section>
<h2>固定协议与先验消融</h2><p>两组各十局，使用同样 5 个新开局 6400000–6400004，逐个交换模型席位；双方完整骰子行动上限 5 秒，连锁选择和揭示后重规划共享剩余时间。四个进程各负责一组的一种席位，没有按结果挑种子。对手固定为旧强基准 1041。</p><p>两组使用同一个 Wasm、同一候选生成器、同一冻结参数、同一终局 rollout、同一 PUCT 常数。控制组同样计算 logits，然后仅把先验改为均匀概率，用来隔离先验效果，包含相同的推理开销。两组分差差值平均为 ${mean(pairedGain).toFixed(1)}，五个开局分别为 ${pairedGain.map(x=>x.toFixed(1)).join(' / ')}。</p>
<p class="note">两组各只有 5 个独立开局，实时时间控制下模拟工作量也会变化；它们分别对 1041，并不是两组直接互相对战。不能由这批结果宣称稳定胜率或把 prior 的相关表现当成已证实的普遍因果。前一轮裸策略使用其他种子，不与这两组混合统计。</p>
<h2>七项得分对照</h2>${component}<h2>实际搜索与规则核验</h2>${diag}<p>模拟次数是终局 rollout 次数，包含重复路径，并不等于唯一状态或新走法数量。全部候选首动作的存在性已核对；“得到比较”要求至少一条对应路径成功模拟到真实终局。预算用尽后的重规划调用可能没有新模拟，覆盖率中如实保留。</p>
<p>新增检查覆盖冻结 logits 一致、均匀先验消融、隐藏牌序与真实未来 RNG 隔离、真实终局模拟、意外连锁预算继承，以及已知终局候选与 C++ 总分一致。所有二十局由双方 C++ 核心检查状态转移并重放核对计分；逐局得分明细和存档全部保留，不生成截图。</p>
<h2>已暴露的限制与下一步</h2><p>策略先验组有 ${learned.zeroBudgetCalls} 次、均匀组 ${uniform.zeroBudgetCalls} 次候选搜索调用已无剩余预算；首次搜索基本消耗整个行动额度。缓存可继续执行，但新的揭示分支主要依赖有界回退。这版没有沿用旧搜索为揭示后重规划保留时间的安排。下一轮应先固定共享预算的预留机制，保持同样的先验消融和强基准对照，再评价先验质量。该限制在两组都存在，不能只把表现归因于网络训练。</p><p>这次只补上了推理时的策略＋搜索；此前 20 小时训练仍为直接策略自弈和 REINFORCE，没有用搜索访问分布作训练标签，不能将两者称为已经闭环的搜索自弈训练。当前结果不足以把本试验替换为默认 AI，也不据此启动另一轮长训。</p>
<p><a href="findings.json">完整分析 JSON</a> · <a href="all-game-scores.csv">二十局双方七项得分 CSV</a> · <a href="core/manifest.json">冻结构建与模型哈希</a> · <a href="../../scripts/policy-search.hpp">C++搜索实现</a> · <a href="../policy-vs-search-20261106/strongest-legacy/index.html">前一轮裸策略对照</a></p>${tables}</html>`;
writeFileSync(join(root,'index.html'),text);
console.log(JSON.stringify({...overview,learned:undefined,uniform:undefined,groups:results.map(r=>({...r,results:undefined,protocol:undefined}))},null,2));
