import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {parseSave,setStorageEngine} from '../src/game/storage.ts';
const root=resolve(process.argv[2]??'outputs/uct-uniform-20261107');
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const verify=read(resolve(root,'verification.json'));assert.equal(verify.status,'pass');
const protocol=read(resolve(root,'experiment-protocol.json'));
const games=Array.from({length:10},(_,i)=>read(resolve(root,'games',`game-${i+1}.json`)));
// Preserve the original immutable replay files and additionally export the
// application's versioned import format. Replay through C++ during parseSave.
const {instantiateCore}=await import(pathToFileURL(resolve(root,'executor/src/game/wasm/bridge.ts')).href);
const replayCore=await instantiateCore(readFileSync(resolve(root,'frozen/strongest-legacy.wasm')));
setStorageEngine((state,action)=>replayCore.advance(state,action));
const exports=[];
for(const game of games){
 const raw=read(resolve(root,'games',game.replay)),save={version:1,...raw},bytes=JSON.stringify(save);
 assert.deepEqual(parseSave(bytes),save);
 const path=`game-${game.index}.save.json`;writeFileSync(resolve(root,'games',path),bytes);
 exports.push({index:game.index,path,sourceReplaySha256:game.replaySha256,
   sha256:createHash('sha256').update(bytes).digest('hex'),applicationImportVerified:true});
}
writeFileSync(resolve(root,'replay-exports.json'),JSON.stringify({status:'pass',exports},null,2)+'\n');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const sum=xs=>xs.reduce((a,b)=>a+b,0),mean=xs=>xs.length?sum(xs)/xs.length:0;
const median=xs=>{const s=xs.toSorted((a,b)=>a-b);return s.length?((s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2):0;};
const rows=[],firstDice=[],replans=[];
for(const game of games){
 const data=JSON.parse(gunzipSync(readFileSync(resolve(root,'games',game.data))));
 const macroMap=new Map(data.macros.map(m=>[m.id,m])),seen=new Set();
 for(let i=0;i<data.decisions.length;i++){
   const d=data.decisions[i],e=data.execution[i],macro=macroMap.get(e.macroId);
   if(d.controller!=='uct-uniform')continue;
   const row={index:game.index,seed:game.seed,candidateSeat:game.candidateSeat,macroKind:macro.kind,macroId:macro.id,...d};
   rows.push(row);
   if(macro.kind==='dice'&&!seen.has(macro.id)){firstDice.push(row);seen.add(macro.id);}
   else if(macro.kind==='dice'&&d.roots.length)replans.push(row);
 }
}
assert.equal(firstDice.length,90);
const pairMargins=protocol.seeds.map(seed=>mean(games.filter(g=>g.seed===seed).map(g=>g.margin)));
const pairMean=mean(pairMargins),se=Math.sqrt(sum(pairMargins.map(x=>(x-pairMean)**2))/(pairMargins.length-1)/pairMargins.length);
const componentMeans=labels.map(label=>({label,uct:mean(games.map(g=>g.breakdown[g.candidateSeat][label])),
 legacy:mean(games.map(g=>g.breakdown[1-g.candidateSeat][label]))}));
const largestGaps=componentMeans.toSorted((a,b)=>(a.uct-a.legacy)-(b.uct-b.legacy)).slice(0,3);
const roundRows=[1,2,3].map(round=>{
 const calls=firstDice.filter(d=>d.round===round),searched=calls.filter(d=>d.roots.length);
 return {round,actions:calls.length,searched:searched.length,medianRollouts:median(searched.map(d=>d.rollouts)),
   medianIterations:median(searched.map(d=>d.iterations)),medianDepth:median(searched.map(d=>d.maxDepth)),
   minimumRootCoverage:Math.min(...searched.map(d=>d.roots.filter(e=>e.visits>0).length/d.roots.length)),
   medianRootChoices:median(searched.map(d=>d.roots.length)),medianNewNodes:median(searched.map(d=>d.newNodes)),
   medianMs:median(calls.map(d=>d.elapsedMs))};
});
const summary={experiment:protocol.experiment,games:10,independentOpenings:5,
 wins:games.filter(g=>g.margin>0).length,draws:games.filter(g=>g.margin===0).length,losses:games.filter(g=>g.margin<0).length,
 candidateMean:mean(games.map(g=>g.candidateScore)),baselineMean:mean(games.map(g=>g.baselineScore)),
 meanMargin:mean(games.map(g=>g.margin)),pairMargins,pairMean95Interval:[pairMean-2.776*se,pairMean+2.776*se],
 componentMeans,roundRows,firstDiceCalls:90,replanCalls:replans.length,
 maxTreeNodes:Math.max(...rows.map(d=>d.treeNodes)),maxDepth:Math.max(...rows.map(d=>d.maxDepth)),
 meanRolloutMicroActions:sum(rows.map(d=>d.rolloutSteps))/sum(rows.map(d=>d.rollouts)),
 verification:verify.aggregate,productionUnchanged:verify.productionUnchanged};
writeFileSync(resolve(root,'summary.json'),JSON.stringify(summary,null,2)+'\n');
const csv=[['局','种子','UCT座位','控制器',...labels,'总分'],...games.flatMap(g=>[g.candidateSeat,1-g.candidateSeat].map(seat=>
 [g.index,g.seed,g.candidateSeat,seat===g.candidateSeat?'UCT':'旧最强1041',...labels.map(label=>g.breakdown[seat][label]),g.scores[seat]]))];
writeFileSync(resolve(root,'scores.csv'),'\ufeff'+csv.map(row=>row.join(',')).join('\n')+'\n');
const f=x=>Number(x).toFixed(1),integer=x=>Math.round(x).toLocaleString('zh-CN');
const escape=text=>String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const table=(heads,body)=>`<div class="scroll"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${body.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const resultTable=table(['局 / 种子','UCT 座位','UCT','旧最强','分差','档案'],games.map(g=>[
 `${g.index} / ${g.seed}`,g.candidateSeat===0?'座位 0':'座位 1',g.candidateScore,g.baselineScore,`${g.margin>0?'+':''}${g.margin}`,
 `<a download href="games/game-${g.index}.save.json">导入游戏重放</a> · <a href="games/${g.replay}">原始档案</a> · <a href="games/${g.data}">搜索记录</a>`]));
const scoreTables=games.map(g=>`<article><h3>第 ${g.index} 局 · 种子 ${g.seed} · UCT 座位 ${g.candidateSeat}</h3>${table(['控制器',...labels,'合计'],
 [g.candidateSeat,1-g.candidateSeat].map(seat=>[seat===g.candidateSeat?'UCT 均匀模拟':'旧最强 1041',...labels.map(label=>g.breakdown[seat][label]),`<strong>${g.scores[seat]}</strong>`]))}</article>`).join('');
const outcome=summary.meanMargin>0?'本批平均分差为正，仍需新开局复测。':'本批仍落后于旧最强 AI，暂不替换默认版本。';
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>真正的 UCT：第一步对照实验</title>
<style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b1020;color:#e2e8f0;font:15px/1.7 system-ui,-apple-system,"PingFang SC",sans-serif}main{max-width:1180px;margin:auto;padding:48px 24px 80px}h1{font-size:36px;line-height:1.25}h2{margin-top:44px;color:#b9caff}h3{font-size:17px}p{max-width:1000px;color:#bdc9de}a{color:#72dfd0}.eyebrow{color:#8f9fff;letter-spacing:2px}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}.card,article{border:1px solid #29364e;background:#121c31;border-radius:14px;padding:18px}.big{font-size:30px;color:#fff;font-weight:700}.muted{color:#8e9eb9;font-size:13px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:12px;border-bottom:1px solid #2a3650}th:first-child,td:first-child{text-align:left}th{font-size:12px;color:#a7b9d9}article{margin:14px 0;padding:12px 18px}.callout{border-left:3px solid #6fdcc8;padding:12px 20px;background:#101f30}.hash{overflow-wrap:anywhere;font-family:monospace;font-size:12px}@media(max-width:700px){.cards{grid-template-columns:repeat(2,1fr)}h1{font-size:28px}}</style>
<main><div class="eyebrow">WHITE CASTLE · 2026 / 11 / 07</div><h1>真正的 UCT，先建立干净起点</h1><p>全合法动作树 · 均匀随机终局模拟 · 无神经网络 · 无人工资源估价 · 双方完整骰子行动 5 秒</p>
<div class="cards"><div class="card"><div class="big">${summary.wins} 胜 ${summary.losses} 负</div><div class="muted">${summary.draws} 局同分 / 10 局换座</div></div><div class="card"><div class="big">${f(summary.candidateMean)} : ${f(summary.baselineMean)}</div><div class="muted">UCT / 旧最强平均总分</div></div><div class="card"><div class="big">${f(summary.meanMargin)}</div><div class="muted">UCT 平均分差</div></div><div class="card"><div class="big">${summary.maxDepth} 层</div><div class="muted">观察到的最大树路径深度（小选择层）</div></div></div>
<p class="callout">${outcome} 本轮先确认结构与时间账本正确。5 个独立开局各交换座位一次；10 局不能视为 10 个独立开局。分差按真实总分统计，同分单列，不把先手顺序换算成人工奖励。</p>
<h2>这次实际实现了什么</h2><p>每个决策节点枚举 C++ 的全部合法动作；未访问边优先，之后使用 Q + 20√(2 ln(N+1)/n) 选择。展开一个新观察节点后，双方都均匀随机选择合法动作直至真实终局，回传真实分差。连续同玩家选择保持收益视角，对手节点反向选择。最终通常取访问最多的根边；只有完全证明的无随机子树按精确收益选择。</p>
<p>每次迭代重新采样剩余牌序与未来随机数，树按公开状态语义指纹区分观察结果；实际隐藏顺序和未来 RNG 不参与决策。这里是面向本游戏的公开观察 UCT 原型，未宣称实现完整通用 ISMCTS。初次搜索在同一预算内预留 600 毫秒给后续选择，揭牌后重定位到实际观察，再用剩余时间搜索。缓存计划止于第一次揭牌；树中没搜到的后续选择不会由旧启发式补全。</p>
<p>探索尺度 20 在开赛前固定，未根据成绩调参。随机模拟未完成时整次丢弃，不回传中途估值。随机、唯一合法动作、缓存和已证明子树可以快速完成；其余搜索没有固定迭代数或顶层节点配额。</p>
<h2>逐局结果</h2>${resultTable}
<p>五个开局的换座平均分差：${pairMargins.map(f).join('、')}。按开局对作为独立单位计算的探索性 95% 区间为 [${summary.pairMean95Interval.map(f).join(', ')}]；样本很少。</p>
<h2>树到底搜了多少</h2>${table(['轮次','骰子行动','首调用随机完整对局中位数','首调用树深中位数','首动作数量中位数','首动作最低覆盖率','首调用毫秒中位数'],roundRows.map(r=>[
 r.round,r.actions,integer(r.medianRollouts),f(r.medianDepth),f(r.medianRootChoices),`${f(r.minimumRootCoverage*100)}%`,f(r.medianMs)]))}
<p>全批次完成随机终局模拟 ${integer(verify.aggregate.completedRollouts)} 次；另有 ${integer(verify.aggregate.terminalTreeHits)} 次复用树中终局或精确子树结果，两者单独记录。最大树节点数 ${integer(summary.maxTreeNodes)}。随机完整模拟平均还走 ${f(summary.meanRolloutMicroActions)} 次小动作，深度统计也按小动作计算，不能理解成同等数量的完整骰子回合。</p>
<h2>平均得分构成</h2>${table(['计分项','UCT','旧最强','差值'],componentMeans.map(c=>[c.label,f(c.uct),f(c.legacy),f(c.uct-c.legacy)]))}
<h2>现象与下一步</h2><p>这次已经验证真实多层树搜索；结构正确与棋力足够是两项不同结论。按本批得分，落后最多的三项是 ${largestGaps.map(c=>`${c.label}（${f(c.uct-c.legacy)}）`).join('、')}。不能把这些差值直接解释为某条路线的规则缺陷，也不据此增加战术特判。</p>
<p>当前叶子之后的双方都均匀随机行动，因此回报估计包含“未来对手也随机行动”的假设；它与实际面对旧强 AI 的局面有差异。大量随机模拟仍落后，与模拟策略质量不足这一解释相容，但本轮没有单独证明因果。下一次只改 rollout 策略，保持 UCT 树、终局分差、探索尺度和 5 秒预算固定，检验更像正常玩家的后续行动是否改善结果。现有网络训练的是完整行动前缀，不能直接当作可靠的逐小动作策略或价值头。</p>
<h2>全部 10 局逐项得分</h2><p>双方、全部七项计分均由 C++ 核心重新重放复核。<a href="scores.csv">下载全部得分 CSV</a></p>${scoreTables}
<h2>独立验证与复现</h2><p>7 项针对性检查通过。独立复核 ${integer(verify.aggregate.cppTransitions)} 次 C++ 状态转移、${verify.aggregate.diceMacros} 次骰子行动、${verify.frozenFiles} 个冻结运行文件。最大完整骰子行动：核心 ${f(verify.aggregate.maximumDiceCoreMs)} 毫秒，端到端 ${f(verify.aggregate.maximumDiceWallMs)} 毫秒。默认生产核心未改变。</p>
<p>搜索调用全首动作覆盖 ${verify.aggregate.fullRootCoverage} / ${verify.aggregate.candidateSearches}。揭牌后的非缓存多选调用 ${verify.aggregate.postRevealBranchCalls} 次：${verify.aggregate.postRevealNewSearches} 次新模拟，${verify.aggregate.postRevealExactReuse} 次复用已证明子树，${verify.aggregate.postRevealFallbacks} 次预算不足随机回退。全部随机回退 ${verify.aggregate.uniformFallbacks} 次。</p>
<p>早期运行因“换根节点访问数包含首次叶子评估”这一校验口径遗漏中止；已补记叶子评估次数，并通过换根测试后重新开始完整批次。早期尝试不计入本表，日志与冻结代码另存于相邻的 uct-uniform-preflight-20261107 目录。</p>
<p><a href="experiment-protocol.json">开赛前协议</a> · <a href="core/manifest.json">构建信息</a> · <a href="executor-manifest.json">冻结文件清单</a> · <a href="verification.json">独立验证</a> · <a href="summary.json">汇总 JSON</a> · <a href="tests.txt">针对性测试</a></p>
<p class="hash">UCT ${escape(protocol.candidateSha256)}<br>旧最强 ${escape(protocol.baselineSha256)}</p></main></html>`;
writeFileSync(resolve(root,'index.html'),html);
console.log(JSON.stringify(summary,null,2));
