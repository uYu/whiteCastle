import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';

const root=resolve(process.argv[2]??'outputs/uct-value-offline-20261107');
const read=name=>JSON.parse(readFileSync(resolve(root,name),'utf8'));
const dataset=read('dataset-manifest.json'),metrics=read('metrics.json'),verification=read('verification.json');
const cpp=read('cpp-checks.json'),curve=read('training-curve.json'),protocol=read('experiment-protocol.json');
const trade=read('trade-audit.json');assert.equal(trade.status,'pass');
assert.equal(verification.status,'pass');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const sum=xs=>xs.reduce((a,b)=>a+b,0),mean=xs=>sum(xs)/xs.length;
const n=x=>Number(x).toLocaleString('zh-CN'),f=x=>Number(x).toFixed(2);
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const splits=['train','validation','selfplay-test','strong-test'];
const names={'train':'训练集','validation':'验证集','selfplay-test':'自我对弈测试集','strong-test':'强对手外部测试集'};
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const table=(heads,rows)=>`<div class="scroll"><table><thead><tr>${heads.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const speedArms=['uniform-control','policy-rollout'];
const previous=speedArms.map(arm=>{
 const sources=Array.from({length:10},(_,i)=>{
  const path=resolve('outputs/uct-policy-rollout-20261107',arm,'games',`game-${i+1}.json`),bytes=readFileSync(path),g=JSON.parse(bytes);
  assert.ok(g.durationMs>0);assert.deepEqual(g.budgetViolations,[]);
  return {path,sha256:sha(bytes),durationSeconds:g.durationMs/1000};
 });
 const seconds=sources.map(g=>g.durationSeconds),average=mean(seconds);
 return {arm,sources,meanSeconds:average,minSeconds:Math.min(...seconds),maxSeconds:Math.max(...seconds),roughFourWorkerGamesPerHour:4*3600/average};
});
const speed={scope:'Historical 5-second evaluation games against strongest legacy, not a measurement of 2-second training or value-guided search',
 workersInHistoricalRun:4,workersPerArm:2,arms:previous,estimate:'4*3600/mean game seconds, approximate steady throughput; excludes orchestration/training overhead',
 newValueSearchMeasured:false,twoSecondTrainingMeasured:false,fullDiceActionsPerGame:18};
writeFileSync(resolve(root,'sampling-efficiency.json'),JSON.stringify(speed,null,2)+'\n');

const csv=[['对局ID','分组','种子','历史代数','座位',...labels,'总分','重放'],...dataset.games.flatMap(g=>[0,1].map(p=>{
 assert.equal(sum(g.target[p]),g.scores[p]);assert.equal(g.target[p].length,7);
 return [g.id,names[g.split],g.seed,g.generation??'',p,...g.target[p],g.scores[p],g.replay];
}))];
const cell=x=>`"${String(x).replaceAll('"','""')}"`;
writeFileSync(resolve(root,'scores.csv'),'\ufeff'+csv.map(row=>row.map(cell).join(',')).join('\n')+'\n');
const gameTables=split=>dataset.games.filter(g=>g.split===split).map(g=>`<details class="game"><summary>${esc(g.id)} · 种子 ${g.seed}${g.generation===null?'':` · 代数 ${g.generation}`} · ${g.scores.join(' : ')} · ${g.states} 个局面</summary>${table(['座位',...labels,'合计'],[0,1].map(p=>[p,...g.target[p],g.scores[p]]))}<p><a href="${esc(g.replay)}" download>完整可重放存档</a> · <a href="${esc(g.data)}">公开特征与逐项真实回报</a></p></details>`).join('');
const m=metrics.reports,strong=m['strong-test'],heldout=m['selfplay-test'];
const trainingSeconds=curve.at(-1).elapsedSeconds;
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>轻量价值头：离线验证与采样效率</title>
<style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0a1020;color:#e4ecfb;font:15px/1.8 system-ui,-apple-system,"PingFang SC",sans-serif}main{max-width:1180px;margin:auto;padding:44px 24px 80px}h1{font-size:36px;line-height:1.3}h2{color:#b6c9ff;margin-top:40px}h3{font-size:18px}p{color:#b9c8df}a{color:#7be1d0}.tag{color:#9bafff;letter-spacing:2px}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.card,.group{background:#111e33;border:1px solid #2a3b58;border-radius:14px;padding:18px}.big{font-size:29px;font-weight:700;color:#fff}.note{font-size:13px;color:#9eb1ce}.callout{border-left:3px solid #75dfd3;background:#102737;padding:12px 20px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:10px;border-bottom:1px solid #293b56}th{font-size:12px;color:#a8bedf}td:first-child,th:first-child{text-align:left}.formula{font-family:monospace;color:#8cebdd;overflow-wrap:anywhere}.loop{display:flex;flex-wrap:wrap;gap:9px;margin:20px 0}.loop span{padding:10px 14px;border:1px solid #335271;background:#142c40;border-radius:10px}.loop b{align-self:center;color:#8cebdd}.group{margin:16px 0}.game{border-top:1px solid #293b56;padding:9px 0}summary{cursor:pointer;overflow-wrap:anywhere}.game p{margin:8px 0}.hash{font:12px/1.7 monospace;overflow-wrap:anywhere}@media(max-width:700px){.cards{grid-template-columns:1fr}h1{font-size:28px}}</style>
<main><div class="tag">WHITE CASTLE · UCT VALUE · 2026 / 11 / 07</div><h1>价值头有预测信号，棋力尚待实测</h1><p>从零训练轻量网络 · 复用跨强度历史对局 · 先冻结分组和验收条件 · C++ 独立重放与推理复核</p>
<div class="cards"><div class="card"><div class="big">${f(strong.current.rmse)} → ${f(strong.network.rmse)}</div><div class="note">外部强对手测试：终局分差 RMSE，越低越好</div></div><div class="card"><div class="big">${n(verification.games)} 局 / ${n(verification.positions)} 局面</div><div class="note">100 个训练阶段；包含独立留出的 30 局强对手对局</div></div><div class="card"><div class="big">${f(trainingSeconds)} 秒</div><div class="note">40 轮参数训练与验证，不含存档提取和后续独立校验</div></div></div>
<p class="callout">预先登记的离线预测条件通过。模型还没有接入 UCT，没有新对局胜率结果，也没有变更正式默认 AI。强对手首轮误差仍为 ${f(strong.network.rounds['1'].rmse)} 分；这是一项允许进入小规模搜索验证的结果。</p>
<h2>旧 AI 会是上限吗？</h2><p>当前模型学的是“历史策略从这个局面继续走，最后会得到多少分差”。它不是最优价值，也不以旧 AI 的选招或估值为标签。1000 局历史自我对弈覆盖第 1 到 12694 代，包含不同强度；30 局对旧最强 AI 的比赛只用于外部测试。固定数据会限制预测目标，但旧 AI 不是持续学习的硬上限。</p>
<div class="loop" aria-label="后续策略迭代流程"><span>当前策略 / 价值网络</span><b>→</b><span>MCTS 搜索</span><b>→</b><span>完整自我对弈</span><b>→</b><span>真实终局回报 + 根访问分布</span><b>→</b><span>更新网络，再搜索</span></div>
<p>这是后续路线，本轮只完成价值头的离线验证。策略标签应来自下一阶段真实搜索的访问分布；本轮复用的特征数据没有被冒充为新的 MCTS 策略标签。新强化学习对手按约 25% 默认基线、75% 当前模型自我对弈安排。</p>
<h2>采样会不会很慢？先看实测，再量完整流程</h2>${table(['此前 5 秒评测版本','平均每局秒数','最短 / 最长','粗估 4 进程局 / 小时'],previous.map((s,i)=>[i?'策略 rollout UCT 对旧最强':'均匀 UCT 对旧最强',f(s.meanSeconds),`${f(s.minSeconds)} / ${f(s.maxSeconds)}`,f(s.roughFourWorkerGamesPerHour)]))}
<p>上表来自此前 20 局的实际局时，当时总共 4 个进程、每组 2 个。吞吐量按 4 × 3600 / 平均局时粗估，未计批次调度、训练和落盘间隔；不是本轮价值头的测速，也不是 2 秒训练预算的测速。<a href="sampling-efficiency.json">查看局时来源与计算口径</a></p>
<p>每局有 18 次完整骰子行动，每次可包含兑换、放骰、支付和奖励等多个决策节点，18 不是全部决策节点数。原则上每次有分支的真实决策都可以记录公开局面及真实终局回报；有实际搜索统计时还可记录访问分布。输局同样保留。同一局的局面相关，不能把多个局面算成多局独立样本。唯一合法动作、已证明终局和复用小选择需单独计数，不夸大有效搜索样本。</p>
<p>价值头的目标是用廉价叶子评估替代昂贵的完整随机模拟。在固定行动预算内，它可能允许搜索更多节点；如果仍用满 2 秒，并不会因此自动缩短一局。真正需要检验的是单位时间产出的有效搜索样本及其决策质量。</p>
<h2>补充核对：大名纹兑换快速行动</h2><p>C++ 将兑换列为合法 TradeA 动作：1 枚大名纹换 1 钱，或 2 枚换 1 个食物、铁、珍珠（资源未达上限时）。兑换扣除大名纹并增加资源，不结束当前阶段、待处理效果或玩家回合。UCT 节点枚举完整合法动作，因此可比较直接放骰与先兑换后放骰，也可在行动链中先兑换再支付。兑换与后续连锁选择共享同一次完整行动的思考预算。</p>
${table(['核对项','结果'],[['历史完整存档中的兑换动作',n(trade.counts.tradeActions)],['发生过兑换的历史对局',`${trade.counts.gamesWithTrades} / ${trade.counts.games}`],['此前 20 局 UCT 搜索中的兑换根边：已访问 / 全部',`${trade.search.visitedRootTradeEdges} / ${trade.search.rootTradeEdges}`],['实际返回兑换后，继续共享同一预算',`${trade.search.allReturnedTradeCallsWithSameMacroContinuation} / ${trade.search.returnedTradeCalls}`],['本轮抽中的紧接兑换前状态',trade.counts.sampledBeforeTrade],['本轮抽中的紧接兑换后 Resolve 状态',trade.counts.sampledAfterTradeInResolve],['本轮抽中的紧接兑换后 Turn 状态',trade.counts.sampledAfterTradeInTurn]])}
<p class="callout">搜索没有漏掉兑换，但离线抽样覆盖不完整：本轮每个骰子行动只取首个 Turn 或一个 Resolve 状态，未覆盖“兑换后仍等待放骰”的 Turn 状态。存档保存了这些动作，模型输入也包含大名纹与各资源，但不能据此声称已充分学会评价兑换。</p>
<p>下一阶段按所有有分支的真实决策节点记录，覆盖兑换前后及支付奖励选择，再按整局或完整行动控制训练权重，避免小选择较多的对局被过度加权。缓存执行不伪造新的访问分布；没有有效搜索分布时不生成策略训练目标。本轮冻结数据、模型及离线指标保持原样。补充的 2 项 C++ 核心回归测试验证“兑换解锁支付”与“放骰前兑换不重置预算”。<a href="trade-audit.json">完整兑换审计</a> · <a href="trade-tests.txt">兑换测试输出</a></p>
<h2>下一小步的执行边界</h2><p>先单独接入叶子价值评估，保持合法动作、UCT 探索、公共信息边界和时间共享不变。做 10 局、每次完整骰子行动 2 秒的完整采样测速，连锁小选择共享剩余预算；记录完成局数、端到端总耗时、有效训练样本、全部合法首动作覆盖、访问分布、缓存或唯一动作比例、每局存储量，以及训练与检查点耗时。先用这些数据判断是否值得扩大。</p>
<p>再进行固定 5 秒的棋力对照：均匀 UCT 对照与价值 UCT 各 10 局，同开局换座，都对冻结旧最强。测速与棋力评测使用不同开局，目的分别报告。网络是否提高棋力尚未验证；本轮没有启动新的长训，也没有声称完成上述下一步。</p>
<h2>数据如何划分</h2>${table(['分组','完整对局','独立种子','非终局局面'],splits.map(s=>[names[s],dataset.counts[s].games,dataset.counts[s].seeds,n(dataset.counts[s].states)]))}
<p>历史对局按环境种子整体分组，训练、验证、测试不共享种子。每个骰子行动选择一个与比分无关的公开状态，在行动开始和有分支的小选择之间按哈希平衡采样，另取起始及轮末有分支局面。没有用终局状态拉低预测误差，没有只取赢家或最高分。历史生成策略随时间更新，数据存在时间相关性；分组留出不消除这一限制。</p>
<h2>模型与验收条件</h2><p>4096 维 C++ 公共特征 → 16 个 tanh 隐藏单元 → 共享标量头，共 65,568 个参数；重新随机初始化。当前计分差由 C++ 七项真实计分相减，网络只预测未来增量。交换双方视角时输出严格变号；终局直接用 C++ 真实分差，跳过网络。</p><p class="formula">V₀ = 当前 C++ 计分差 + 50 × [f(公开视角₀) − f(公开视角₁)]；V₁ = −V₀</p>
<p>以验证集最低误差选模型，最佳为第 ${metrics.selectedEpoch} 轮；第 40 轮验证 RMSE 为 ${f(curve.at(-1).validationRmse)}，继续训练没有改善。测试集只在模型选择并保存后读取。参照是当前真实计分差，以及仅用训练集拟合的分轮线性校准。下表每局内先平均，同一种子内再平均，最后各种子等权。</p>
${table(['分组','当前计分差 RMSE','线性校准 RMSE','价值头 RMSE','价值头 MAE','RMSE 改善 95% 区间'],splits.map(s=>[names[s],f(m[s].current.rmse),f(m[s].calibration.rmse),f(m[s].network.rmse),f(m[s].network.mae),m[s].rmseImprovement95Interval.map(f).join(' ～ ')]))}
<p>强对手测试 30 局仅来自 10 个独立种子，改善区间按整种子 bootstrap 得到，为 ${strong.rmseImprovement95Interval.map(f).join(' ～ ')} 分。自我对弈测试只改善 ${f(heldout.current.rmse-heldout.network.rmse)} 分，区间跨过零，不能声称稳定改善。这些区间只描述所选存档分布，不代表对任意强对手泛化。</p>
<h3>强对手测试分轮误差</h3>${table(['轮次','局面数','当前计分差 RMSE','线性校准 RMSE','价值头 RMSE'],[1,2,3].map(r=>[r,strong.network.rounds[r].positions,f(strong.current.rounds[r].rmse),f(strong.calibration.rounds[r].rmse),f(strong.network.rounds[r].rmse)]))}
<p>预登记条件：外部测试相对当前计分差的改善区间下界为正、优于线性校准、第一二轮各自不退步、自我对弈测试点估计改善。四项均通过；这不是比赛胜率验收。</p>
<h2>规则、预测和存档复核</h2><p>全部 1030 局经过两个 C++ 核心逐步重放，核对 ${n(dataset.cppTransitions)} 次状态转移及全部七项终局得分。额外独立抽查 66 局、${n(cpp.transitions)} 次转移、198 个非终局预测；C++ 与 NumPy 最大误差 ${cpp.maxAbsolutePredictionError.toExponential(3)} 分。66 次终局绕过网络检查、12 次隐藏牌序及随机状态扰动检查通过。</p>
<p>独立 float64 实现复算全部 ${n(verification.positions)} 个预测和分组指标，最大误差 ${verification.maxIndependentFloat64PredictionError.toExponential(3)} 分。训练与 C++ 针对性测试共 8 项通过；正式规则源文件与默认 Wasm 的哈希均保持不变。这里没有做树内推理性能测量，桥接计时包含 JS 编解码，不能作为纯 C++ 叶子评估成本。</p>
<h2>全部 ${n(dataset.games.length)} 局逐项得分与存档</h2><p>下列每局均提供双方七项得分和完整可重放存档。<a href="scores.csv">下载全部 2060 行计分 CSV</a>。这些是本轮复用的历史对局，不是价值头新打出的对局；点开分组和对局可查看。</p>
${['strong-test','selfplay-test','validation','train'].map(s=>`<details class="group"${s==='strong-test'?' open':''}><summary>${names[s]} · ${dataset.counts[s].games} 局</summary>${gameTables(s)}</details>`).join('')}
<h2>可复核文件</h2><p><a href="experiment-protocol.json">预登记协议</a> · <a href="data-plan.json">来源及分组</a> · <a href="dataset-manifest.json">逐局计分与哈希</a> · <a href="model.json">冻结模型</a> · <a href="metrics.json">全部指标</a> · <a href="training-curve.json">40 轮验证记录</a> · <a href="cpp-checks.json">C++ 一致性</a> · <a href="verification.json">独立校验</a> · <a href="tests.txt">测试输出</a></p><p class="hash">模型 SHA256：${metrics.modelSha256}<br>离线推理 Wasm：${cpp.wasmSha256}<br>默认生产 Wasm（未变）：${protocol.productionWasmSha256}</p></main></html>`;
writeFileSync(resolve(root,'index.html'),html);
console.log(JSON.stringify({report:resolve(root,'index.html'),bytes:statSync(resolve(root,'index.html')).size,scoreRows:csv.length-1,games:dataset.games.length,offlineGatePassed:metrics.gatePassed,searchIntegrated:false}));
