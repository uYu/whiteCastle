import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
const root=resolve(process.argv[2]),status=JSON.parse(readFileSync(join(root,'match/status.json'),'utf8')),protocol=status.protocol;
const db=new DatabaseSync(join(root,'match/run.sqlite3'),{readOnly:true});
const games=db.prepare('SELECT payload FROM games ORDER BY game').all().map(r=>JSON.parse(inflateSync(r.payload as Uint8Array).toString())),attempts=db.prepare('SELECT game,attempt,error FROM attempts').all();db.close();
assert.equal(games.length,status.completed);
for(const g of games){assert.equal(g.macros.length,18);assert.equal(g.replay.actions.filter((a:any)=>a.type==='draft').length,2);
 for(const [i,s]of g.scores.entries()){assert.equal(s.length,7);assert.equal(s.reduce((a:number,b:number)=>a+b,0),g.totals[i]);}
 for(const d of g.decisions){assert.equal(d.budgetMs,10000);assert.equal(d.trace.horizon.endRound,d.round===1?2:0);assert.equal(d.trace.horizon.pendingCutoffs,0);}
}
const mean=(a:number[])=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null;
const bySeed=new Map<number,number[]>();for(const g of games){const a=bySeed.get(g.seed)??[];a.push(g.totals[g.newSeat]-g.totals[1-g.newSeat]);bySeed.set(g.seed,a);}
const paired=[...bySeed.values()].filter(a=>a.length===2).map(a=>mean(a)!);
const center=mean(paired),se=paired.length>1?Math.sqrt(paired.reduce((s,x)=>s+(x-center!)**2,0)/(paired.length-1)/paired.length):null;
const roles=Object.fromEntries(['new','old'].map(w=>[w,{name:protocol.shortLabels[w],wins:status.wins[w],
 meanTotal:mean(games.map(g=>g.totals[w==='new'?g.newSeat:1-g.newSeat])),
 meanScores:Array.from({length:7},(_,i)=>mean(games.map(g=>g.scores[w==='new'?g.newSeat:1-g.newSeat][i])))}]));
const output={generatedAt:new Date().toISOString(),status:status.status,planned:50,completed:games.length,roles,pairedSeeds:paired.length,meanMarginNewMinusOld:mean(games.map(g=>g.totals[g.newSeat]-g.totals[1-g.newSeat])),
 seedPairedMeanMargin:center,seedPairedApproxCI95:se==null?null:[center!-2.064*se,center!+2.064*se],sampleGameIds:protocol.sampleGameIds,attempts,
 games:games.map(g=>({game:g.game,seed:g.seed,newSeat:g.newSeat,scores:g.scores,totals:g.totals,winnerController:g.winnerController,maximumMacroCoreMs:g.maximumMacroCoreMs,budgetWarnings:g.budgetWarnings,replaySource:'match/run.sqlite3',replayGame:g.game})),
 builds:protocol.builds,method:protocol.method};
writeFileSync(join(root,'analysis.json'),JSON.stringify(output,null,2));
const f=(n:number|null,d=2)=>n==null?'—':n.toFixed(d),labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
function table(gs:any[]){return '<div class="scroll"><table><tr><th>局 / 种子</th><th>版本 / 座位</th>'+labels.map(x=>'<th>'+x+'</th>').join('')+'<th>总分</th><th>回放</th></tr>'+gs.flatMap(g=>['new','old'].map(w=>{const p=w==='new'?g.newSeat:1-g.newSeat;return `<tr><td>${g.game} / ${g.seed}</td><td>${protocol.shortLabels[w]} / ${p}</td>${g.scores[p].map((n:number)=>'<td>'+n+'</td>').join('')}<td><b>${g.totals[p]}</b></td><td><button onclick="download(${g.game})">下载</button></td></tr>`;})).join('')+'</table></div>';}
let html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>最优版 vs 昨日版 · 对战统计</title><style>body{font:14px/1.8 "PingFang SC",system-ui;max-width:1200px;margin:28px auto;padding:0 22px;background:#f4f5ef;color:#263e3b}a,button{color:#147b67}h1{font-size:26px}h2{font-size:18px;margin-top:26px}.card{background:#fffefa;border:1px solid #dce4d6;border-radius:12px;padding:18px;margin:18px 0}.muted{font-size:12px;color:#788775}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px}th,td{border-bottom:1px solid #dce4d6;text-align:right;padding:8px;white-space:nowrap}th{background:#eaf0e2}th:first-child,td:first-child{text-align:left}button{cursor:pointer;border:1px solid #d8e1d0;border-radius:5px;padding:3px 7px;background:#edf4e9}summary{cursor:pointer}</style>
<p class="muted"><a href="index.html">对战监控</a> · <a href="analysis.json">机器统计</a></p><h1>最优版 ${status.wins.new} : ${status.wins.old} 昨日版</h1><p>双方每整动 10 秒、均二轮选牌；${games.length}/50 局完成。最优版为节点＋估值复用版本，昨日版为昨天冻结的原二轮选牌程序。真实选牌、25 个新种子换座，单进程顺序对战。</p>
<div class="card">平均总分：最优版 <b>${f(roles.new.meanTotal)}</b>，昨日版 <b>${f(roles.old.meanTotal)}</b>；平均分差 <b>${f(output.meanMarginNewMinusOld)}</b>。<p>完整换座种子 ${paired.length} 对；种子均值的近似 95% 区间：${output.seedPairedApproxCI95?.map(x=>f(x)).join(' ～ ')??'数据不足'}。同分按游戏规则的行动顺位判胜。若区间包含零，本批样本不足以确认稳定均分优势。</p></div>
<h2>七项得分均值</h2><div class="scroll"><table><tr><th>计分项</th><th>最优版</th><th>昨日版</th></tr>${labels.map((x,i)=>'<tr><td>'+x+'</td><td>'+f(roles.new.meanScores[i])+'</td><td>'+f(roles.old.meanScores[i])+'</td></tr>').join('')}</table></div>
<h2>固定采样 10 局 · 双方全部七项计分</h2><p class="muted">等距固定采样 5 对换座种子，不按分数挑选；全部 50 局的得分和完整可重放存档均保留。</p>${table(games.filter(g=>protocol.sampleGameIds.includes(g.game)))}
<details><summary>展开全部 ${games.length} 局计分与回放</summary>${table(games)}</details><p class="muted">逐动作状态推进与最终计分由两份冻结 C++ 核心核对；每局完整存档均在比赛结束时用 C++ 重放验证。每局可独立失败重试，记录 ${attempts.length} 次尝试错误。全部原始决策与回放保存在 match/run.sqlite3。</p>
<script>let archive;async function download(id){archive??=await fetch('match/status.json').then(r=>r.json());const g=archive.games.find(g=>g.game===id);const url=URL.createObjectURL(new Blob([JSON.stringify(g.replay,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='optimized-r2-game-'+id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}</script></html>`;
writeFileSync(join(root,'analysis.html'),html);console.log(JSON.stringify({completed:games.length,wins:status.wins,means:[roles.new.meanTotal,roles.old.meanTotal],report:join(root,'analysis.html')}));
