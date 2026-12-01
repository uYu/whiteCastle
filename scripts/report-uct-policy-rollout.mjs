import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {parseSave,setStorageEngine} from '../src/game/storage.ts';
const root=resolve(process.argv[2]??'outputs/uct-policy-rollout-20261107');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const protocol=read(resolve(root,'experiment-protocol.json')),verification=read(resolve(root,'verification.json'));
assert.equal(verification.status,'pass');
const {instantiateCore}=await import(pathToFileURL(resolve(root,'executor/src/game/wasm/bridge.ts')).href);
const replayCore=await instantiateCore(readFileSync(resolve(root,'frozen/strongest-legacy.wasm')));
setStorageEngine((state,action)=>replayCore.advance(state,action));
const sum=xs=>xs.reduce((a,b)=>a+b,0),mean=xs=>xs.length?sum(xs)/xs.length:0;
const median=xs=>{const sorted=xs.toSorted((a,b)=>a-b);return sorted.length?(sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2:0;};
const arms=['uniform-control','policy-rollout'],names={'uniform-control':'均匀随机 UCT','policy-rollout':'策略引导 rollout UCT'};
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const games=[],byArm={},allCalls=[];
for(const arm of arms){
 const ownGames=[],calls=[],firstDice=[];
 for(let i=0;i<10;i++){
  const game=read(resolve(root,arm,'games',`game-${i+1}.json`));games.push(game);ownGames.push(game);
  const saveText=readFileSync(resolve(root,arm,'games',game.replay),'utf8');parseSave(saveText);
  const data=JSON.parse(gunzipSync(readFileSync(resolve(root,arm,'games',game.data))));
  const macros=new Map(data.macros.map(m=>[m.id,m])),seen=new Set();
  for(let j=0;j<data.decisions.length;j++){
   const d=data.decisions[j],e=data.execution[j],macro=macros.get(e.macroId);
   if(d.controller!==arm)continue;
   const call={...d,arm,game:i+1,macroKind:macro.kind};calls.push(call);allCalls.push(call);
   if(macro.kind==='dice'&&!seen.has(macro.id)){firstDice.push(call);seen.add(macro.id);}
  }
 }
 assert.equal(firstDice.length,90);
 byArm[arm]={wins:ownGames.filter(g=>g.margin>0).length,draws:ownGames.filter(g=>g.margin===0).length,losses:ownGames.filter(g=>g.margin<0).length,
  score:mean(ownGames.map(g=>g.candidateScore)),legacyScore:mean(ownGames.map(g=>g.baselineScore)),margin:mean(ownGames.map(g=>g.margin)),
  rollouts:sum(calls.map(d=>d.rollouts)),terminalHits:sum(calls.map(d=>d.terminalHits)),
  policyDecisions:sum(calls.map(d=>d.policyDecisions)),modelCandidates:sum(calls.map(d=>d.modelCandidates)),biasedChoices:sum(calls.map(d=>d.biasedChoices)),
  proposalTransitions:sum(calls.map(d=>d.proposalTransitions)),executedRolloutTransitions:sum(calls.map(d=>d.executedRolloutTransitions)),
  meanLogitRange:sum(calls.map(d=>d.logitRangeSum))/Math.max(1,sum(calls.map(d=>d.policyDecisions))),
  maxTreeNodes:Math.max(...calls.map(d=>d.treeNodes)),maxDepth:Math.max(...calls.map(d=>d.maxDepth)),
  rounds:[1,2,3].map(round=>{const d=firstDice.filter(d=>d.round===round);return {round,medianRollouts:median(d.map(d=>d.rollouts)),
    medianDepth:median(d.map(d=>d.maxDepth)),medianMs:median(d.map(d=>d.elapsedMs)),medianRoots:median(d.map(d=>d.roots.length))};}),
  components:labels.map(label=>({label,own:mean(ownGames.map(g=>g.breakdown[g.candidateSeat][label])),legacy:mean(ownGames.map(g=>g.breakdown[1-g.candidateSeat][label]))}))};
}
const paired=protocol.seeds.map(seed=>{
 const margins=Object.fromEntries(arms.map(arm=>[arm,mean(games.filter(g=>g.arm===arm&&g.seed===seed).map(g=>g.margin))]));
 return {seed,uniform:margins[arms[0]],policy:margins[arms[1]],gain:margins[arms[1]]-margins[arms[0]]};
});
const gain=mean(paired.map(p=>p.gain)),se=Math.sqrt(sum(paired.map(p=>(p.gain-gain)**2))/(paired.length-1)/paired.length);
const summary={experiment:protocol.experiment,games:20,independentOpeningPairs:5,byArm,paired,gain,gain95Interval:[gain-2.776*se,gain+2.776*se],
 improvedOpenings:paired.filter(p=>p.gain>0).length,worseOpenings:paired.filter(p=>p.gain<0).length,verification:verification.aggregate,
 productionUnchanged:true,modelFrozen:true,appImportableReplays:20};
writeFileSync(resolve(root,'summary.json'),JSON.stringify(summary,null,2)+'\n');
writeFileSync(resolve(root,'replay-imports.json'),JSON.stringify({status:'pass',replays:games.map(g=>({arm:g.arm,index:g.index,path:`${g.arm}/games/${g.replay}`,sha256:g.replaySha256}))},null,2)+'\n');
const csv=[['版本','局','种子','UCT座位','控制器',...labels,'总分'],...games.flatMap(g=>[g.candidateSeat,1-g.candidateSeat].map(p=>
 [names[g.arm],g.index,g.seed,g.candidateSeat,p===g.candidateSeat?'UCT':'旧最强1041',...labels.map(l=>g.breakdown[p][l]),g.scores[p]]))];
writeFileSync(resolve(root,'scores.csv'),'\ufeff'+csv.map(row=>row.join(',')).join('\n')+'\n');
const f=x=>Number(x).toFixed(1),n=x=>Math.round(x).toLocaleString('zh-CN');
const table=(heads,rows)=>`<div class="scroll"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const scoreTables=games.map(g=>`<article><h3>${names[g.arm]} · 第 ${g.index} 局 · 种子 ${g.seed} · UCT 座位 ${g.candidateSeat}</h3>${table(['控制器',...labels,'合计'],[g.candidateSeat,1-g.candidateSeat].map(p=>[
 p===g.candidateSeat?'UCT':'旧最强1041',...labels.map(l=>g.breakdown[p][l]),g.scores[p]]))}<p><a download href="${g.arm}/games/${g.replay}">导入游戏重放</a> · <a href="${g.arm}/games/${g.data}">完整搜索记录</a></p></article>`).join('');
const u=byArm[arms[0]],p=byArm[arms[1]];
const direction=gain>0?'本批策略 rollout 的平均分差较高':'本批策略 rollout 的平均分差较低';
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>UCT 第二步：只换 rollout 策略</title>
<style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b1020;color:#e2e8f0;font:15px/1.75 system-ui,-apple-system,"PingFang SC",sans-serif}main{max-width:1200px;margin:auto;padding:48px 24px 80px}h1{font-size:34px;line-height:1.3}h2{margin-top:40px;color:#b9caff}h3{font-size:17px}p{color:#bdc9de}a{color:#72dfd0}.eyebrow{color:#8f9fff;letter-spacing:2px}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.card,article{border:1px solid #29364e;background:#121c31;border-radius:14px;padding:18px}.big{font-size:30px;color:#fff;font-weight:700}.muted{color:#8e9eb9;font-size:13px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:11px;border-bottom:1px solid #2a3650}th:first-child,td:first-child{text-align:left}th{font-size:12px;color:#a7b9d9}article{margin:14px 0;padding:12px 18px}.callout{border-left:3px solid #6fdcc8;padding:12px 20px;background:#101f30}.hash{overflow-wrap:anywhere;font:12px/1.7 monospace}@media(max-width:700px){.cards{grid-template-columns:1fr}h1{font-size:28px}}</style>
<main><div class="eyebrow">WHITE CASTLE · UCT STEP 02 · 2026 / 11 / 07</div><h1>保持 MCTS，只替换模拟策略</h1><p>树内 UCT 保持原样 · 原始终局分差 · 双方完整骰子行动 5 秒 · 冻结 20 小时策略模型 · 两组各 10 局</p>
<div class="cards"><div class="card"><div class="big">${u.wins} 胜 ${u.losses} 负</div><div class="muted">均匀 UCT：${f(u.score)} 对 ${f(u.legacyScore)}，分差 ${f(u.margin)}</div></div><div class="card"><div class="big">${p.wins} 胜 ${p.losses} 负</div><div class="muted">策略 rollout：${f(p.score)} 对 ${f(p.legacyScore)}，分差 ${f(p.margin)}</div></div><div class="card"><div class="big">${gain>0?'+':''}${f(gain)}</div><div class="muted">同开局换座平均分差变化</div></div></div>
<p class="callout">${direction}，变化 ${f(gain)} 分；5 个独立开局中 ${summary.improvedOpenings} 个改善、${summary.worseOpenings} 个下降。探索性 95% 区间 [${summary.gain95Interval.map(f).join(', ')}]。这不是 20 个独立开局，也不是两种 UCT 的直接对战。每版均与冻结的旧最强 1041 对战，正式默认版本保持不变。</p>
<h2>本轮唯一改动</h2><p>UCT 的全部合法边、选择公式、探索尺度 20、节点扩展、双方收益视角、回传、精确子树处理、最终行动提取、共享时间与预留均保持不变。模型只参与叶子之后的 rollout；没有加入网络先验或价值头。</p>
<p>均匀版继续逐步均匀随机走合法动作。策略版每次随机提出 4 条完整公共行动前缀（有放回），每一步都从 C++ 合法动作均匀采样，遇到行动结束、起始奖励进入第一次骰子行动、或首次揭牌即停止。随后以原模型的公共状态与完整前缀特征打分，温度 1 的 softmax 抽取一条执行。两位模拟玩家都用这个策略；揭牌后依据新公开信息重新提出前缀。4 条仅定义 rollout 的提案分布，不限制树搜索次数或树内首动作。</p>
<p>现有模型训练时的候选来自启发式生成器，本次改为随机提案，因此存在候选分布迁移。本批检验整个冻结模型迁移方案在固定实际耗时下的效果，包含推理导致模拟数量下降的代价，不能单独归因于模型质量。均匀对照没有被要求支付无用的网络推理成本。</p>
<h2>新开局配对比较</h2>${table(['种子','均匀版换座平均分差','策略版换座平均分差','变化'],paired.map(r=>[r.seed,f(r.uniform),f(r.policy),f(r.gain)]))}
<h2>计算量与树深</h2>${table(['轮次','均匀：完整模拟中位数','策略：完整模拟中位数','模拟数量比','均匀：树深中位数','策略：树深中位数'],[0,1,2].map(i=>[
 i+1,n(u.rounds[i].medianRollouts),n(p.rounds[i].medianRollouts),f(p.rounds[i].medianRollouts/u.rounds[i].medianRollouts),f(u.rounds[i].medianDepth),f(p.rounds[i].medianDepth)]))}
<p>均匀版完整随机模拟 ${n(u.rollouts)} 次，策略版完整模拟 ${n(p.rollouts)} 次。策略版评估 ${n(p.modelCandidates)} 个提案，${n(p.biasedChoices)} 次选择与同一个随机数下的均匀提案选择不同，平均候选 logit 极差 ${f(p.meanLogitRange)}；这确认模型参与了选择，并不证明其选择更强。已证明子树／终局复用单列：均匀 ${n(u.terminalHits)} 次、策略 ${n(p.terminalHits)} 次。</p>
<h2>结论与下一步</h2><p>这批没有支持采纳当前冻结模型的四前缀 rollout 迁移方案：平均分差变化 ${f(gain)} 分，${summary.improvedOpenings} 个开局改善、${summary.worseOpenings} 个下降，区间也较宽。真实多层 UCT 保持正确，双方都没有战胜旧最强 AI。这里否定的是当前迁移方案的实测收益，不能据此否定 MCTS 或所有神经网络引导。</p>
<p>下一小步建议先训练并离线验证一个轻量价值头：输入公开状态，预测终局分差；按开局分组留出，特别检查对强 AI 对局的误差。通过这道验证后，再单独比较用价值头替换完整 rollout 的效果。这样直接针对叶子评估的成本；策略先验和树搜索参数继续固定。本轮没有启动新训练。</p>
<h2>平均七项得分</h2>${table(['计分项','均匀 UCT','其旧 AI 对手','策略 UCT','其旧 AI 对手'],labels.map((label,i)=>[label,f(u.components[i].own),f(u.components[i].legacy),f(p.components[i].own),f(p.components[i].legacy)]))}
<h2>逐局比分</h2>${table(['版本','局 / 种子','UCT 座位','UCT','旧最强','分差'],games.map(g=>[names[g.arm],`${g.index} / ${g.seed}`,g.candidateSeat,g.candidateScore,g.baselineScore,g.margin]))}
<h2>全部 20 局逐项得分与重放</h2><p>所有双方七项计分及总分都经 C++ 核心重新重放复核。全部 20 个重放通过游戏导入格式验证。<a href="scores.csv">下载全部 40 行得分 CSV</a></p>${scoreTables}
<h2>校验与实验边界</h2><p>6 项针对性测试通过，另有三轮真实 5 秒首动作覆盖预检。独立重放 ${verification.aggregate.cppTransitions} 次 C++ 状态转移，核对 ${verification.aggregate.diceMacros} 次完整骰子行动和 ${verification.frozenFiles} 个冻结运行文件。完整骰子行动最大核心耗时 ${f(verification.aggregate.maximumDiceCoreMs)} 毫秒、端到端 ${f(verification.aggregate.maximumDiceWallMs)} 毫秒。模型与默认生产核心均未改动。</p>
<p>首次尝试发现起始奖励前缀可跨入首次骰子行动，已中止并沿用训练归档的前缀边界修正、加测后，换新开局重新冻结。此前全部 4 局完整对局及 4 个未完成尝试另存，<a href="../uct-policy-rollout-preflight-20261107/index.html">查看中止尝试的全部得分与存档</a>；不计入本报告的 20 局。</p>
<p><a href="experiment-protocol.json">冻结协议</a> · <a href="core/manifest.json">构建与模型</a> · <a href="executor-manifest.json">运行文件哈希</a> · <a href="verification.json">独立验证</a> · <a href="summary.json">完整汇总</a> · <a href="tests.txt">测试输出</a> · <a href="mechanism-probe.json">真实耗时预检</a></p><p class="hash">实验核心 ${protocol.candidateSha256}<br>冻结模型 ${protocol.modelSha256}<br>旧最强 ${protocol.baselineSha256}</p></main></html>`;
writeFileSync(resolve(root,'index.html'),html);console.log(JSON.stringify(summary,null,2));
