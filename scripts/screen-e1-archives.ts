// Existing saved games only; no AI choices, training, or new selfplay labels.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineValue} from './uct-value-offline.ts';
import {e1Probe} from './e1-value-cutoff.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve('outputs/value-cutoff-archive-screen-20261115');mkdirSync(root,{recursive:true});
assert.ok(!existsSync(join(root,'results.json')),'Preserve the full archived screen');
const sources=[{id:'old-10s',root:'outputs/mcts-optimized-vs-yesterday-20261113-10s/match',expected:50,budgetMs:10000},{id:'old-5s',root:'outputs/mcts-terminal-review-20261114-5s',expected:10,budgetMs:5000}];
const sha=(x:any)=>createHash('sha256').update(x).digest('hex');
const trained=new Set(JSON.parse(read('outputs/uct-value-offline-20261107/dataset-manifest.json','utf8')).games.map((g:any)=>g.seed));
const cohorts=sources.map(source=>{
 const db=new DatabaseSync(join(source.root,'run.sqlite3'),{readOnly:true});
 const games=db.prepare('SELECT game,payload FROM games ORDER BY game').all().map(row=>JSON.parse(inflateSync(row.payload as Uint8Array).toString()));db.close();
 assert.equal(games.length,source.expected);assert.ok(games.every(g=>!trained.has(g.seed)),'Training data overlap');
 return {...source,games};
});
// Cohort and all replay hashes are fixed before evaluating any model errors.
write(join(root,'protocol.json'),JSON.stringify({kind:'retrospective_archive_screen',newGames:0,newTraining:0,formalE1Gate:false,
 purpose:'User requested reuse of existing games; configurations and budgets remain separate; all available completed games in both declared cohorts are included.',
 source:cohorts.map(c=>({...c,games:c.games.map(g=>({game:g.game,seed:g.seed,replaySha256:sha(JSON.stringify(g.replay))}))})),
 modelSha256:sha(read('outputs/uct-value-offline-20261107/model.json')),coreSha256:sha(read('outputs/value-cutoff-e1-20261115/cores/common.wasm')),bootstrap:{resamples:20000,seed:20261115,unit:'whole_environment_seed',weight:'equal seeds, equal games within seed'},createdAt:new Date().toISOString()},null,2));
