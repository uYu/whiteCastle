// Reporting only: no new games, searches, model training, or screenshots.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import type {Game} from '../src/game/types.ts';

const root=resolve(process.argv[2]??'outputs/mcts-draft-r1-vs-r2-20261113-10s');
const status=JSON.parse(readFileSync(join(root,'match/status.json'),'utf8')),protocol=status.protocol;
assert.equal(status.status,'complete');assert.equal(status.completed,50);
const bytes=readFileSync(join(root,'match/cores/new.wasm'));
assert.equal(createHash('sha256').update(bytes).digest('hex'),protocol.builds.find((b:any)=>b.name==='new').wasmSha256);
const core=await instantiateCore(bytes),other=await instantiateCore(readFileSync(join(root,'match/cores/old.wasm')));
const db=new DatabaseSync(join(root,'match/run.sqlite3'),{readOnly:true});
const rows=db.prepare('SELECT payload FROM games ORDER BY game').all(),attempts=db.prepare('SELECT game,attempt,error FROM attempts').all();db.close();assert.equal(rows.length,50);
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const names={new:'一轮版',old:'二轮版'},mean=(a:number[])=>a.reduce((s,x)=>s+x,0)/a.length;
function snapshot(s:Game,p:number){const x=s.players[p];return {resources:[x.food,x.iron,x.pearl,x.coin,x.seal],pieces:[x.courtiers.length,x.warriors.length,x.gardeners.length],
 floors:x.courtiers.reduce((a,c)=>a+c.floor,0),point:x.point,influence:x.influence,lanterns:x.lanterns.length,card:x.card.id,favors:s.daimyo.taken.filter(v=>v===p).length};}
const games:any[]=[];
for(const row of rows){
 const saved=JSON.parse(inflateSync(row.payload as Uint8Array).toString());let state=newGame(saved.replay.config),macro:any=null;const macros:any[]=[],drafts:any[]=[],roundEnds:any[]=[];
 for(const action of saved.replay.actions){
  if(!macro&&state.phase==='turn')macro={actor:state.actor,round:state.round,turn:state.turn,start:snapshot(state,state.actor),gains:[0,0,0,0,0]};
  if(action.type==='draft')drafts.push({actor:state.actor,controller:state.actor===saved.newSeat?'new':'old',text:formatAction(state,action).label});
  const before=macro?snapshot(state,macro.actor):null,next=core.advance(state,action);
  assert.deepEqual(other.advance(state,action),next,'Frozen cores must agree on every archived transition');
  if(macro){const end=snapshot(next,macro.actor);macro.gains=macro.gains.map((x:number,i:number)=>x+Math.max(0,end.resources[i]-before!.resources[i]));
   if(next.turn!==macro.turn||next.round!==macro.round||next.phase==='round'||next.phase==='over'){
    const start=macro.start;
    const personnel=end.pieces.some((x,i)=>x>start.pieces[i])||end.floors>start.floors;
    const engine=end.point>start.point||end.influence>start.influence||end.lanterns>start.lanterns||end.card!==start.card||end.favors>start.favors;
    macros.push({round:macro.round,turn:macro.turn,actor:macro.actor,controller:macro.actor===saved.newSeat?'new':'old',personnel,pureResource:!personnel&&!engine&&macro.gains.some((x:number)=>x>0),start,end});macro=null;
   }
  }
  if(next.round!==state.round)roundEnds.push({round:state.round,players:[snapshot(next,0),snapshot(next,1)]});
  state=next;
 }
 assert.equal(state.phase,'over');assert.equal(macros.length,18);assert.equal(drafts.length,2);
 const scores=core.scores(state);assert.deepEqual(scores,saved.scores);assert.deepEqual(other.scores(state),scores);
 const totals=scores.map(s=>s.reduce((a,b)=>a+b,0));assert.deepEqual(totals,saved.totals);
 assert.ok(saved.decisions.every((d:any)=>d.budgetMs===10000));assert.ok(saved.macros.every((m:any)=>m.budgetMs===10000));
 for(const d of saved.decisions){const setup=d.round===1&&d.turn===0&&!d.inDiceAction;
  assert.equal(d.trace.horizon.endRound,setup?(d.controller==='new'?1:2):d.round===1?2:0);assert.equal(d.trace.horizon.pendingCutoffs,0);}
 games.push({game:saved.game,seed:saved.seed,newSeat:saved.newSeat,scores,totals,winnerController:saved.winnerController,margin:totals[saved.newSeat]-totals[1-saved.newSeat],drafts,macros,roundEnds,
  finalPlayers:[snapshot(state,0),snapshot(state,1)],durationMs:saved.durationMs,maxMacroCoreMs:saved.maximumMacroCoreMs,budgetWarnings:saved.budgetWarnings,
  draftSearch:saved.decisions.filter((d:any)=>d.phase==='draft').map((d:any)=>({controller:d.controller,iterations:d.iterations,elapsedMs:d.elapsedMs})),replaySource:'match/run.sqlite3',replayGame:saved.game});
}
const seedMeans=Array.from({length:25},(_,i)=>mean(games.slice(i*2,i*2+2).map(g=>g.margin))),center=mean(seedMeans),sem=Math.sqrt(seedMeans.reduce((s,x)=>s+(x-center)**2,0)/24/25);
const controllers=Object.fromEntries(['new','old'].map(w=>{
 const seat=(g:any)=>w==='new'?g.newSeat:1-g.newSeat,ms=games.flatMap(g=>g.macros.filter((m:any)=>m.controller===w));
 return [w,{name:names[w as keyof typeof names],wins:games.filter(g=>g.winnerController===w).length,meanTotal:mean(games.map(g=>g.totals[seat(g)])),meanScores:labels.map((_,i)=>mean(games.map(g=>g.scores[seat(g)][i]))),
  meanDraftIterations:mean(games.flatMap(g=>g.draftSearch.filter((d:any)=>d.controller===w).map((d:any)=>d.iterations))),
  byRound:[1,2,3].map(round=>{const m=ms.filter((m:any)=>m.round===round);return {round,actions:m.length,personnel:m.filter((m:any)=>m.personnel).length,pureResource:m.filter((m:any)=>m.pureResource).length};}),
  meanFinalPieces:[0,1,2].map(i=>mean(games.map(g=>g.finalPlayers[seat(g)].pieces[i])))}];
}));
const output={generatedAt:new Date().toISOString(),finishedAt:status.finishedAt,status:status.status,games:50,wins:status.wins,controllers,
 meanMarginOneMinusTwo:mean(games.map(g=>g.margin)),seedPairedCI95:[center-2.0639*sem,center+2.0639*sem],ciMethod:'25 independent seed pairs, each averaging both swapped seats; Student t interval, df=24',
 ties:games.filter(g=>g.margin===0).length,byOneSeat:[0,1].map(seat=>{const subset=games.filter(g=>g.newSeat===seat);return {seat,draftOrder:seat===1?'先选牌（3 选 1），后行动':'后选牌（2 选 1），先行动',oneWins:subset.filter(g=>g.winnerController==='new').length,twoWins:subset.filter(g=>g.winnerController==='old').length,meanMarginOneMinusTwo:mean(subset.map(g=>g.margin))};}),
 attempts,budgetWarnings:games.flatMap(g=>g.budgetWarnings).length,maxMacroCoreMs:Math.max(...games.map(g=>g.maxMacroCoreMs)),meanGameSeconds:mean(games.map(g=>g.durationMs/1000)),
 sampleGameIds:[1,2,13,14,25,26,37,38,49,50],sampleMethod:'Five evenly spaced seed pairs, both seats; fixed without looking at results',replayedGames:50,records:games};
