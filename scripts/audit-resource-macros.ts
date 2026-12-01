// Existing archives only: no new AI decisions, searches, games or training.
// C++ advances and scores every action; TS only groups public state changes.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';import {resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';import type {Game,Action} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/resource-actions-20261111');mkdirSync(root,{recursive:true});
const records=JSON.parse(readFileSync(0,'utf8'));
const bytes=readFileSync('src/game/wasm/white-castle.wasm'),core=await instantiateCore(bytes);
const resources=['food','iron','pearl','coin','seal'] as const;
const pieceActions=new Set(['garden','warrior','gate','climb']);
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const categoryNames:any={personnel:'人物推进',resource:'资源整备',other:'其他进展',none:'无上述进展'};
const html=(x:any)=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const snapshot=(s:Game,p:number)=>{
 const x=s.players[p];return {res:resources.map(r=>x[r]),courtiers:x.courtiers.length,gardeners:x.gardeners.length,warriors:x.warriors.length,
  floors:x.courtiers.reduce((a,b)=>a+b.floor,0),point:x.point,influence:x.influence,lanterns:x.lanterns.length,card:x.card.id,favors:s.daimyo.taken.filter(x=>x===p).length};
};
function longest(items:any[],key:string){let current=0,best=0;for(const x of items){current=x[key]?current+1:0;best=Math.max(best,current);}return best;}
const games:any[]=[];
for(const record of records){
 let state=newGame(record.save.config),macro:any=null;const macros:any[]=[];
 for(let step=0;step<record.save.actions.length;step++){
  const action:Action=record.save.actions[step];
  if(!macro&&state.phase==='turn'){
   const p=state.actor;macro={actor:p,round:state.round,turn:state.turn,startStep:step,start:snapshot(state,p),gain:resources.map(()=>0),spend:resources.map(()=>0),opportunities:[],actions:[]};
  }
  if(macro&&state.actor===macro.actor&&!pieceActions.has(action.type)){
   const alternatives=core.actions(state).filter(a=>pieceActions.has(a.type));
   if(alternatives.length)macro.opportunities.push({step,chosen:action,available:[...new Set(alternatives.map(a=>a.type))]});
  }
  const before=macro?snapshot(state,macro.actor):null;
  const next=core.advance(state,action);
  if(macro){
   const after=snapshot(next,macro.actor);resources.forEach((_,i)=>{const diff=after.res[i]-before!.res[i];macro.gain[i]+=Math.max(0,diff);macro.spend[i]+=Math.max(0,-diff);});macro.actions.push(action);
   if(next.turn!==macro.turn||next.round!==macro.round||next.phase==='round'||next.phase==='over'){
    macro.end=after;macro.endStep=step+1;macro.net=after.res.map((x,i)=>x-macro.start.res[i]);
    macro.newPeople=[after.courtiers-macro.start.courtiers,after.warriors-macro.start.warriors,after.gardeners-macro.start.gardeners];
    macro.promotedLevels=Math.max(0,after.floors-macro.start.floors);macro.personnel=macro.newPeople.some((x:number)=>x>0)||macro.promotedLevels>0;
    macro.engine=after.lanterns>macro.start.lanterns||after.card!==macro.start.card||after.point>macro.start.point||after.influence>macro.start.influence||after.favors>macro.start.favors;
    macro.resource=!macro.personnel&&!macro.engine&&macro.gain.some((x:number)=>x>0);
    macro.noPersonnel=!macro.personnel;macro.category=macro.personnel?'personnel':macro.resource?'resource':macro.engine?'other':'none';
    macros.push(macro);macro=null;
   }
  }
  state=next;
 }
 assert.equal(state.phase,'over');assert.equal(macros.length,18);
 const scores=core.scores(state),totals=scores.map(row=>row.reduce((a,b)=>a+b,0));
 assert.deepEqual(totals,record.expectedTotals,'Archived totals must match current C++ replay');
 if(record.expectedScores)assert.deepEqual(scores,record.expectedScores,'All7 components must match archived C++ scores');
 const players=state.players.map((p,actor)=>{
  const mine=macros.filter(m=>m.actor===actor);assert.equal(mine.length,9);
  mine.forEach((m,i)=>{m.number=i+1;m.laterSpendSameResource=resources.some((_,r)=>m.net[r]>0&&mine.slice(i+1).some(x=>x.spend[r]>0));});
  return {actor,version:record.versions[actor],score:scores[actor],total:totals[actor],resources:resources.map(r=>p[r]),
   pieces:[p.courtiers.length,p.warriors.length,p.gardeners.length],resource:mine.filter(m=>m.resource).length,noPersonnel:mine.filter(m=>m.noPersonnel).length,
   personnel:mine.filter(m=>m.personnel).length,other:mine.filter(m=>m.category==='other').length,none:mine.filter(m=>m.category==='none').length,
   resourceWithAvailablePerson:mine.filter(m=>m.resource&&m.opportunities.length).length,lastActionResource:mine.at(-1).resource,
   resourceThenSpent:mine.filter(m=>m.resource&&m.laterSpendSameResource).length,
   longestResourceRun:longest(mine,'resource'),longestNoPersonnelRun:longest(mine,'noPersonnel'),
   newPeople:mine.reduce((a,m)=>a.map((x:number,i:number)=>x+m.newPeople[i]),[0,0,0]),promotedLevels:mine.reduce((a,m)=>a+m.promotedLevels,0)};
 });
 games.push({id:record.id,dataset:record.dataset,source:record.source,config:record.save.config,players,macros});
}
const summaries:any[]=[];
for(const dataset of [...new Set(games.map(g=>g.dataset))]){
 const subset=games.filter(g=>g.dataset===dataset);
 for(const version of [...new Set(subset.flatMap(g=>g.players.map((p:any)=>p.version)))]){
  const players=subset.flatMap(g=>g.players.filter((p:any)=>p.version===version));const n=players.length;
  const sum=(k:string)=>players.reduce((s,p)=>s+Number(p[k]),0);
  const ms=subset.flatMap(g=>g.macros.filter((m:any)=>g.players[m.actor].version===version));
  summaries.push({dataset,version,games:n,macros:n*9,resource:sum('resource'),noPersonnel:sum('noPersonnel'),personnel:sum('personnel'),other:sum('other'),none:sum('none'),
   resourceWithAvailablePerson:sum('resourceWithAvailablePerson'),resourceThenSpent:sum('resourceThenSpent'),lastActionResource:sum('lastActionResource'),
   maxResourceRun:Math.max(...players.map(p=>p.longestResourceRun)),maxNoPersonnelRun:Math.max(...players.map(p=>p.longestNoPersonnelRun)),
   gamesWithConsecutiveResource:players.filter(p=>p.longestResourceRun>=2).length,
   meanScore:sum('total')/n,meanPieces:[0,1,2].map(i=>players.reduce((s,p)=>s+p.pieces[i],0)/n),
   meanScores:labels.map((_,i)=>players.reduce((s,p)=>s+p.score[i],0)/n),
   byRound:[1,2,3].map(round=>({round,macros:ms.filter(m=>m.round===round).length,resource:ms.filter(m=>m.round===round&&m.resource).length,personnel:ms.filter(m=>m.round===round&&m.personnel).length})),
   categoriesByOwnTurn:Array.from({length:9},(_,i)=>({number:i+1,resource:ms.filter(m=>m.number===i+1&&m.resource).length,personnel:ms.filter(m=>m.number===i+1&&m.personnel).length}))});
 }
}
const output={scope:'Existing saved matches only; no new AI decisions or training',replayCoreSha256:createHash('sha256').update(bytes).digest('hex'),definitions:{
 resource:'An entire dice action with a resource/coin/seal gain, no new/promoted personnel, no new card/lantern/favor, no net influence or direct-point gain. Resource gains and costs within the same chain are merged.',
 personnel:'At least one new courtier/warrior/gardener or an increase in courtier floors during the whole dice action.',
 available:'Only explicit legal garden/warrior/gate/climb choices actually encountered on the saved path; no counterfactual search.',
 laterSpend:'A later own dice action spends a resource type whose net amount increased; fungible tokens cannot be causally attributed.'},summaries,games};
