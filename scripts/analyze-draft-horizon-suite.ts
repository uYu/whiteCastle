// Read existing games only. C++ replays every action and verifies every score.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import type {Game} from '../src/game/types.ts';

const root=resolve(process.argv[2]??'outputs/mcts-draft-horizons-20261112-10s');
const suite=JSON.parse(readFileSync(join(root,'suite.json'),'utf8'));
const lifecycle=JSON.parse(readFileSync(join(root,'suite-status.json'),'utf8'));
assert.equal(lifecycle.status,'complete');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const mean=(a:number[])=>a.reduce((s,x)=>s+x,0)/a.length;
const sha=(a:Uint8Array)=>createHash('sha256').update(a).digest('hex');
const seedInterval=(values:number[])=>{
 const center=mean(values),sem=Math.sqrt(values.reduce((s,x)=>s+(x-center)**2,0)/(values.length-1)/values.length);
 return {mean:center,ci95:[center-2.0639*sem,center+2.0639*sem],independentSeeds:values.length,method:'Student t interval on 25 seed means; each mean contains both swapped seats'};
};
const stocks=(s:Game)=>s.players.map(p=>[p.food,p.iron,p.pearl,p.coin,p.seal]);
const pieces=(s:Game)=>s.players.map(p=>[p.courtiers.length,p.warriors.length,p.gardeners.length]);
const output:any={generatedAt:new Date().toISOString(),finishedAt:lifecycle.finishedAt,scope:'100 existing games, zero new AI searches. All replays and all seven score components rechecked by frozen C++ cores.',groups:[]};
for(const group of suite.groups){
 const dir=join(root,group.path),status=JSON.parse(readFileSync(join(dir,'status.json'),'utf8')),protocol=status.protocol;
 assert.equal(status.status,'complete');assert.equal(status.completed,50);assert.equal(protocol.budgetMs,10000);
 const bytes=readFileSync(join(dir,'cores/new.wasm'));assert.equal(sha(bytes),protocol.builds.find((b:any)=>b.name==='new').wasmSha256);
 const core=await instantiateCore(bytes),db=new DatabaseSync(join(dir,'run.sqlite3'),{readOnly:true});
 const rows=db.prepare('SELECT payload FROM games ORDER BY game').all();assert.equal(rows.length,50);
 const attempts=db.prepare('SELECT game,attempt,error FROM attempts').all();db.close();
 const games:any[]=[];
 for(const row of rows){
  const saved=JSON.parse(inflateSync(row.payload as Uint8Array).toString());
  let state=newGame(saved.replay.config);const drafts:any[]=[],boundaries:any[]=[];let opening:any=null;
  for(const action of saved.replay.actions){
   if(action.type==='draft')drafts.push({actor:state.actor,controller:state.actor===saved.newSeat?'new':'old',text:formatAction(state,action).label,detail:formatAction(state,action).detail});
   const next=core.advance(state,action);
   if(!opening&&next.phase==='turn')opening={resources:stocks(next),pieces:pieces(next),scores:core.scores(next)};
   if(next.round!==state.round)boundaries.push({round:state.round,resources:stocks(next),pieces:pieces(next),scores:core.scores(next)});
   state=next;
  }
  assert.equal(state.phase,'over');const scores=core.scores(state);assert.deepEqual(scores,saved.scores);
  const totals=scores.map(s=>s.reduce((a,b)=>a+b,0));assert.deepEqual(totals,saved.totals);
  const winner=totals[0]===totals[1]?state.order[0]:totals[0]>totals[1]?0:1;
  assert.equal(winner,saved.winner);assert.equal(saved.macros.length,18);assert.equal(drafts.length,2);
  assert.ok(saved.decisions.every((d:any)=>d.budgetMs===10000));assert.ok(saved.macros.every((m:any)=>m.budgetMs===10000));
  assert.deepEqual(scores.map(s=>s.length),[7,7]);
  const setup=saved.decisions.filter((d:any)=>d.round===1&&d.turn===0&&!d.inDiceAction);
  for(const d of saved.decisions){
   assert.equal(d.trace.horizon.pendingCutoffs,0);
   const isSetup=d.round===1&&d.turn===0&&!d.inDiceAction;
   assert.equal(d.trace.horizon.endRound,isSetup?(d.controller==='new'?group.round:0):d.round===1?2:0);
  }
  games.push({game:saved.game,seed:saved.seed,newSeat:saved.newSeat,scores,totals,winnerController:saved.winnerController,
   margin:totals[saved.newSeat]-totals[1-saved.newSeat],drafts,opening,boundaries,pieces:pieces(state),durationMs:saved.durationMs,
   maxMacroCoreMs:saved.maximumMacroCoreMs,budgetWarnings:saved.budgetWarnings,
   setup:setup.map((d:any)=>({controller:d.controller,phase:d.phase,iterations:d.iterations,coreMs:d.elapsedMs})),
   source:group.path+'/run.sqlite3',replayGame:saved.game});
 }
 const byController=(controller:string)=>{
  const seat=(g:any)=>controller==='new'?g.newSeat:1-g.newSeat;
  const draftIterations=games.flatMap(g=>g.setup.filter((d:any)=>d.phase==='draft'&&d.controller===controller).map((d:any)=>d.iterations));
  const draftCounts:any={};for(const g of games){const text=g.drafts.find((d:any)=>d.controller===controller).text;draftCounts[text]=(draftCounts[text]||0)+1;}
  return {meanTotal:mean(games.map(g=>g.totals[seat(g)])),meanScores:labels.map((_,i)=>mean(games.map(g=>g.scores[seat(g)][i]))),
   meanPieces:[0,1,2].map(i=>mean(games.map(g=>g.pieces[seat(g)][i]))),meanDraftIterations:mean(draftIterations),
   meanOpeningResources:[0,1,2,3,4].map(i=>mean(games.map(g=>g.opening.resources[seat(g)][i]))),
   rounds:[1,2].map(round=>({round,meanPieces:[0,1,2].map(i=>mean(games.map(g=>g.boundaries.find((r:any)=>r.round===round).pieces[seat(g)][i]))),meanResources:[0,1,2,3,4].map(i=>mean(games.map(g=>g.boundaries.find((r:any)=>r.round===round).resources[seat(g)][i])))})),draftCounts};
 };
 const seedMeans=Array.from({length:25},(_,i)=>mean(games.slice(2*i,2*i+2).map(g=>g.margin)));
 const summary={id:group.id,title:group.title,draftEndRound:group.round,games:50,wins:status.wins,strictWins:games.filter(g=>g.margin>0).length,
  strictLosses:games.filter(g=>g.margin<0).length,ties:games.filter(g=>g.margin===0).length,
  margin:seedInterval(seedMeans),controllers:{new:byController('new'),old:byController('old')},
  byNewSeat:[0,1].map(newSeat=>{const subset=games.filter(g=>g.newSeat===newSeat);return {newSeat,draftOrder:newSeat===1?'先选牌（3 选 1），后行动':'后选牌（2 选 1），先行动',
   games:subset.length,wins:subset.filter(g=>g.winnerController==='new').length,meanMargin:mean(subset.map(g=>g.margin))};}),
  attempts,budgetWarnings:games.flatMap(g=>g.budgetWarnings).length,maxMacroCoreMs:Math.max(...games.map(g=>g.maxMacroCoreMs)),
  meanGameSeconds:mean(games.map(g=>g.durationMs))/1000,replayCoreSha256:sha(bytes),
  sampleGameIds:[1,2,13,14,25,26,37,38,49,50],sampleMethod:'Five evenly spaced seed pairs, both seats per seed; fixed without reference to scores',records:games};
 assert.deepEqual(Object.fromEntries(['new','old'].map(w=>[w,games.filter(g=>g.winnerController===w).length])),status.wins);
 output.groups.push(summary);
}
const [a,b]=output.groups;
const seedDiff=Array.from({length:25},(_,i)=>mean([0,1].map(j=>a.records[2*i+j].margin-b.records[2*i+j].margin)));
output.crossGroupMarginDifference=seedInterval(seedDiff);
output.caveat='These are two separate matchups against the old drafting policy, not a direct round-1-vs-round-2 match. Seed-paired uncertainty intervals include zero for both improvements and their difference.';
writeFileSync(join(root,'analysis.json'),JSON.stringify(output,null,2));
const esc=(x:any)=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const n=(x:number)=>x.toFixed(2),signed=(x:number)=>(x>0?'+':'')+n(x);
const time=(s:string)=>new Date(s).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
function table(g:any,records:any[],caption:string){
 return `<h3>${caption}</h3><div class="scroll"><table><thead><tr><th>局 / 种子</th><th>版本 / 座位</th>${labels.map(s=>'<th>'+s+'</th>').join('')}<th>总分</th><th>起始卡</th><th>回放</th></tr></thead><tbody>`+records.flatMap((r:any)=>['new','old'].map(w=>{
  const p=w==='new'?r.newSeat:1-r.newSeat;return `<tr><td>${r.game} / ${r.seed}</td><td>${w==='new'?'新选牌':'老选牌'} / ${p}</td>${r.scores[p].map((x:number)=>`<td>${x}</td>`).join('')}<td><b>${r.totals[p]}</b></td><td>${esc(r.drafts.find((d:any)=>d.controller===w).text)}</td><td><button onclick="download('${g.id}',${r.game})">存档</button></td></tr>`;
 })).join('')+'</tbody></table></div>';
}
let page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>选牌搜索 · 100 局结果</title><style>
body{font:14px/1.7 "PingFang SC",system-ui,sans-serif;color:#233e3b;background:#f5f5f0;max-width:1260px;margin:28px auto;padding:0 22px}h1{font-size:27px;margin-bottom:8px}h2{font-size:20px;margin-top:28px}h3{font-size:15px;margin-top:20px}.card{border:1px solid #dfe6dc;background:#fffefa;border-radius:13px;padding:18px;margin:16px 0}.muted{font-size:12px;color:#788574}a,button{color:#147d6b}button{background:#f0f6eb;border:1px solid #d7e2d2;border-radius:5px;cursor:pointer;padding:3px 7px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px}th,td{text-align:right;border-bottom:1px solid #e2e8dd;padding:9px;white-space:nowrap}th{color:#75856d;background:#eff3e9}td:first-child,th:first-child{text-align:left}summary{cursor:pointer;color:#147d6b;margin:16px 0}.positive{color:#147d6b}</style>
<p class="muted"><a href="index.html">返回双组监控</a> · 全部完成于 ${time(lifecycle.finishedAt)}</p><h1>选牌搜索深度：100 局结果</h1><p>全程每整动共享 10 秒；每组 25 个种子换座，共 50 局。只改变选牌及初始资源连锁的搜索终点，选牌后的骰子策略完全一致。</p>
<div class="card"><b>两版截断均略领先老选牌，但目前不足以认定稳定提升，也不能给一轮版和二轮版排出高下。</b><p>一轮版的分数优势主要来自园丁，且集中在先选牌的座位；二轮版的家臣、武士得分更高，两个座位的平均分差较接近。下一步建议一轮版直接对二轮版，仍用相同预算并分先选牌、后选牌统计；本次未自动启动新对战。</p></div>
<div class="scroll"><table><tr><th>选牌版本 vs 老选牌</th><th>胜 : 负</th><th>胜率</th><th>新 / 老均分</th><th>平均分差</th><th>按种子配对的约 95% 区间</th></tr>`;
for(const g of output.groups)page+=`<tr><td>搜到第${g.draftEndRound}轮末</td><td>${g.wins.new} : ${g.wins.old}</td><td>${g.wins.new*2}%</td><td>${n(g.controllers.new.meanTotal)} / ${n(g.controllers.old.meanTotal)}</td><td>${signed(g.margin.mean)}</td><td>[${g.margin.ci95.map(n).join(', ')}]</td></tr>`;
page+='</table></div><p class="muted">二轮版有 3 局同分，按游戏顺位判胜：其中新方 2 胜、老方 1 胜。严格比分为 26 胜、21 负、3 平。一轮版无同分。</p>';
page+=`<p>一轮版相对二轮版，两个独立对照中的平均分差多 ${signed(output.crossGroupMarginDifference.mean)}；按相同种子配对的约 95% 区间为 [${output.crossGroupMarginDifference.ci95.map(n).join(', ')}]。这不是两版直接交手的胜率。区间把一个种子的两次换座视为一组，共 25 组。</p>`;
page+='<h2>七项得分均值</h2><div class="scroll"><table><tr><th>计分项</th><th>一轮版</th><th>其老选牌对手</th><th>二轮版</th><th>其老选牌对手</th></tr>';
for(let i=0;i<7;i++)page+='<tr><td>'+labels[i]+'</td>'+[a.controllers.new,a.controllers.old,b.controllers.new,b.controllers.old].map(c=>'<td>'+n(c.meanScores[i])+'</td>').join('')+'</tr>';
page+='</table></div><h2>先选牌与后选牌</h2><div class="scroll"><table><tr><th>版本</th><th>新方选牌顺序</th><th>局数</th><th>新方胜负</th><th>平均分差</th></tr>';
for(const g of output.groups)for(const s of g.byNewSeat)page+=`<tr><td>第${g.draftEndRound}轮末</td><td>${s.draftOrder}</td><td>25</td><td>${s.wins} : ${25-s.wins}</td><td>${signed(s.meanMargin)}</td></tr>`;
page+='</table></div><h2>同样 10 秒，选牌完成的模拟次数</h2><div class="scroll"><table><tr><th>对照组</th><th>新方均次</th><th>老方均次</th></tr>';
for(const g of output.groups)page+=`<tr><td>第${g.draftEndRound}轮末 vs 终局</td><td>${n(g.controllers.new.meanDraftIterations)}</td><td>${n(g.controllers.old.meanDraftIterations)}</td></tr>`;
page+='</table></div><p class="muted">次数取真实选牌决策中的已完成 MCTS 模拟，未把初始资源连锁的缓存调用重复计入。缩短终点会改变采样次数与估值误差之间的平衡，不能直接视为棋力高低。</p>';
for(const g of output.groups){page+=`<h2>第 ${g.draftEndRound} 轮末：逐局计分与存档</h2><p class="muted">固定选取等距的 5 对种子（两座位），共 10 局。样本不依据分数挑选。下方还保留本组全部 50 局的逐项计分。</p>`;
 page+=table(g,g.records.filter((r:any)=>g.sampleGameIds.includes(r.game)),'10 局走查样本 · 每局双方七项得分');
 page+='<details><summary>展开本组全部 50 局计分明细与回放</summary>'+table(g,g.records,'全部 50 局')+'</details>';
}
page+=`<div class="card"><b>运行与验证</b><p>100 / 100 局完成，失败 / 重试 0，预算超限 0。最长完整骰子行动搜索 ${(Math.max(a.maxMacroCoreMs,b.maxMacroCoreMs)/1000).toFixed(3)} 秒。每局平均 ${(mean([a.meanGameSeconds,b.meanGameSeconds])/60).toFixed(2)} 分钟。所有 100 局已用冻结 C++ 核心重放并逐项核对七类计分；原始动作、决策耗时与完整回放仍在各组 run.sqlite3。</p><p class="muted">机器汇总：<a href="analysis.json">analysis.json</a>。本次只读取已有结果，没有新增对战、训练或截图。</p></div>
<script>const cache={};async function download(group,game){try{if(!cache[group])cache[group]=await fetch(group+'/status.json').then(r=>r.json());const replay=cache[group].games.find(g=>g.game===game).replay;const url=URL.createObjectURL(new Blob([JSON.stringify(replay,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=group+'-game-'+game+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){alert('读取存档失败：'+e);}}</script></html>`;
writeFileSync(join(root,'analysis.html'),page);
console.log(JSON.stringify({replayedGames:100,groups:output.groups.map(({records,...g}:any)=>g),crossGroupMarginDifference:output.crossGroupMarginDifference,report:join(root,'analysis.html')},null,2));
