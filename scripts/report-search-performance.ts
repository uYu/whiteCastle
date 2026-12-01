import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';

const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s'),root=join(parent,'performance');
const cpu=JSON.parse(readFileSync(join(root,'cpu-10000ms.json'),'utf8'));
const index=JSON.parse(readFileSync(join(root,'index-sort-benchmark.json'),'utf8')),reserve=JSON.parse(readFileSync(join(root,'reserve-benchmark.json'),'utf8'));
const allocator=JSON.parse(readFileSync(join(root,'dlmalloc-benchmark.json'),'utf8'));
const db=new DatabaseSync(join(parent,'match/run.sqlite3'),{readOnly:true});
const all=db.prepare('SELECT payload FROM games ORDER BY game').all().map(row=>JSON.parse(inflateSync(row.payload as Uint8Array).toString()));db.close();
const selected=all.filter(g=>[25,26].includes(g.game));assert.equal(selected.length,2);
const sum=(a:any[],f:string)=>a.reduce((s,x)=>s+(x[f]||0),0);
function archiveSummary(games:any[]){const ds=games.flatMap(g=>g.decisions),durationMs=sum(games,'durationMs'),coreMs=sum(ds,'elapsedMs');
 const classify=(d:any)=>d.inDiceAction?(d.spentBeforeMs>0?'dice-linked':'dice-first'):d.round===1&&d.turn===0?'draft-chain':'round-reward';
 const buckets=Object.fromEntries(['dice-first','dice-linked','draft-chain','round-reward'].map(key=>{const d=ds.filter(d=>classify(d)===key);return [key,{calls:d.length,coreMs:sum(d,'elapsedMs'),wallMs:sum(d,'wallMs'),percentOfGame:sum(d,'elapsedMs')/durationMs*100,cacheHits:d.filter(d=>d.cacheHit).length,rollouts:sum(d,'rollouts'),transitions:sum(d,'nodes')}];}));
 return {games:games.length,durationMs,coreMs,searchWallMs:sum(ds,'wallMs'),corePercent:coreMs/durationMs*100,bridgeOverheadMs:sum(ds,'wallMs')-coreMs,
  restMs:durationMs-sum(ds,'wallMs'),stochasticProposalMs:ds.reduce((s,d)=>s+(d.trace?.stochastic.elapsedMs||0),0),buckets};}