writeFileSync(resolve(root,'analysis.json'),JSON.stringify(output));
let page='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>AI 完整行动资源统计</title><style>body{font:16px/1.7 system-ui;max-width:1300px;margin:32px auto;padding:0 20px;background:#101a2a;color:#dfebff}table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:7px;border-bottom:1px solid #40516b;text-align:right}.scroll{overflow:auto}details{margin:12px 0}a{color:#8acaff}pre{white-space:pre-wrap}</style><h1>AI：整动拿资源与人物推进统计</h1><p>只重放已有存档，没有重跑对战。所有合法动作、状态转移和逐项计分由C++核心验证。样本来源与思考预算见下方分组；完整行动链合并统计，起始选择和轮末自动结算不计入骰子行动。</p><p>“资源整备”按完整骰子行动统计，包含兑换、支付、领取、奖励的整个链；不把同一整动里先拿资源再派人重复计为资源整备。人物推进包含家臣晋升。其他进展包括影响力、直接分、灯笼、卡片或大名奖励，不能都算成白走。</p><div class="scroll"><table><tr><th>样本组</th><th>版本</th><th>局</th><th>整动</th><th>仅拿资源</th><th>无人物推进（含其他进展）</th><th>人物推进</th><th>其他进展</th><th>无上述进展</th><th>最长连续资源整备</th><th>均分</th></tr>';
for(const s of summaries)page+='<tr>'+[s.dataset,s.version,s.games,s.macros,`${s.resource} (${(s.resource/s.macros*100).toFixed(1)}%)`,`${s.noPersonnel} (${(s.noPersonnel/s.macros*100).toFixed(1)}%)`,s.personnel,s.other,s.none,s.maxResourceRun,s.meanScore.toFixed(2)].map(x=>'<td>'+html(x)+'</td>').join('')+'</tr>';
page+='</table></div><p>“当时有人物动作可选却未做”仅统计存档真实路径上明确合法的派遣/晋升动作；不能据此断言该选择一定更优。后续资源消费同样不能证明某次整备最优。</p>';
for(const dataset of [...new Set(games.map(g=>g.dataset))]){
 page+='<h2>'+html(dataset)+'：全部逐局得分与行动统计</h2><div class="scroll"><table><tr><th>局</th><th>种子</th><th>版本/座位</th>'+labels.map(x=>'<th>'+x+'</th>').join('')+'<th>总分</th><th>资源整备/9</th><th>人物推进/9</th><th>家臣/武士/园丁</th><th>最长连续整备</th></tr>';
 for(const g of games.filter(g=>g.dataset===dataset))for(const p of g.players)page+='<tr>'+[g.id,g.config.seed,p.version+'/'+p.actor,...p.score,p.total,p.resource,p.personnel,p.pieces.join('/'),p.longestResourceRun].map(x=>'<td>'+html(x)+'</td>').join('')+'</tr>';
 page+='</table></div>';
}
page+='<h2>全部对局：逐个完整骰子行动</h2>';
for(const g of games){
 page+=`<details><summary>第${html(g.id)}局 · 种子${g.config.seed} · ${g.players.map((p:any)=>`${p.version} ${p.total}分`).join(' / ')}</summary><p>原始存档：${html(JSON.stringify(g.source))}</p><table><tr><th>轮</th><th>版本</th><th>自身第几动</th><th>落点</th><th>分类</th><th>新增家臣/武士/园丁</th><th>晋升层数</th><th>五类资源净变</th></tr>`;
 for(const m of g.macros){const place=m.actions.find((a:Action)=>a.type==='place');page+='<tr>'+[m.round,g.players[m.actor].version,m.number,place?`${place.color}/${place.side}/${place.space}`:'',categoryNames[m.category],m.newPeople.join('/'),m.promotedLevels,m.net.join('/')].map(x=>'<td>'+html(x)+'</td>').join('')+'</tr>';}
 page+='</table></details>';
}
page+='<p>完整机器统计见同目录 analysis.json。所有原始计分与回放保留在既有源目录/SQLite中，统计文件记录了每一局的来源。<a href="../index.html">返回实时监控与回放下载</a>。</p></html>';
writeFileSync(resolve(root,'index.html'),page);console.log(JSON.stringify({replayedGames:games.length,summaries},null,2));
