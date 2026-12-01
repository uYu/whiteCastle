import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/opening-resources-20261114');
const data=JSON.parse(readFileSync(join(root,'analysis.json'),'utf8')),probe=JSON.parse(readFileSync(join(root,'probe-summary.json'),'utf8'));
assert.equal(probe.cases.length,8);assert.equal(probe.worldCount,128);
const core=await instantiateCore(readFileSync(join(root,'probe/probe.wasm')));
const base:Game=structuredClone(JSON.parse(readFileSync(join(root,'fixtures.json'),'utf8'))[0].state);
base.round=1;base.phase='turn';base.turn=0;base.pending=[];
const p=base.players[base.actor];Object.assign(p,{food:0,iron:0,pearl:0,coin:0,seal:0,point:0,influence:0,turns:0,courtiers:[],warriors:[],gardeners:[],lanterns:[]});
function measure(state:Game){const r=core.run(state,26).reader;assert.equal(r.n(),1);const out=Array.from({length:2},()=>({scores:Array.from({length:7},()=>r.n()),value:r.n()}));assert.equal(r.index,r.values.length);return out[state.actor];}
const make=(change:(s:Game)=>void)=>{const s=structuredClone(base);change(s);return measure(s);};
const food2=make(s=>s.players[s.actor].food=2),food3=make(s=>s.players[s.actor].food=3);
const gate=make(s=>s.players[s.actor].courtiers=[{floor:0,room:'gate'}]);
const first=make(s=>s.players[s.actor].courtiers=[{floor:1,room:'room0'}]);
const zero=measure(base);
const numeric={scope:'Controlled scalar valuation probes. No paid action, card, lantern, warrior synergy or opponent change. These are evaluation inputs, not claimed legal action chains.',food2,food3,gate,first,zero,food2to3:food3.value-food2.value,gateToFirst:first.value-gate.value};
assert.ok(Math.abs(numeric.food2to3-1.7956)<1e-8);assert.ok(Math.abs(numeric.gateToFirst-1.6)<1e-8);
writeFileSync(join(root,'valuation-units.json'),JSON.stringify(numeric,null,2)+'\n');
const esc=(x:any)=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const n=(x:number)=>Number.isInteger(x)?String(x):x.toFixed(2);
const table=(heads:any[],rows:any[][])=>'<div class="scroll"><table><thead><tr>'+heads.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const summary=data.summary.new,decisions=summary.openingDecisions;
const cases=probe.cases.map((c:any)=>{const deploy=c.comparisons.filter((d:any)=>d.category==='人物推进');return {...c,best:deploy.sort((a:any,b:any)=>b.terminalAdvantage-a.terminalAdvantage)[0]};});
const better=cases.filter((c:any)=>c.best.terminalAdvantage>0).length;
let page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>首轮拿资源偏多：估值与完整行动链排查</title><style>body{font:15px/1.8 system-ui,"PingFang SC";max-width:1280px;margin:32px auto;padding:0 22px;background:#f7f6f1;color:#203d38}h1{font-size:28px}h2{font-size:20px;margin-top:32px}.card{padding:18px;background:#fffef9;border:1px solid #d8e2d3;border-radius:12px;margin:18px 0}.muted{color:#687d70;font-size:13px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px}th,td{padding:8px;border-bottom:1px solid #d9e2d6;text-align:right;white-space:nowrap}th{background:#eaf0e4}td:first-child,th:first-child{text-align:left}a,summary{color:#176e5c}summary{cursor:pointer}pre{white-space:pre-wrap;font-size:12px}</style>
<h1>首轮拿资源偏多：估值与完整行动链排查</h1>
<div class="card"><b>用户的怀疑有依据：当前静态估值确实可能把一个资源的增量看得与一次家臣晋升接近，甚至更高。</b><p>粮／铁从2到3，静态估值增加 ${n(numeric.food2to3)}；家臣从门口到一层，单看家臣本身增加 ${n(numeric.gateToFirst)}，尚未扣费用、也未加取卡／灯笼／武士联动。这证明了估值尺度上的机制，不能单独证明某条完整资源行动一定选错。</p></div>
<p>本次重放最近“最优版 vs 昨日版、二轮选牌、10秒”实验预先指定的10局：${data.sampleGameIds.join('、')}。两份冻结C++核心核验 ${data.transitionChecks} 次真实状态转移及全部七项终局计分；逐局回放已复制到本目录。没有新开完整对战、修改正式AI或生成截图。</p>
<p class="muted">版本边界：正式页面src/game/ai.worker.ts仍加载默认C++束搜索核心，标准／进阶为5／8秒；以下实战统计来自最近归档的10秒MCTS候选，不冒称正式页面的新鲜自弈。两者使用相同的资源／人物静态估值公式。归档MCTS首轮在第二轮末截断，默认束搜索的外层则模拟到真实终局；静态估值在两者的候选生成和续弈里都会生效。</p>
<h2>1. 问题主要集中在第一动</h2>`;
page+=table(['版本','首轮仅资源','首轮人物推进','第一动仅资源','第二动仅资源','第三动仅资源'],['new','old'].map(w=>{const s=data.summary[w];return [s.label,s.byRound[0].resource+'/30',s.byRound[0].personnel+'/30',...s.openingByOwnTurn.map((t:any)=>t.resource+'/10')];}));
page+='<p>“仅资源”按整条骰子行动分类：排除派人、晋升、直接分、影响力、取卡、灯笼和大名奖励。最优版首轮8/30（26.7%），第一动5/10；无人物推进为11/30，另3次有其他进展。8条资源链在实际走到的小选择上都没有放弃明确合法的派人选项；这不排除换一个骰子／点位即可派人。</p>';
page+=table(['轮次','最优版仅资源','最优版人物推进','昨日版仅资源','昨日版人物推进'],[0,1,2].map(i=>[i+1,data.summary.new.byRound[i].resource+'/30',data.summary.new.byRound[i].personnel+'/30',data.summary.old.byRound[i].resource+'/30',data.summary.old.byRound[i].personnel+'/30']));
page+='<h2>2. 为什么一份资源会显得这么值</h2><p>C++静态估值＝当前按终局规则结算的分数＋资源、钱／印章、人物、灯笼与庭园的未来潜力。首轮以及第三轮尚有三动时，潜力项的折扣系数都为1。剩余资源按终局规则先算一遍，再加一遍估算的用途价值，容易在3／7资源门槛处形成较大的短期吸引力。</p>';
page+=table(['隔离比较','实际分变化','额外潜力变化','静态估值变化'],[['粮／铁2→3','+1','+0.7956','+1.7956'],['门口家臣→一层（不含费用与其他收益）','+2','−0.4','+1.6']]);
page+='<p>粮／铁第3个的潜力＝1.3×0.85×0.72＝0.7956。家臣分从1到3，而人物潜力从1.6到1.2。花掉资源晋升时又会失去其潜力估值；如果同时跌过剩余资源计分门槛，还会再失去一档“当前终局分”。家臣的取卡、灯笼及武士联动虽有处理，但仍依赖启发式和后续路线，不能保证足以抵消资源端的即时估值。</p><p>这组数由C++诊断接口直接测得，完整输入范围见 <a href="valuation-units.json">valuation-units.json</a>，不是另写TS规则裁判。</p>';
page+='<h2>3. 只多搜首动作解决不了这个问题</h2>';
page+=`<p>最优版30次首轮搜索全部访问每个合法首动作，累计完成 ${decisions.reduce((s:number,d:any)=>s+d.iterations,0).toLocaleString()} 次模拟；其中真实终局计分返回为0，全部用第二轮末进入第三轮时的静态估值作为结果。没有漏掉骰子／点位首动作，不代表每个资源分配、支付、取卡和晋升组合都有足够比较。</p>`;
page+='<p>候选生成与默认续弈仍按静态估值剪枝和选一条完整行动链。资源的估值偏高可能同时影响“留下哪些链”和“模拟未来走哪条链”。把首轮MCTS延长到终局可移除截断叶子的潜力分，但未来模拟本身仍使用同一估值，不能指望只延长视野就完全解决。</p><p class="muted">另一个日志解释限制：根日志按首动作合并访问数，最终选择按单条完整链访问数。两者排名不一致是实现的当前设计；本报告未把它当作已经证实的错误。</p>';
page+='<h2>4. 八个原资源局面：相同未来下对照派人备选</h2>';
page+=`<p>固定上述8个局面，各用共享5秒预算重新搜索一次，从已有访问链中按访问数选两条派人备选。随后冻结候选，为每条链使用128个相同的未来情景，保持旧续弈策略，先记录第二轮末估值，再继续到真实终局。${better}/8个局面至少有一条抽取的派人备选终局平均分差更好，${8-better}/8个局面原资源链仍更好。这里只比较有限候选，不证明最优动作，也不是新版胜率。</p>`;
page+=table(['原局/步骤','5秒重新选择','最佳派人：二轮末优势','最佳派人：终局优势','终局差值约95%区间','128情景中派人更好'],cases.map((c:any)=>[c.game+'/'+c.step,c.selectedCategory,n(c.best.horizonAdvantage),n(c.best.terminalAdvantage),c.best.pairedCI95.map(n).join(' ～ '),c.best.worldsBetter+'/128']));
page+='<p class="muted">正数表示派人备选优于原存档资源链；双方同时沿旧策略续弈，估计受续弈局限影响。区间按128个共同情景的配对差值计算，仅反映给定候选与策略下的采样波动；未校正多重比较。表中“最佳”由结果挑选，不能当成验证集改善。每条未来路径均由C++合法重放到真实终局并核验七项分数。</p>';
page+='<p>具体证据：原第25局第一动，资源链的当前静态估值18.54，派人备选2只有16.39；但固定128个共同未来后，派人备选2在终局双方分差上平均好8.21分。第13、38局也出现“派人当前估值更低、终局续弈更好”。这支持估值与续弈有偏差，但旧策略续弈仍不能代替双方最优对弈。</p>';
for(const c of cases){const actor=data.games.find((g:any)=>g.game===c.game).newSeat;
 page+=`<details><summary>原第${c.game}局，步骤${c.step}：全部候选及逐项得分均值</summary>`;
 page+=table(['候选','分类','当前C++估值','二轮末预测分差','终局实际分差'],c.trials.map((t:any)=>[t.name,t.category,n(t.staticValues[actor].value),n(t.horizonMean),n(t.terminalMean)]));
 const full=JSON.parse(readFileSync(join(root,'counterfactuals',`game-${c.game}-step-${c.step}.json`),'utf8'));
 const rows=full.trials.flatMap((t:any)=>[0,1].map(p=>{const meanScores=labels.map((_:string,i:number)=>t.worlds.reduce((s:number,w:any)=>s+w.scores[p][i],0)/t.worlds.length);return [t.name,p,...meanScores.map(n),n(meanScores.reduce((s:number,x:number)=>s+x,0))];}));
 page+=table(['候选','座位',...labels,'总分均值'],rows);
 page+=`<p><a href="counterfactuals/game-${c.game}-step-${c.step}.json">全部128个情景：每条七项计分、采样初态与可重放动作</a></p></details>`;
}
page+='<h2>5. 固定十局：每局双方七项得分与完整回放</h2>';
page+='<div class="scroll"><table><tr><th>原局/种子</th><th>版本/座位</th>'+labels.map(l=>'<th>'+l+'</th>').join('')+'<th>总分</th><th>完整回放</th></tr>';
for(const g of data.games)for(const p of [0,1])page+='<tr>'+[g.game+'/'+g.seed,(p===g.newSeat?'最优版':'昨日版')+'/'+p,...g.scores[p],g.totals[p]].map(x=>'<td>'+esc(x)+'</td>').join('')+`<td><a href="${g.replay}">JSON存档</a></td></tr>`;
page+='</table></div><h2>6. 全部首轮完整行动链</h2>';
for(const g of data.games){page+=`<details><summary>原第${g.game}局 · 种子${g.seed}</summary>`+table(['版本','自身第几动','分类','粮/铁/珠/钱/印净变','完整动作'],g.macros.filter((m:any)=>m.round===1).map((m:any)=>[m.controller==='new'?'最优版':'昨日版',m.ownTurn,m.category,m.end.res.map((x:number,i:number)=>x-m.start.res[i]).join('/'),m.actions.map((x:any)=>x.label).join(' → ')]))+'</details>';}
page+='<h2>后续最值得验证的改法</h2><p>优先让候选生成及续弈保留更多不同的完整合法行动链，以共同未来比较到终局的收益，并校准截断叶子的潜力估值。尤其要验证：资源必须在剩余行动里可转化，才能获得相应潜力；不要在当前终局剩余资源分与未来消费价值之间重复奖励。该改法应对所有资源和路线统一生效，不加首轮强制派人或某职业加分特判。</p><p>先固定这8个反例组及其资源对照检查排序稳定性，再做双方每整动5秒、5个新种子换座共10局的独立对战，交付全部七项计分与回放。本轮仅完成调查与隔离诊断，尚未据此修改正式AI。</p><p class="muted">机器统计：<a href="analysis.json">十局重放</a> · <a href="probe-summary.json">固定未来对照</a> · <a href="probe/manifest.json">诊断构建来源</a> · <a href="probe/oracle.json">同工作量观察等价核验</a>。</p></html>';
writeFileSync(join(root,'index.html'),page);
console.log(JSON.stringify({report:join(root,'index.html'),numeric:{food:numeric.food2to3,courtier:numeric.gateToFirst},cases:cases.map((c:any)=>({game:c.game,step:c.step,advantage:c.best.terminalAdvantage,ci:c.best.pairedCI95})),better},null,2));