const classifiers:[string,(s:string)=>boolean][]=[['内存分配与释放',s=>/operator_new_impl|attempt_allocate|emmalloc|malloc|calloc|realloc/.test(s)],['状态复制、移动、析构',s=>/^State::/.test(s)],
 ['局面与效果估值',s=>/^(effectValue|evaluate|positionValue|value\(|score\(|total\()/.test(s)],['局面哈希与去重',s=>/positionHash|SearchKeySet/.test(s)],['排序自身',s=>/stable_sort/.test(s)]];
const categories=classifiers.map(([name,predicate])=>({name,percent:cpu.self.filter((r:any)=>predicate(r.name)).reduce((s:number,r:any)=>s+r.percent,0)}));
const output={generatedAt:new Date().toISOString(),selection:'Fixed middle seed pair: game 25/26, seed 38612, swapped seats. Chosen before inspecting results; full 50-game archive timing is a cross-check.',
 selected:archiveSummary(selected),all50:archiveSummary(all),cpu:{samplingIntervalMicroseconds:1000,probes:16,realBudgetMs:10000,profiledPositionsOnly:true,
  instructionBytesUnchanged:JSON.parse(readFileSync(join(root,'build.json'),'utf8')).builds.every((b:any)=>b.executableCodeSectionIdentical),
  categories,planTurnInclusivePercent:cpu.inclusive.find((r:any)=>r.name.startsWith('planTurn')).percent,sortInclusivePercent:cpu.inclusive.find((r:any)=>r.name.includes('__stable_sort<')).percent,
  note:'Categories sum exclusive leaf samples. Inclusive call-stack percentages overlap these categories and must not be added. Inlined code and profiler scheduling limit attribution precision.'},
 prototypes:[index,reserve,allocator].map(b=>({variant:b.variant??'index',speedup:b.speedup,beforeMs:b.beforeMs,afterMs:b.afterMs,probes:b.probes,
  fullDecisionTraceAndActionChainChecksPassed:b.fullDecisionTraceAndActionChainChecksPassed,productionChanged:b.productionChanged,records:b.records})),
 games:selected.map(g=>({game:g.game,seed:g.seed,newSeat:g.newSeat,scores:g.scores,totals:g.totals,durationMs:g.durationMs,decisions:g.decisions.length,macros:g.macros,replaySource:'../match/run.sqlite3',replayGame:g.game})),
 productionChanged:false,newGamesPlayed:0,trainingStarted:false};
writeFileSync(join(root,'summary.json'),JSON.stringify(output,null,2));
const f=(n:number,d=2)=>n.toFixed(d),labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const names:any={'dice-first':'每次完整骰子行动的首算','dice-linked':'骰子行动内的连锁选择','draft-chain':'选牌与初始资源链','round-reward':'独立轮末奖励选择'};
let html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MCTS 耗时与工程优化</title><style>body{font:14px/1.75 "PingFang SC",system-ui,sans-serif;color:#233e3b;background:#f5f5f0;max-width:1250px;margin:28px auto;padding:0 22px}h1{font-size:26px}h2{font-size:19px;margin-top:30px}h3{font-size:15px}.card{background:#fffefa;border:1px solid #dfe7d9;border-radius:12px;padding:16px;margin:17px 0}.muted{font-size:12px;color:#7c8874}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px}th,td{border-bottom:1px solid #dfe7da;padding:9px;text-align:right;white-space:nowrap}th{background:#edf3e7}th:first-child,td:first-child{text-align:left}a,button,summary{color:#147d6b}button{cursor:pointer;border:1px solid #d9e3d3;background:#f0f6eb;border-radius:5px;padding:3px 8px}summary{cursor:pointer;margin:16px 0}</style>
<p class="muted"><a href="../index.html">实时监控</a> · <a href="../analysis.html">50 局结果</a> · <a href="pooled/index.html">节点复用提速验证</a></p><h1>耗时主要在模拟里的状态内存操作</h1>
<p>完整审计第 25、26 局（同一种子 38612 换座），并用全部 50 局存档交叉检查。函数级采样另取这两局中 16 个真实局面，覆盖两方选牌与三轮骰子行动，每个局面保留真实 10 秒预算。没有新增对战或训练。</p>
<div class="card"><b>两局完整耗时 ${f(output.selected.durationMs/1000)} 秒，${f(output.selected.corePercent)}% 在 C++ 搜索。</b><p>CPU 采样约 ${f(output.cpu.planTurnInclusivePercent,1)}% 落在 planTurn 行动链展开调用栈。互斥叶采样中，内存分配/释放占 ${f(categories[0].percent,1)}%，状态复制/移动/析构占 ${f(categories[1].percent,1)}%，估值占 ${f(categories[2].percent,1)}%。</p>
<p>当前每动通常先用 9.4 秒，留下约 0.6 秒供翻牌后和缓存外续算。10 秒预算会主动用于更多搜索，因此工程提速的直接收益是同样时间完成更多模拟；不会自动把等待时间从 10 秒降为 7 秒。</p></div>
<h2>完整对局实际时间分布</h2><div class="scroll"><table><tr><th>阶段</th><th>两局调用数</th><th>两局搜索秒数</th><th>占完整对局</th><th>全部 50 局占比</th></tr>`;
for(const key of Object.keys(names)){const a=output.selected.buckets[key],b=output.all50.buckets[key];html+=`<tr><td>${names[key]}</td><td>${a.calls}</td><td>${f(a.coreMs/1000)}</td><td>${f(a.percentOfGame)}%</td><td>${f(b.percentOfGame)}%</td></tr>`;}
html+=`</table></div><p>两局骰子连锁调用 ${output.selected.buckets['dice-linked'].calls} 次，其中 ${output.selected.buckets['dice-linked'].cacheHits} 次命中缓存。它们合计搜索 ${f(output.selected.buckets['dice-linked'].coreMs/1000)} 秒，没有每个小选择重新拿 10 秒。Wasm 决策桥接差额共 ${f(output.selected.bridgeOverheadMs)} 毫秒，其余规则推进、计分、存档、监控写盘等共 ${f(output.selected.restMs/1000)} 秒。随机补充候选生成合计 ${f(output.selected.stochasticProposalMs)} 毫秒，占两局完整时间 ${f(output.selected.stochasticProposalMs/output.selected.durationMs*100,3)}%。</p>
<h2>CPU 热点：互斥叶采样</h2><div class="scroll"><table><tr><th>类别</th><th>采样占比</th></tr>`;
for(const c of categories)html+=`<tr><td>${c.name}</td><td>${f(c.percent,1)}%</td></tr>`;
html+=`</table></div><p class="muted">这些分类是采样落在函数自身的时间，可以相加；planTurn 和稳定排序的“包含子调用时间”与它们重叠，不能另行相加。稳定排序调用栈约占 ${f(output.cpu.sortInclusivePercent,1)}%。O3 内联和采样调度会限制细分精度。命名版 Wasm 与原版可执行指令段逐字节相同。</p>
<h2>三个隔离原型的同工作量验证</h2><p>16 个相同局面，每版本先预热，再交替运行 3 次取中位数。注入相同的递增搜索时钟，验证完整决策统计、树与随机候选诊断、完整行动链、最终局面逐项一致。下表是这 16 个固定工作量首决策中位数之和，不是完整 10 秒对局的耗时。</p><div class="scroll"><table><tr><th>仅改一项</th><th>原版毫秒</th><th>原型毫秒</th><th>速度倍数</th><th>决策及完整链</th></tr>`;
const titles:any={index:'稳定排序下标，循环重排 State',reserve:'已知容量的临时容器预分配',dlmalloc:'分配器 emmalloc → dlmalloc（C++ 不变）'};
for(const p of output.prototypes)html+=`<tr><td>${titles[p.variant]}</td><td>${f(p.beforeMs)}</td><td>${f(p.afterMs)}</td><td>${f(p.speedup,3)}×</td><td>${p.fullDecisionTraceAndActionChainChecksPassed?'全部一致':'未通过'}</td></tr>`;
html+=`</table></div><p>下标排序约快 ${f((index.speedup-1)*100,1)}%，局面间有快有慢；临时容器预分配约快 ${f((reserve.speedup-1)*100,1)}%，没有稳定整体收益。分配器对照约为 ${f(allocator.speedup,3)} 倍，也存在局面回退。这些短测尚不足以支持直接切换。所有原型都只存在本 performance 目录，正式 AI、原比赛程序和预算均未切换。</p>
<h2>后续验证</h2><p>行动链临时节点复用已完成隔离测试，完整结果见 <a href="pooled/index.html">节点复用提速验证</a>：相同工作量下完整行动链一致，并测量了真实 10 秒吞吐量与内存。本页保留最初的热点审计和三个小原型记录。下一步固定同一种选牌策略与视野，做同预算换座对战，检验吞吐收益是否转化为棋力收益。</p>
<h2>这两局的完整七项计分与回放</h2><p class="muted">固定取中间种子对，未依据得分挑选。这两局的结果不能代表总体棋力；全部 50 局结果见上方链接。</p><div class="scroll"><table><tr><th>局 / 种子</th><th>版本 / 座位</th>${labels.map(x=>'<th>'+x+'</th>').join('')}<th>总分</th><th>回放</th></tr>`;
for(const g of output.games)for(const who of ['new','old']){const p=who==='new'?g.newSeat:1-g.newSeat;html+=`<tr><td>${g.game} / ${g.seed}</td><td>${who==='new'?'一轮版':'二轮版'} / ${p}</td>${g.scores[p].map((n:number)=>'<td>'+n+'</td>').join('')}<td><b>${g.totals[p]}</b></td><td><button onclick="download(${g.game})">存档</button></td></tr>`;}
html+='</table></div><h2>16 个局面的固定工作量结果</h2><details><summary>展开逐局面测速与一致性记录</summary>';
for(const p of output.prototypes){html+='<h3>'+titles[p.variant]+'</h3><div class="scroll"><table><tr><th>局 / 步</th><th>阶段 / 轮</th><th>版本</th><th>原版毫秒</th><th>原型毫秒</th><th>倍数</th><th>行动链长度</th></tr>';for(const r of p.records)html+=`<tr><td>${r.game} / ${r.step}</td><td>${r.phase} / ${r.round}</td><td>${r.controller==='new'?'一轮版':'二轮版'}</td><td>${f(r.beforeMs)}</td><td>${f(r.afterMs)}</td><td>${f(r.speedup,3)}</td><td>${r.fullChainActions}</td></tr>`;html+='</table></div>';}
html+=`</details><p class="muted">机器汇总：<a href="summary.json">summary.json</a>；完整 CPU 采样：<a href="cpu-10000ms.json">cpu-10000ms.json</a>。原始 V8 CPU profile 压缩保存在同目录。全部文件集中于本 performance 目录，没有截图。</p>
<script>let archive;async function download(id){archive??=await fetch('../match/status.json').then(r=>r.json());const g=archive.games.find(g=>g.game===id);const url=URL.createObjectURL(new Blob([JSON.stringify(g.replay,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='draft-game-'+id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}</script></html>`;
writeFileSync(join(root,'index.html'),html);
console.log(JSON.stringify({selected:output.selected,all50:output.all50,cpu:output.cpu,prototypes:output.prototypes.map(({records,...p})=>p),report:join(root,'index.html')},null,2));
