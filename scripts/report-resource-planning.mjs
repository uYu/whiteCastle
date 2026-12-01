import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
const root='outputs/resource-planning-20261111';
const read=name=>JSON.parse(readFileSync(`${root}/${name}`,'utf8'));
const before=read('before-traces.json'),after=read('after-traces.json');
const futures=JSON.parse(gunzipSync(readFileSync(`${root}/counterfactuals.json.gz`)));
const summary=read('counterfactual-summary.json'),reuse=read('policy-reuse.json');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const table=(head,rows)=>`<div class="scroll"><table><tr>${head.map(x=>`<th>${esc(x)}</th>`).join('')}</tr>${rows.map(row=>`<tr>${row.map(x=>`<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</table></div>`;
const target=t=>t.path[0]?.type==='place'&&t.path[0].color==='black'&&t.path[0].side==='right'&&t.path[0].space==='domain-black';
const normal=before.traces.find(t=>t.difficulty==='normal'),hard=before.traces.find(t=>t.difficulty==='hard');
const gate=normal.trials.find(target),well=normal.trials.find(t=>t.chosen);
const differences=gate.outcomes.map((r,i)=>r.margin-well.outcomes[i].margin);
const mean=xs=>xs.reduce((s,x)=>s+x,0)/xs.length;
const standardError=xs=>Math.sqrt(xs.reduce((s,x)=>s+(x-mean(xs))**2,0)/(xs.length-1)/xs.length);
const base=futures.results.filter(r=>r.mode==='production');
const collect=base.filter(r=>r.plan==='well-claim'),skip=base.filter(r=>r.plan==='well-skip');
const freeDiff=collect.map((r,i)=>r.margin-skip[i].margin);
const extraWork=futures.results.filter(r=>r.mode==='more-work');
const changedWork=extraWork.filter(r=>{
 const original=base.find(a=>a.world===r.world&&a.plan===r.plan);
 return JSON.stringify(original.actions)!==JSON.stringify(r.actions)||JSON.stringify(original.scores)!==JSON.stringify(r.scores)||original.nodes!==r.nodes;
});
assert.equal(changedWork.length,0);assert.equal(reuse.rows.length,64);
const facts={
 scope:'One original public position; isolated root searches and paired future scenarios. No new full-game strength evaluation.',
 originalReplay:before.replayPath,step:88,normalWorlds:normal.worlds,
 normalGateMinusWell:mean(differences),normalStandardError:standardError(differences),
 freeRewards:{worlds:freeDiff.length,better:freeDiff.filter(x=>x>0).length,equal:freeDiff.filter(x=>x===0).length,worse:freeDiff.filter(x=>x<0).length},
 reusedLegalTrajectories:reuse.rows.length,replanningWorseThanReuse:reuse.rows.filter(r=>r.replannedMargin<r.reusedPolicyMargin).length,
 maximumReuseAdvantage:Math.max(...reuse.rows.map(r=>r.reusedPolicyMargin-r.replannedMargin)),
 workIncrease:{from:2200,to:18000,trajectories:extraWork.length,changedTrajectories:changedWork.length},
 checkedTransitions:futures.checkedTransitions,
 productionChangedInThisInvestigation:false,
 mcts:{atomic:'StopA is an edge and one tree-depth increment; uniform random rollout samples it.',macro:'Small choices, including StopA, are packed into paths until whole-action/chance boundaries.',rules:'StopA removes current pending effect. Only EndTurn consumes the dice turn. No per-edge discount in UCT backpropagation.',scope:'The previous free-reward filter applies to production legacy useful(), not the historical frozen UCT artifacts using legal().'},
};
writeFileSync(`${root}/findings.json`,JSON.stringify(facts,null,2));
let page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>资源整备：搜索断点排查</title><style>body{font:16px/1.7 system-ui;max-width:1280px;margin:36px auto;padding:0 22px;background:#0c1424;color:#e6eefc}h1,h2{line-height:1.35}h1{font-size:34px}h2{margin-top:36px}a{color:#81c8ff}.callout{padding:16px 22px;border:1px solid #46688b;border-radius:12px;background:#14253d}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:7px 9px;border-bottom:1px solid #344862;text-align:right;white-space:nowrap}td:first-child,th:first-child{text-align:left}details{padding:9px;border-bottom:1px solid #344862}summary{cursor:pointer}code{color:#a9dfcf}pre{white-space:pre-wrap;font-size:13px}.muted{color:#acbdd5}</style><h1>资源整备：搜索在哪里选错</h1><p class="muted">原第10局 · 种子38004 · 第2轮第4个全局骰子行动（己方第5动） · 原存档步骤88。此页是单个公共局面的因果诊断，不是64局独立对战，也不是新版胜率报告。</p><div class="callout"><b>结论：派人方案进入了比较，但续弈策略会在资源变化后换成更差的可行路线；同一落点的完整行动链也会被启发式过早剪掉。</b><p>原子MCTS将“跳过”当树边，并没有多扣一整动或按树深折扣得分。保留确定无损奖励的放弃分支、随机放弃免费奖励，是可以消除的搜索负担；它与本页观察到的续弈不稳应分别处理。</p></div>`;
page+=`<h2>1. 直接派家臣没有被整体漏掉</h2><p>整备前已有5铁、3珠、7钱、1纹。黑骰右侧→黑色领地行→家臣入城是合法完整行动。诊断重跑中，30个合法落点均有候选参与终局比较；剩余1个首动作是兑换。旧版标准档重现了“白骰右侧→井→跳过”。它在${normal.worlds}个完整配对未来下，仅比“黑领地行入城＋晋升原家臣到大名”高${(-mean(differences)).toFixed(2)}分，配对标准误${standardError(differences).toFixed(2)}分，优势未被可靠区分。</p>`;
page+=table(['版本/难度','完整未来数','合法首动作/生成/保留/比较','最终根动作','预测分差'],[before,after].flatMap(run=>run.traces.map(t=>[run.run+'/'+t.difficulty,t.worlds,[t.legalRoots,t.generatedRoots,t.retainedRoots,t.comparedRoots].join('/'),JSON.stringify(t.action),t.trials.find(p=>p.chosen).mean.toFixed(2)])));
page+='<p>上述预测分差均为己方P1总分减对方P0总分；负值表示落后。前后版本的续弈策略不同、采样数也不同，不能把这张表当成修复后提升的对战证据。</p>';
page+=`<h2>2. 真正不稳的是后续路线</h2><p>固定64个相同未来随机情景，分别执行“井→跳过”和“井→领完3项免费奖励”。领完后没有多花骰子或费用，铁、珍珠、纹各多1。但重新运行旧续弈策略后，${facts.freeRewards.worse}次预测更差、${facts.freeRewards.better}次更好、${facts.freeRewards.equal}次相同。</p><p>进一步将少资源分支的后续动作原样搬到多资源局面，<b>64次全部可合法执行</b>。其中${facts.replanningWorseThanReuse}次比重新规划更好，最大差${facts.maximumReuseAdvantage}分。这是“可用路线仍在，但续弈换差了”的直接证据。原样搬运同时固定了双方的动作，并非真实对手的最优回应；此实验说明模拟策略的局限，不证明免费奖励在真实最优对弈中会降低价值。</p>`;
page+='<p>以下预先固定情景25展示实际C++终局计分，两个座位都完整列出：</p>';
const witnessRows=[];
for(const id of ['well-skip','well-claim']){const r=base.find(r=>r.world===25&&r.plan===id);r.scores.forEach((s,p)=>witnessRows.push([id,p,...s,r.totals[p],r.margin]));}
const reused=reuse.rows.find(r=>r.world===25);reused.score.forEach((s,p)=>witnessRows.push(['多资源＋复用原路线',p,...s,s.reduce((a,b)=>a+b,0),reused.reusedPolicyMargin]));
page+=table(['路线','座位',...labels,'总分','P1−P0'],witnessRows);
page+='<h2>3. 同一落点的好续接仍可能被剪掉</h2><p>黑骰右侧→黑领地行，在三个生成情景中，标准宽度128每次只完成留下1条链，进阶宽度192每次只完成留下2条链。标准版的“入城＋原家臣晋升大名”未进入进阶版的完成集合；进阶版改留下“入城＋另一家臣晋升一层”。因此仅覆盖相同骰子落点，不能保证覆盖不同的资源、支付、晋升组合。</p>';
page+=table(['难度','生成情景','目标落点完成链数','输出候选链数','晋升大名链进入终局比较'],before.traces.flatMap(t=>t.finished.map((r,i)=>[t.difficulty,i,r.length,t.generated[i].filter(target).length,t.trials.some(p=>target(p)&&p.path.some(a=>a.type==='climb'&&a.room==='daimyo'))?'是':'否'])));
page+='<h2>4. 增加节点上限没有改变这批续弈</h2><p>只将每段续弈节点上限从2,200提高到18,000，宽度仍为16。前10个相同情景×6条方案共60条轨迹，动作、实际节点数和终局分数全部相同。该上限在此样本中未触发；直接延长时间或提高这个上限，没有修正单条启发式续弈。</p>';
page+='<h2>5. 六条方案的配对比较</h2><p>下面统一使用旧标准档续弈（宽度16、上限2200），每条方案均跑同一64个未来。简单“入城就停”预测并不优于井拿钱；不能据此增加强制派人的特判。不同完整连锁的区别更大，规划质量应通过终局收益检验。</p>';
page+=table(['方案','未来数','己方均分','对方均分','平均P1−P0','相对井跳过','配对标准误'],summary.summaries.filter(r=>r.mode==='production').map(r=>[r.name,r.worlds,r.meanTotals[1].toFixed(2),r.meanTotals[0].toFixed(2),r.meanMargin.toFixed(2),r.pairedDifference.toFixed(2),r.standardError.toFixed(2)]));
page+='<h2>6. 关于之前的MCTS</h2><p>早期原子UCT用legal(s)为每个小选择建边，StopA也占一条边、一层树深。随机续弈从这些动作中均匀抽样，因此也会随机放弃奖励。回传的是同一终局分差，没有逐边折扣；选择使用真实actor，没有每走一条边就换玩家。C++中StopA只移除当前待结算效果，EndTurn才增加整动计数。宏动作UCT后来把小选择放在一条path里，通常在整动结束或随机揭露时再建立子节点。</p><p>上一轮剪枝已接入网页旧AI的useful()，冻结UCT实验仍调用legal()，尚未同步。冻结历史结果应保留；若继续MCTS，应新建版本，将确定无损的免费收益先做支配剪枝，并合并可交换的结算步骤。支付、溢出及有副作用的选择继续搜索。</p>';
page+='<h2>下一项实验建议</h2><p>先统一搜索对确定无损奖励的处理，再单独实验续弈保留多条完整行动的能力。以这组固定公共局面验证动作链覆盖和资源增加后的路线稳定性，再做固定5秒、交换座位的10局对战。此次排查只增添独立诊断代码，未修改线上搜索或冻结实验。</p>';
page+='<h2>所有未来情景的逐项终局分与回放</h2><p>所有444条反事实模拟都由C++完整运行至终局，并用另一C++实例重放核对，共62,282次转移。另存64条完全合法的复用路线。<a href="counterfactuals.json.gz">全部采样起始快照、动作与得分</a> · <a href="policy-reuse.json">64条复用路线及得分</a> · <a href="before-traces.json">旧版全部候选及每次模拟的14项计分</a> · <a href="after-traces.json">当前版诊断</a>。采样起始状态包含独立未来rng与牌堆；回放从该快照开始，不能只用原始seed重建。</p>';
for(const cost of futures.costs){page+=`<details><summary>${cost.id}：${cost.worlds}情景×6方案，全部逐项得分</summary>`;page+=table(['未来情景','方案','座位',...labels,'总分','P1−P0'],futures.results.filter(r=>r.mode===cost.id).flatMap(r=>r.scores.map((s,p)=>[r.world,r.plan,p,...s,r.totals[p],r.margin])));page+='</details>';}
page+='<details><summary>64条资源更多、复用原路线的完整逐项得分</summary>'+table(['未来情景','座位',...labels,'总分','P1−P0'],reuse.rows.flatMap(r=>r.score.map((s,p)=>[r.world,p,...s,s.reduce((a,b)=>a+b,0),r.reusedPolicyMargin])))+'</details>';
page+='<h2>原10局终局明细与完整存档</h2><p>原先10局均保留，以下为真实原存档分数。此次没有新跑10局强度对战。</p>';
const archived=[];for(let n=1;n<=10;n++){const g=JSON.parse(readFileSync(`audits/strategy-normal-38000-4c26c6de08ed/games/game-${n}.json`));g.breakdown.forEach((r,p)=>archived.push([n,g.seed,p,...labels.map(x=>r[x]),g.scores[p]]));}
page+=table(['局','种子','座位',...labels,'总分'],archived)+'<ul>'+Array.from({length:10},(_,i)=>`<li><a href="../../audits/strategy-normal-38000-4c26c6de08ed/replays/game-${i+1}.json">原第${i+1}局完整可加载存档</a></li>`).join('')+'</ul>';
page+='<p class="muted">诊断插桩经固定工作量时钟核对：前后两个版本均与各自原版动作、节点数、耗时和时钟调用一致。真实时钟诊断仍有插桩开销，采样数量不保证复现原历史运行的21个未来。未生成截图，未启动训练。</p></html>';
writeFileSync(`${root}/index.html`,page);console.log(JSON.stringify(facts,null,2));