assert.deepEqual(output.wins,{new:controllers.new.wins,old:controllers.old.wins});
writeFileSync(join(root,'analysis.json'),JSON.stringify(output,null,2));
const esc=(x:any)=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),n=(x:number)=>x.toFixed(2);
function table(records:any[]){return `<div class="scroll"><table><tr><th>局 / 种子</th><th>版本 / 座位</th>${labels.map(x=>'<th>'+x+'</th>').join('')}<th>总分</th><th>起始卡</th><th>回放</th></tr>`+records.flatMap(g=>['new','old'].map(w=>{const p=w==='new'?g.newSeat:1-g.newSeat;return `<tr><td>${g.game} / ${g.seed}</td><td>${names[w as keyof typeof names]} / ${p}</td>${g.scores[p].map((x:number)=>'<td>'+x+'</td>').join('')}<td><b>${g.totals[p]}</b></td><td>${esc(g.drafts.find((d:any)=>d.controller===w).text)}</td><td><button onclick="download(${g.game})">存档</button></td></tr>`;})).join('')+'</table></div>';}
const t=new Date(status.finishedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
let page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>一轮版 vs 二轮版 · 50 局结果</title><style>body{font:14px/1.7 "PingFang SC",system-ui,sans-serif;background:#f5f5f0;color:#233e3b;max-width:1250px;margin:28px auto;padding:0 22px}h1{font-size:26px}h2{font-size:19px;margin-top:28px}h3{font-size:15px}p{line-height:1.8}.muted{font-size:12px;color:#7c8874}.card{background:#fffefa;border:1px solid #dfe7d9;border-radius:12px;padding:16px;margin:18px 0}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px}td,th{padding:9px;border-bottom:1px solid #dfe7da;text-align:right;white-space:nowrap}th{background:#eef3e8;color:#708167}td:first-child,th:first-child{text-align:left}a,button,summary{color:#147d6b}button{border:1px solid #d8e2d2;border-radius:5px;background:#f0f6eb;cursor:pointer;padding:3px 8px}summary{cursor:pointer;margin:18px 0}</style>
<p class="muted"><a href="index.html">返回监控</a> · 完成于 ${t}</p><h1>二轮版 29 : 21 一轮版</h1><p>50 局 · 双方全程每完整行动共享 10 秒 · 25 个新种子换座 · 只改变选牌及初始资源连锁的搜索终点，选牌之后骰子策略相同。</p>
<div class="card"><b>本轮二轮版占优，可优先作为下一步候选；50 局还不足以确认稳定优势。</b><p>二轮版均分 60.36，一轮版 56.50，平均领先 3.86。按种子换座配对的约 95% 区间为二轮版领先 [${n(-output.seedPairedCI95[1])}, ${n(-output.seedPairedCI95[0])}] 分，仍包含零。两边没有同分局。</p><p>二轮版家臣多 3.14 分、武士多 3.66 分；一轮版园丁多 2.84 分。较长的选牌视野在本样本中与更多家臣、武士得分相伴，但不能仅凭这些均值证明具体因果。</p><p>建议下一步保留二轮版作为候选，单独拆查初始资源分配。当前实验同时改变了选哪张起始牌和怎样分配初始资源，尚未把两者的作用拆开。本报告没有自动启动新实验或修改正式 AI。</p></div>
<div class="scroll"><table><tr><th>指标</th><th>一轮版</th><th>二轮版</th></tr><tr><td>胜负</td><td>21 胜 29 负</td><td>29 胜 21 负</td></tr><tr><td>胜率</td><td>42%</td><td>58%</td></tr><tr><td>平均总分</td><td>56.50</td><td>60.36</td></tr><tr><td>每次选牌平均完成模拟数</td><td>${n(controllers.new.meanDraftIterations)}</td><td>${n(controllers.old.meanDraftIterations)}</td></tr></table></div><p class="muted">一轮版同样 10 秒内模拟约为二轮版的 ${(controllers.new.meanDraftIterations/controllers.old.meanDraftIterations).toFixed(2)} 倍，仍未赢下本次对战。更多短模拟不能替代较长视野对后续资源利用的判断。</p>
<h2>七项得分均值</h2><div class="scroll"><table><tr><th>计分项</th><th>一轮版</th><th>二轮版</th><th>二轮版 − 一轮版</th></tr>`;
for(let i=0;i<7;i++){const a=controllers.new.meanScores[i],b=controllers.old.meanScores[i];page+=`<tr><td>${labels[i]}</td><td>${n(a)}</td><td>${n(b)}</td><td>${b-a>0?'+':''}${n(b-a)}</td></tr>`;}
page+='</table></div><h2>交换座位后的表现</h2><div class="scroll"><table><tr><th>一轮版座位</th><th>一轮版选牌顺序</th><th>一轮版 : 二轮版</th><th>二轮版均分优势</th></tr>';
for(const s of output.byOneSeat)page+=`<tr><td>${s.seat}</td><td>${s.draftOrder}</td><td>${s.oneWins} : ${s.twoWins}</td><td>${n(-s.meanMarginOneMinusTwo)}</td></tr>`;
page+='</table></div><h2>逐轮完整行动：人物推进与仅拿资源</h2><p class="muted">每组每轮 150 个整动。人物推进包含新增人物与家臣晋升；仅拿资源排除人物、直接分、影响力、新灯笼、新卡片和大名奖励的进展。这里只描述真实对战轨迹，不据此判定某个资源行动是否合理。</p><div class="scroll"><table><tr><th>轮次</th><th>一轮版人物推进</th><th>二轮版人物推进</th><th>一轮版仅拿资源</th><th>二轮版仅拿资源</th></tr>';
for(let i=0;i<3;i++){const a=controllers.new.byRound[i],b=controllers.old.byRound[i];page+=`<tr><td>${i+1}</td><td>${a.personnel}/150</td><td>${b.personnel}/150</td><td>${a.pureResource}/150</td><td>${b.pureResource}/150</td></tr>`;}
page+='</table></div><h2>固定采样 10 局 · 每局完整七项计分</h2><p class="muted">等距选择 5 对种子（每对交换座位），不按高低分挑选。全部 50 局的计分表与回放也保留在下方。</p>'+table(games.filter(g=>output.sampleGameIds.includes(g.game)));
page+='<details><summary>展开全部 50 局计分与回放</summary>'+table(games)+'</details>';
page+=`<div class="card">50/50 局完成；失败与重试 ${attempts.length}；预算超限 ${output.budgetWarnings}；最长完整行动 ${(output.maxMacroCoreMs/1000).toFixed(3)} 秒。平均每局 ${(output.meanGameSeconds/60).toFixed(2)} 分钟。全部 50 局已由两份冻结 C++ 核心重放、核对每一步及七类计分。<p class="muted">机器统计：<a href="analysis.json">analysis.json</a>；全部原始回放和决策信息仍在 match/run.sqlite3。没有新增对局、训练或截图。</p></div>
<script>let archive;async function download(game){try{archive??=await fetch('match/status.json').then(r=>r.json());const g=archive.games.find(g=>g.game===game);const url=URL.createObjectURL(new Blob([JSON.stringify(g.replay,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='draft-r1-vs-r2-game-'+game+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){alert('读取存档失败：'+e);}}</script></html>`;
writeFileSync(join(root,'analysis.html'),page);
console.log(JSON.stringify({...output,records:undefined},null,2));
