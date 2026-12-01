import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
const root=resolve(process.argv[2]??'outputs/value-cutoff-e1-20261115');
const status=JSON.parse(read(join(root,'status.json'),'utf8'));
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const esc=(x:any)=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const games=status.games.map((g:any)=>JSON.parse(read(join(root,'games',g.key+'.json'),'utf8')));
const stats:any={games:games.length,decisions:0,simulations:0,discardedSimulations:0,networkCalls:0,inferenceMs:0,coreMs:0,wallMs:0,cacheHits:0,fallbacks:0,roots:0,visitedRoots:0,searchedDecisions:0,fullyCoveredDecisions:0,maxMacroMs:0,macroWarnings:0,perController:{}};
for(const g of games){
 for(const d of g.decisions){
  const mode=d.mode?'B-V':'B-H';const s=stats.perController[mode]??={decisions:0,simulations:0,discardedSimulations:0,networkCalls:0,inferenceMs:0,coreMs:0,wallMs:0,cacheHits:0,fallbacks:0,roots:0,visitedRoots:0,searchedDecisions:0,fullyCoveredDecisions:0};
  for(const st of [stats,s]){
   st.decisions++;st.simulations+=d.iterations;st.discardedSimulations+=d.incomplete;st.networkCalls+=d.trace[1];st.inferenceMs+=d.trace[8];st.coreMs+=d.elapsedMs;st.wallMs+=d.wallMs;
   st.cacheHits+=d.cacheHit>0;st.fallbacks+=d.fallback>0;
   if(d.cacheHit===0&&d.roots.length){st.roots+=d.roots.length;st.visitedRoots+=d.roots.filter((r:any)=>r.visits>0).length;st.searchedDecisions++;st.fullyCoveredDecisions+=d.roots.every((r:any)=>r.visits>0);}
  }
 }
 stats.maxMacroMs=Math.max(stats.maxMacroMs,...g.macros.map((m:any)=>m.spentMs),...g.setupSpent);stats.macroWarnings+=g.budgetWarnings.length;
}
for(const s of [stats,...Object.values(stats.perController) as any[]]){s.committedSimulationsPerSecond=s.simulations/(s.coreMs/1000);s.firstActionCoverage=s.roots?s.visitedRoots/s.roots:null;}
write(join(root,'search-summary.json'),JSON.stringify(stats,null,2));
const csv=[['阶段','局','种子','座位','控制器',...labels,'总分','胜者'].join(',')];
let page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>E1 冻结价值替换实验</title><style>body{font:15px/1.65 system-ui,sans-serif;max-width:1400px;margin:30px auto;padding:0 20px;color:#192331;background:#f5f6f8}table{border-collapse:collapse;width:100%;font-size:13px;background:white;margin:15px 0}th,td{padding:7px;border:1px solid #d3d9df;text-align:right}th{background:#e9eff3}a{color:#12549c}pre{white-space:pre-wrap;overflow-wrap:anywhere}section{overflow:auto}h1{font-size:25px}.note{background:#fff4d2;padding:12px}</style><h1>E1：仅替换轮末截断价值</h1><p>状态：${esc(status.status)}；阶段：${esc(status.stage)}；新增完成对局 ${games.length} 局。零新增训练；正式默认版保持不变。双方完整骰子行动共享 5 秒，开局每人和轮末整条结算链同样使用共享预算。全部规则、计分和重放由 C++ 完成。</p>`;
if(status.stopReason)page+=`<p class="note">已按用户要求停止：完整保留首批10局，未完成原定30局离线门；第11局的中断路径在 partial/ 中保留，不计入完成局数。<a href="stop.json">停止记录</a> · <a href="../value-cutoff-archive-screen-20261115/diagnosis.html">模型与标签诊断（含10局探索性预测）</a></p>`;
if(status.error)page+=`<p class="note">停止原因：${esc(status.error)}。没有重试、替换种子或使用修订代码补齐本批。</p>`;
if(status.offline){const o=status.offline;page+=`<h2>离线门：${o.status==='passed'?'通过':'未通过'}</h2><p>独立种子 ${o.rows.length} 个，每局仅取真实第三轮开头一次观察。所有对局完成后统一分析，标签是 C++ 真实终局 P0−P1 分差。</p><table><tr><th>估值方法</th><th>RMSE（分）</th></tr>${[['冻结学习价值',o.rmse.learned],['原手工 positionValue',o.rmse.legacy],['当前已得分差',o.rmse.current]].map(([n,v])=>`<tr><td>${n}</td><td>${Number(v).toFixed(4)}</td></tr>`).join('')}</table><p>手工 RMSE − 学习 RMSE = ${o.improvement.toFixed(4)}；配对种子 bootstrap 95% 区间 [${o.bootstrapCI95.map((n:number)=>n.toFixed(4)).join(', ')}]（20,000 次，分析种子 20261115）。预算条件：${o.budgetPass?'通过':'未通过'}。</p>`;
 if(o.status==='failed')page+='<p class="note">按预定协议停止，未启动 B-V 对 B-H 的十局实时对战。这说明此冻结模型尚未通过当前截断分布的验证，不能据此否定可学习价值的路线。</p>';
}
if(status.match)page+=`<h2>实时对战</h2><pre>${esc(JSON.stringify(status.match,null,2))}</pre>`;
for(const stage of ['offline','match'])for(let batch=0;batch<3;batch++){
 const subset=games.filter((g:any)=>g.stage===stage&&Math.floor((g.id-1)/10)===batch);if(!subset.length)continue;
 page+=`<section id="${stage}-batch-${batch+1}"><h2>${stage==='offline'?'离线自对弈':'B-V 对 B-H'} · 第 ${batch+1} 批（${subset.length}/10 局）</h2><table><tr><th>局</th><th>种子</th><th>座位/版本</th>${labels.map(x=>'<th>'+x+'</th>').join('')}<th>总分</th><th>胜者</th><th>重放</th></tr>`;
 for(const g of subset)for(let p=0;p<2;p++){
  const controller=g.vSeat===p?'B-V':'B-H';assert.equal(g.scores[p].length,7);
  csv.push([stage,g.id,g.seed,p,controller,...g.scores[p],g.totals[p],g.winner===p?'是':''].join(','));
  page+='<tr>'+[g.id,g.seed,`${p}/${controller}`,...g.scores[p],g.totals[p],g.winner===p?'胜':''].map(x=>'<td>'+esc(x)+'</td>').join('')+`<td><a href="${g.replayPath}">存档</a></td></tr>`;
 }
 page+='</table></section>';
}
page+=`<h2>搜索与预算诊断</h2><p>已提交 ${stats.simulations} 次模拟；丢弃 ${stats.discardedSimulations} 次未完成模拟。搜索核心累计 ${(stats.coreMs/1000).toFixed(2)} 秒；最大整链 ${(stats.maxMacroMs).toFixed(2)} ms；超过 5,000 ms 的整链 ${stats.macroWarnings} 条。网络调用 ${stats.networkCalls} 次，特征和推理累计 ${stats.inferenceMs.toFixed(3)} ms。</p><p>有搜索且返回首动作集合的决策共 ${stats.searchedDecisions} 次，首动作覆盖 ${stats.visitedRoots}/${stats.roots}；其中 ${stats.fullyCoveredDecisions} 次覆盖全部可搜索首动作。缓存和唯一动作另记，不伪造策略标签。详细未覆盖列表见每局 decisions.roots 中 visits=0 的项。</p><details><summary>完整统计</summary><pre>${esc(JSON.stringify(stats,null,2))}</pre></details>`;
page+='<p><a href="scores.csv">全部七项得分 CSV</a> · <a href="qualification.json">资格核验（含既有十局七项得分）</a> · <a href="protocol.json">冻结执行协议</a> · <a href="freeze.json">文件哈希</a> · <a href="status.json">运行状态与错误</a> · <a href="search-summary.json">搜索统计</a> · <a href="resource-audit/index.html">完整行动资源诊断</a></p>';
if(status.offline)page+='<h2>每局预测与真实分差</h2><table><tr><th>种子</th><th>终局真实 P0−P1</th><th>学习预测</th><th>手工预测</th><th>当前分差</th></tr>'+status.offline.rows.map((r:any)=>'<tr>'+[r.seed,r.target,r.learned.toFixed(4),r.legacy.toFixed(4),r.current].map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</table>';
write(join(root,'index.html'),page);write(join(root,'scores.csv'),'\ufeff'+csv.join('\n')+'\n');
console.log(JSON.stringify({report:join(root,'index.html'),games:games.length,stats}));
