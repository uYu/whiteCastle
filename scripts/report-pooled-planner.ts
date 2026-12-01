import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
const root=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/performance/pooled');
const json=(name:string)=>JSON.parse(readFileSync(join(root,name+'.json'),'utf8'));
const fixed=json('fixed-work-5000'),quick=json('fixed-work-500'),real=json('real-time'),checks=json('correctness'),boundaries=json('boundaries'),build=json('build');
assert.ok(checks.passed&&boundaries.passed&&fixed.fullDecisionTraceAndActionChainChecksPassed);
assert.equal(real.probes,8);assert.equal(real.memoryWorkChecks.length,2);
const f=(n:number,d=2)=>n.toFixed(d),mi=(n:number)=>n/1048576;
const profilePath=join(root,'profile/cpu-10000ms.json');
const profile=existsSync(profilePath)?JSON.parse(readFileSync(profilePath,'utf8')):null;
const categories:[string,RegExp][]=[['局面、效果与计分计算',/^(effectValue|evaluate|positionValue|value\(|score\(|total\()/],['状态与容器复制、生命周期',/^State::|__assign_with_size/],['局面哈希与去重',/positionHash|SearchKeySet|effectHash|cardHash|publicHash/],['内存分配与释放',/operator_new_impl|attempt_allocate|emmalloc|malloc|calloc|realloc/]];
const postProfile=profile?{probes:profile.probes.length,budgetMs:profile.budgetMs,
 executableCodeSectionIdentical:json('profile/build').builds.every((b:any)=>b.executableCodeSectionIdentical),
 categories:categories.map(([name,re])=>({name,percent:profile.self.filter((r:any)=>re.test(r.name)).reduce((s:number,r:any)=>s+r.percent,0)})),
 note:'Four selected 10-second saved-position probes on pooled builds. Exclusive leaf samples; inlining limits precise attribution. Different position mix from the original sixteen-position audit, so percentage differences are not a controlled before/after speed estimate.'}:null;
const output={generatedAt:new Date().toISOString(),scope:'Isolated action-chain planner slot/State-capacity reuse. Preserves rule transitions, valuation, action retention/order, search horizons, hidden-state sampling and budgets. No production switch, training or new head-to-head matches.',
 productionChanged:false,newGamesPlayed:0,fullDecisionAndActionChainEquality:true,
 fixedWork:{probes:fixed.probes,repetitions:3,speedup:fixed.speedup,beforeMs:fixed.beforeMs,afterMs:fixed.afterMs,quickSpeedup:quick.speedup},
 realTime:{probes:real.probes,budgetMs:10000,nodeThroughputRatio:real.nodeThroughputRatio,iterationThroughputRatio:real.iterationThroughputRatio,summary:real.summary,
  minNodeRatio:Math.min(...real.records.map((r:any)=>r.nodeRatio)),maxNodeRatio:Math.max(...real.records.map((r:any)=>r.nodeRatio)),maxPoolSlots:Math.max(...real.records.map((r:any)=>r.after.pool.slots)),
  maxFullChainCoreMs:Math.max(...real.records.flatMap((r:any)=>[r.before.chainElapsedMs,r.after.chainElapsedMs]))},
 regression:{sampleIds:checks.sampleIds,legalChecks:checks.legalChecks,transitionChecks:checks.transitionChecks,scoreChecks:checks.scoreChecks,planChecks:checks.planChecks,
  targetedBoundaries:boundaries.records.length,hiddenChecks:checks.hidden,roundBoundaryChecks:checks.boundaries},
 memoryWorkChecks:real.memoryWorkChecks,games:checks.records,builds:build.builds,postProfile,
 conclusion:'Material throughput gain with matching decisions at equal work. At equal time the search can visit different nodes and choose different actions; playing-strength gain remains unmeasured. Recommend a subsequent equal-10-second match with unchanged policies and swapped seats.'};
writeFileSync(join(root,'summary.json'),JSON.stringify(output,null,2));
let html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>节点复用 · MCTS 提速验证</title><style>
*{box-sizing:border-box}body{font:14px/1.7 "PingFang SC",system-ui,sans-serif;color:#253e3c;background:#f4f5ef;max-width:1200px;margin:24px auto;padding:0 22px}a{color:#147b67}h1{font-size:26px;margin:9px 0}h2{font-size:18px;margin:26px 0 10px}p{margin:9px 0}.muted{font-size:12px;color:#758276}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:19px 0}.card{background:#fffefa;border:1px solid #dce4d6;border-radius:12px;padding:16px}.metric{font-size:30px;font-weight:650;color:#19765f;line-height:1.5}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;font-size:12px}td,th{text-align:right;padding:8px;border-bottom:1px solid #dce4d6;white-space:nowrap}th{background:#eaf0e2}td:first-child,th:first-child{text-align:left}summary,button{cursor:pointer;color:#147b67}button{background:#edf4e9;border:1px solid #d8e1d0;border-radius:5px;padding:3px 7px}details{margin:15px 0}@media(max-width:650px){.grid{grid-template-columns:1fr}.metric{font-size:26px}}</style>
<p class="muted"><a href="../eval-player/index.html">后续：估值复用优化结果</a> · <a href="../index.html">耗时审计</a> · <a href="../../analysis.html">原 50 局结果</a> · <a href="../../index.html">对战监控</a></p>
<h1>复用行动链临时节点：这次有明显提速</h1><p>保留节点及 State 内部容器容量，展开时仍从真实父局面完整覆盖。规则推进共用同一个 C++ 函数体；估值、保留候选、稳定顺序、搜索视野、未知牌与未来骰子的采样方式均保持原样。</p>
<div class="grid"><div class="card">相同搜索工作量<div class="metric">${f(fixed.speedup)}×</div><span class="muted">16 局面 · 预热后交替测速 3 次</span></div><div class="card">真实 10 秒状态转移量<div class="metric">+${f((real.nodeThroughputRatio-1)*100,1)}%</div><span class="muted">8 局面 · 双方选牌与全部三轮</span></div><div class="card">真实 10 秒模拟迭代量<div class="metric">+${f((real.iterationThroughputRatio-1)*100,1)}%</div><span class="muted">增加模拟量，棋力增益尚待对战验证</span></div></div>
<div class="card"><b>相同工作量的完整决策和完整行动链一致。</b><p>16 个局面分别比较全部决策统计、树与随机候选诊断、完整行动链和推进后局面。另固定采样 10 局完整存档，反复复用同一实例，逐步比较合法动作、C++ 状态转移、计分与行动链规划，各 ${checks.planChecks.toLocaleString()} 次全部通过。额外 ${boundaries.records.length} 例覆盖免费奖励、满仓资源、混合付费、影响力与溢出选择；未知牌顺序及实际未来 RNG 独立性、一／二轮末园丁结算边界也通过。</p></div>
<h2>真实 10 秒：每个局面都增加了模拟量</h2><p>8 个局面在测速前固定选择，两份版本交替先后运行，各保留同样 10 秒整动预算。下表“转移量”是完整 C++ 状态推进次数，“迭代量”是 MCTS 模拟次数。首算通常使用约 9.4 秒，余量供连锁续算；完整行动链最长 ${f(output.realTime.maxFullChainCoreMs/1000,3)} 秒。</p>
<div class="scroll"><table><tr><th>局 / 步</th><th>选牌版本 / 阶段</th><th>原版转移量</th><th>复用版转移量</th><th>倍数</th><th>原版迭代</th><th>复用版迭代</th><th>节点池槽位</th></tr>`;
for(const r of real.records)html+=`<tr><td>${r.game} / ${r.step}</td><td>${r.controller==='new'?'一轮':'二轮'} / ${r.phase==='draft'?'选牌':'第 '+r.round+' 轮'}</td><td>${(r.before.nodes/1e6).toFixed(2)} 百万</td><td>${(r.after.nodes/1e6).toFixed(2)} 百万</td><td>${f(r.nodeRatio)}×</td><td>${r.before.iterations}</td><td>${r.after.iterations}</td><td>${r.after.pool.slots}</td></tr>`;
html+=`</table></div><p>合计转移量从 ${(real.summary.before.nodes/1e6).toFixed(2)} 百万增加到 ${(real.summary.after.nodes/1e6).toFixed(2)} 百万；迭代从 ${real.summary.before.iterations.toLocaleString()} 增加到 ${real.summary.after.iterations.toLocaleString()}。各局面转移量为原版的 ${f(output.realTime.minNodeRatio)}～${f(output.realTime.maxNodeRatio)} 倍。相同时间下走到的搜索节点、选择的动作可能改变，不能要求和原版逐步一致；相同工作量的一致性另行验证。</p>
<h2>内存：槽位有限；更多搜索节点会占用更多空间</h2><p>真实 10 秒测试中，单个 Wasm 实例的最大线性内存从 ${f(mi(real.summary.before.maxHeapBytes),1)} MiB 增至 ${f(mi(real.summary.after.maxHeapBytes),1)} MiB。其中一轮选牌局面的树从 ${real.records[1].before.decision.treeNodes.toLocaleString()} 节点增加到 ${real.records[1].after.decision.treeNodes.toLocaleString()} 节点。复用池最多 ${output.realTime.maxPoolSlots} 个槽位，每次规划结束全部归还；跨 10 局复用实例没有发现槽位泄漏。</p><p>为区分“复用池占用”和“相同时间搜得更多”，又对两种选牌局面做了更大工作量的独立核对：两版具有完全一致的决策统计及树节点数。下表显示这时的内存对照。</p>
<div class="scroll"><table><tr><th>选牌版本</th><th>相同转移量</th><th>相同树节点</th><th>原版内存 MiB</th><th>复用版内存 MiB</th><th>全统计一致</th></tr>`;
for(const r of real.memoryWorkChecks)html+=`<tr><td>${r.controller==='new'?'一轮':'二轮'}</td><td>${(r.before.nodes/1e6).toFixed(2)} 百万</td><td>${r.before.treeNodes.toLocaleString()}</td><td>${f(mi(r.before.heapBytes),1)}</td><td>${f(mi(r.after.heapBytes),1)}</td><td>通过</td></tr>`;
html+=`</table></div><p class="muted">这些数字是 Wasm 已分配的线性内存容量，包含规则数据、输入输出缓冲、搜索树和临时空间，不等于仍在使用的对象字节数，也不等于整个浏览器的内存。Wasm 线性内存通常保留已经增长的容量。本次短测不能证明任意长时间都无泄漏。</p>`;
if(postProfile){
 html+=`<h2 id="hotspots">还有优化空间：先减少重复估值</h2><p>对复用版补测了 ${postProfile.probes} 个真实局面，每个保留 10 秒，覆盖一轮选牌、第二轮和第三轮行动。命名版与被测版 Wasm 的可执行指令段逐字节一致。当前 CPU 互斥叶采样如下：</p><div class="scroll"><table><tr><th>类别</th><th>采样占比</th><th>后续方向</th></tr>`;
 const plans=['优先：同一局面的估值上下文复用，避免反复计算相同效果；保持每项估值结果一致','其次：缩减高频 State 复制，把受规则严格约束的小列表改为内嵌存储','再次：减少重复遍历／哈希，先保证指纹和去重结果一致','目前优先级较低，仍可检查残余临时容器'];
 for(const [i,c]of postProfile.categories.entries())html+=`<tr><td>${c.name}</td><td>${f(c.percent,1)}%</td><td>${plans[i]}</td></tr>`;
 html+=`</table></div><p>建议下一项只做“估值上下文复用”：同一个局面先算一次资源价值、人物计数等公共量，再供多个效果评分使用；重复效果的缓存必须区分玩家、递归深度和所有相关状态，避免把过期估值带到新局面。先做有界的局部复用，不新增估值权重、资源偏好或路线规则。</p><p>状态复制方向可以检查桥上骰子、行动顺序和使用记录等小容器；实际容量必须由规则与输入验证证明，不能通过截断数据提速。完整 apply/undo 改造的正确性风险更高，暂放在后面。减少合法首动作、缩短视野或合并未知牌情景都会改变策略，不计入本轮工程优化。</p><p class="muted">这是 4 局面抽样，用于排优先级；与旧 16 局面采样的局面分布不同，不能直接用两组占比之差推导优化收益。O3 内联也影响函数归属。下一项能快多少，必须继续做相同工作量与真实时间对照。<a href="profile/cpu-10000ms.json">补充 CPU 采样</a>。</p>`;
}
html+=`<h2>下一步：验证提速能否转化为对战收益</h2><p>这项优化值得进入同预算对战：固定同一种选牌策略与视野，复用版对当前版，双方每整动 10 秒、交换座位。先看胜负、逐项得分和资源行动率，再决定是否切换。当前正式 AI 保持原样；本轮没有训练模型，也没有新增棋力对战。</p>
<h2>固定采样 10 局 · 全部七项计分与回放</h2><p class="muted">下表是用于规则与存档回归的旧对局，一轮版对二轮版，不是复用版对原版的胜负实验。等距采样 5 对换座种子；全部 50 局计分与可重放存档仍保存在原目录。每局的两方七类得分均由复用版重新核对。</p>
<div class="scroll"><table><tr><th>局 / 种子</th><th>原策略 / 座位</th>${['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','总分','回放'].map(x=>'<th>'+x+'</th>').join('')}</tr>`;
for(const g of checks.records)for(const who of ['new','old']){const p=who==='new'?g.newSeat:1-g.newSeat;html+=`<tr><td>${g.game} / ${g.seed}</td><td>${who==='new'?'一轮':'二轮'} / ${p}</td>${g.scores[p].map((n:number)=>'<td>'+n+'</td>').join('')}<td><b>${g.totals[p]}</b></td><td><button onclick="download(${g.game})">下载</button></td></tr>`;}
html+=`</table></div><details><summary>展开 16 局面同工作量耗时</summary><p>注入相同递增时钟，维持完全相同的搜索工作。每版预热一次，交替实测 3 次取中位数。中位数之和：原版 ${f(fixed.beforeMs)} ms，复用版 ${f(fixed.afterMs)} ms。此数字与真实每动 10 秒等待时间不同。</p><div class="scroll"><table><tr><th>局 / 步</th><th>阶段</th><th>原版 ms</th><th>复用版 ms</th><th>倍数</th><th>完整行动链长度</th></tr>`;
for(const r of fixed.records)html+=`<tr><td>${r.game} / ${r.step}</td><td>${r.phase==='draft'?'选牌':'第 '+r.round+' 轮'}</td><td>${f(r.beforeMs)}</td><td>${f(r.afterMs)}</td><td>${f(r.speedup)}×</td><td>${r.fullChainActions}</td></tr>`;
html+=`</table></div></details><p class="muted">原始记录：<a href="summary.json">汇总</a> · <a href="fixed-work-5000.json">同工作量测速</a> · <a href="real-time.json">真实 10 秒与深树内存</a> · <a href="correctness.json">10 局逐步回归</a> · <a href="boundaries.json">边界检查</a> · <a href="build.json">源码与二进制哈希</a>。文件集中在本 pooled 目录；没有生成截图。</p>
<script>let archive;async function download(id){try{archive??=await fetch('../../match/status.json').then(r=>r.json());const g=archive.games.find(g=>g.game===id);const url=URL.createObjectURL(new Blob([JSON.stringify(g.replay,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='draft-game-'+id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){alert('读取存档失败：'+e);}}</script></html>`;
writeFileSync(join(root,'index.html'),html);console.log(JSON.stringify({...output,games:undefined,builds:undefined},null,2));