const [core,inference]=await Promise.all([instantiateCore(read('src/game/wasm/white-castle.wasm')),instantiateCore(read('outputs/value-cutoff-e1-20261115/cores/common.wasm'))]);
const result:any={status:'running',cohorts:[],failures:[],caveats:['Existing games have fixed die setup, while E1 newly generated games use random-v1.','The 50-game cohort used a 10-second budget; the other cohort used 5 seconds.','Seed pairs are correlated; bootstrap resamples whole seeds.','Retrospective screen does not prove causal playing-strength improvement.']};
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0),rmse=(xs:number[])=>Math.sqrt(sum(xs)/xs.length);
function rng(seed:number){let x=seed>>>0;return()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return(x>>>0)/4294967296;};}
mkdirSync(join(root,'replays'),{recursive:true});
for(const cohort of cohorts){
 const rows:any[]=[];
 for(const g of cohort.games){
  try{
   let state=newGame(g.replay.config),observation:Game|null=null;
   for(const a of g.replay.actions){
    if(observation===null&&state.round===3&&state.turn===0&&state.phase==='turn'&&state.pending.length===0)observation=structuredClone(state);
    state=core.advance(state,a);
   }
   assert.equal(state.phase,'over');assert.ok(observation,'Missing actual cutoff observation');
   const scores=core.scores(state),totals=scores.map(sum);assert.deepEqual(scores,g.scores);assert.deepEqual(totals,g.totals);
   const pred=offlineValue(inference,observation),legacy=e1Probe(inference,observation,30)[0],target=totals[0]-totals[1];
   const key=`${cohort.id}-${String(g.game).padStart(2,'0')}`;write(join(root,'replays',key+'.json'),JSON.stringify(g.replay));
   rows.push({key,game:g.game,seed:g.seed,config:g.replay.config,scores,totals,winner:g.winner??(totals[0]===totals[1]?state.order[0]:totals[0]>totals[1]?0:1),replay:`replays/${key}.json`,cppReplayVerified:true,target,learned:pred.prediction0,legacy,current:pred.current,
    learnedSE:(pred.prediction0-target)**2,legacySE:(legacy-target)**2,currentSE:(pred.current-target)**2});
  }catch(e){result.failures.push({cohort:cohort.id,game:g.game,error:String(e)});}
 }
 const bySeed=new Map<number,any[]>();for(const r of rows)bySeed.set(r.seed,[...(bySeed.get(r.seed)??[]),r]);
 const seeds=[...bySeed].map(([seed,rs])=>({seed,games:rs.length,learnedSE:sum(rs.map(r=>r.learnedSE))/rs.length,legacySE:sum(rs.map(r=>r.legacySE))/rs.length,currentSE:sum(rs.map(r=>r.currentSE))/rs.length}));
 const metrics={learned:rmse(seeds.map(r=>r.learnedSE)),legacy:rmse(seeds.map(r=>r.legacySE)),current:rmse(seeds.map(r=>r.currentSE))};
 const random=rng(20261115),bootstrap:number[]=[];
 for(let i=0;i<20000;i++){const rs=Array.from({length:seeds.length},()=>seeds[Math.floor(random()*seeds.length)]);bootstrap.push(rmse(rs.map(r=>r.legacySE))-rmse(rs.map(r=>r.learnedSE)));}
 bootstrap.sort((a,b)=>a-b);const quantile=(q:number)=>{const p=(bootstrap.length-1)*q,l=Math.floor(p);return bootstrap[l]+(bootstrap[Math.ceil(p)]-bootstrap[l])*(p-l);};const ci=[quantile(.025),quantile(.975)];
 result.cohorts.push({id:cohort.id,budgetMs:cohort.budgetMs,expectedGames:cohort.expected,replayedGames:rows.length,independentSeeds:seeds.length,trainingOverlap:0,rmse:metrics,improvement:metrics.legacy-metrics.learned,bootstrapCI95:ci,seedMetrics:seeds,rows,
  screeningPass:rows.length===cohort.expected&&metrics.learned<metrics.legacy&&metrics.learned<metrics.current&&ci[0]>0});
}
result.status=result.failures.length?'incompatible_replays':'complete';write(join(root,'results.json'),JSON.stringify(result,null,2));
const esc=(x:any)=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
let html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>旧存档价值模型筛查</title><style>body{font:15px/1.6 system-ui;max-width:1300px;margin:30px auto;padding:0 20px}table{border-collapse:collapse;width:100%;font-size:12px}td,th{border:1px solid #ccc;padding:6px;text-align:right}section{overflow:auto}pre{white-space:pre-wrap}</style><h1>旧存档价值模型筛查</h1><p>未生成新对局、未训练。所有已声明数据全部纳入；训练种子无重合；当前 C++ 完整重放和七项计分核验。每局只取第三轮初始公共局面预测终局 P0−P1。两局换座共享种子，按种子聚类计算置信区间。</p><p>这是旧配置的回顾筛查，不替代 E1 新配置的预注册验证，也不证明对战提升。</p>';
const csv=[['组','局','种子','座位',...labels,'总分','终局分差','学习预测','手工预测','当前分差'].join(',')];
for(const c of result.cohorts){
 html+=`<h2>${c.id}：${c.replayedGames} 局 / ${c.independentSeeds} 种子</h2><p>学习 RMSE ${c.rmse.learned.toFixed(4)}；手工 ${c.rmse.legacy.toFixed(4)}；当前分差 ${c.rmse.current.toFixed(4)}。手工−学习改善 ${c.improvement.toFixed(4)}，按种子 bootstrap 95% 区间 [${c.bootstrapCI95.map((x:number)=>x.toFixed(4)).join(', ')}]。筛查条件：${c.screeningPass?'通过':'未通过'}。</p>`;
 for(let batch=0;batch<Math.ceil(c.rows.length/10);batch++){
  html+=`<section><h3>第 ${batch+1} 批：全部逐项得分</h3><table><tr><th>局</th><th>种子</th><th>座位</th>${labels.map(x=>'<th>'+x+'</th>').join('')}<th>总分</th><th>胜者</th><th>存档</th></tr>`;
  for(const r of c.rows.slice(batch*10,batch*10+10))for(let p=0;p<2;p++){
   html+='<tr>'+[r.game,r.seed,p,...r.scores[p],r.totals[p],r.winner===p?'胜':''].map(x=>'<td>'+esc(x)+'</td>').join('')+`<td><a href="${r.replay}">重放</a></td></tr>`;
   csv.push([c.id,r.game,r.seed,p,...r.scores[p],r.totals[p],r.target,r.learned,r.legacy,r.current].join(','));
  }
  html+='</table></section>';
 }
 html+='<details><summary>每局预测</summary><table><tr><th>局</th><th>种子</th><th>真实分差</th><th>学习预测</th><th>手工预测</th><th>当前分差</th></tr>'+c.rows.map((r:any)=>'<tr>'+[r.game,r.seed,r.target,r.learned.toFixed(4),r.legacy.toFixed(4),r.current].map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</table></details>';
}
html+='<p><a href="results.json">全部预测与误差</a> · <a href="protocol.json">来源与哈希</a> · <a href="scores.csv">全部七项得分 CSV</a></p><pre>'+esc(JSON.stringify({failures:result.failures,caveats:result.caveats},null,2))+'</pre>';
write(join(root,'index.html'),html);write(join(root,'scores.csv'),'\ufeff'+csv.join('\n')+'\n');
console.log(JSON.stringify({status:result.status,failures:result.failures,cohorts:result.cohorts.map((c:any)=>({id:c.id,games:c.replayedGames,seeds:c.independentSeeds,rmse:c.rmse,improvement:c.improvement,ci:c.bootstrapCI95,pass:c.screeningPass}))}));
