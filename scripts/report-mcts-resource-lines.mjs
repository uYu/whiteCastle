import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { formatAction } from '../src/game/action-labels.ts';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { loadPositions, matchDir, read, reviewDir } from './mcts-resource-positions.mjs';
import { loadReviewContinuation } from './mcts-resource-future.mjs';

const rules = await instantiateCore(readFileSync(join(matchDir,'rules.wasm')));
const evaluate = await loadReviewContinuation(reviewDir);
const load = f => read(join(reviewDir,f));
const write = (name,data) => writeFileSync(join(reviewDir,name),data);
const writeCSV = (name,header,rows) => write(name,'\uFEFF'+[header,...rows]
  .map(row=>row.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
const categories = ['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const sum = xs => xs.reduce((a,b)=>a+b,0);
const mean = xs => sum(xs)/xs.length;
const originalDir = join(reviewDir,'originals');
mkdirSync(originalDir,{recursive:true});
const cases = [], scoring = [];
function compare(a,b) {
  if (Math.min(...a)>Math.max(...b)) return '两次都高于实走复核范围';
  if (Math.max(...a)<=Math.min(...b)) return '两次均未超过实走复核范围';
  return '两组结果有重叠';
}
function addScores(p,method,arm,scores,replay) {
  scores.forEach((row,seat)=> {
    assert.equal(row.length,7);
    scoring.push([p.id,p.game.seed,method,arm,seat===p.m.seat?'本方':'对手',...row,sum(row),replay]);
  });
}
for (const p of await loadPositions()) {
  const {id,m} = p, seat=m.seat;
  const short=load('shortlist/'+id+'.json'), screen=load('screen/'+id+'.json');
  const alt=load('alternatives/'+id+'.json');
  const diagnostics=load('diagnosis/'+id+'.json');
  const archiveReplay='originals/game-'+m.game+'.json';
  copyFileSync(join(matchDir,p.game.replayPath),join(reviewDir,archiveReplay));
  addScores(p,'原比赛','实走',p.game.scores,archiveReplay);
  const data={id,game:m.game,seed:p.game.seed,firstStep:m.firstStep,round:m.round,turn:m.turn+1,seat,archiveReplay,
    history:{scores:p.game.scores,totals:p.game.totals,margin:p.game.totals[seat]-p.game.totals[1-seat]},
    actualLabels:m.labels,coverage:alt.coverage,screen:{actual:screen.actual.margin,best:Math.max(...screen.rows.map(r=>r.margin)),
      better:screen.rows.filter(r=>r.margin>screen.actual.margin).length,
      robustActual:screen.robustActual.margin, robustBest:Math.max(...screen.robust.map(r=>r.margin)), robustCount:screen.robust.length},
    arms:[],diagnostics};
  for(const selection of [{arm:'actual',path:p.actual,index:alt.actualEndpoint},...short]) {
    const {arm,path,index}=selection;
    const reps=['','-repeat'].map(tag=>load('confirmations/'+id+'-'+arm+tag+'.json'));
    let s=p.root;const labels=[], keyLabels=[];
    for (const a of path) {
      const label=formatAction(s,a).label;
      labels.push(label);
      if (['place','warrior','gate','climb','garden'].includes(a.type)) keyLabels.push(label);
      s=rules.advance(s,a);
    }
    const robust=evaluate(p.root,path,screen.robustPolicy);
    const row=screen.rows[index];
    assert.equal(row.index,index);
    const known=screen.robust.find(r=>r.index===index);
    if(known)assert.deepEqual(robust.scores,known.scores);
    for(const [i,r] of reps.entries()) {
      assert.deepEqual(r.forced,path);
      const saved=load(r.replay);
      assert.deepEqual(saved.actions.slice(0,m.firstStep),p.replay.actions.slice(0,m.firstStep));
      assert.deepEqual(saved.actions.slice(m.firstStep,m.firstStep+path.length),path);
      let check=newGame(saved.config);
      for(const a of saved.actions)check=rules.advance(check,a);
      assert.equal(check.phase,'over');
      assert.deepEqual(rules.scores(check),r.scores);
      addScores(p,'5 秒 MCTS 第 '+(i+1)+' 次',arm,r.scores,r.replay);
    }
    addScores(p,'全量筛查',arm,row.scores,'screen/replays/'+id+'.ndjson.gz #'+index);
    const wideFile='replays/'+id+'-'+arm+'-wide.json';
    const wideReplay={...p.replay,actions:[...p.replay.actions.slice(0,m.firstStep),...robust.actions]};
    write(wideFile,JSON.stringify(wideReplay));
    addScores(p,'加宽复筛',arm,robust.scores,wideFile);
    const ds=p.game.decisions.find(d=>d.step===m.firstStep);
    const group=ds.roots.find(r=>isDeepStrictEqual(r.action,path[0]));
    assert(group && group.visits>0);
    const rs=reps.map(r=>({scores:r.scores,totals:r.totals,margin:r.margin,winner:r.winner,replay:r.replay,
      own:r.totals[seat],other:r.totals[1-seat]}));
    const armData={arm,index,labels,keyLabels,publicPrefixLength:alt.candidates[index].publicPrefixLength,
      group:{visits:group.visits,mean:group.sum/group.visits}, fast:row.margin,wide:robust?.margin,
      reps:rs,meanMargin:mean(rs.map(r=>r.margin))};
    const diag=diagnostics.arms.find(r=>r.arm===arm);
    assert(diag && isDeepStrictEqual(diag.path,path));
    armData.publicPrefixLength=diag.firstReveal===null?path.length:diag.firstReveal+1;
    if(diag.fullChain.afterVisits) {
      armData.attribution='完整走法已访问 '+diag.fullChain.afterVisits+' 次，宏边模拟平均净分 '+diag.fullChain.mean.toFixed(2)+'。';
    } else if(diag.strictEquivalent.afterVisits) {
      armData.attribution='这条原子顺序未走到该末态，但另一顺序已到达完全相同的局面 '+diag.strictEquivalent.afterVisits+' 次。';
    } else if(diag.equivalent.afterVisits) {
      armData.attribution='原树以不同步数到达同一棋盘及库存 '+diag.equivalent.afterVisits+' 次。';
    } else if(diag.fullChain.visits) {
      armData.attribution='模拟中走过该动作串，未在这条分支观察到与原局相同的牌面结果。';
    } else {
      const next=labels[diag.prefix.length];
      armData.attribution='原树覆盖前 '+diag.prefix.length+' / '+path.length+' 步'+(next?'，下一步为“'+next+'”':'')+'。完整末态访问 0 次。';
    }
    if(diag.filter)armData.attribution+=' 第 '+(diag.filter.index+1)+' 步“'+diag.filter.label+'”被当时的候选过滤规则排除。';
    if(arm!=='actual')armData.comparison=compare(rs.map(r=>r.margin),data.arms[0].reps.map(r=>r.margin));
    data.arms.push(armData);
  }
  const tree=load('tree-coverage/'+id+'.json');
  const reached=new Set(tree.filter(r=>r.afterVisits>0).map(r=>r.index));
  assert(reached.has(alt.actualEndpoint));
  data.treeCoverage={count:reached.size, bestScreenMargin:Math.max(...[...reached].map(i=>screen.rows[i].margin))};
  const visited=load('visited/'+id+'.json');
  assert.equal(data.treeCoverage.count,visited.visitedEndpoints);
  assert.equal(data.treeCoverage.bestScreenMargin,visited.lowVisitedBest.margin);
  if(existsSync(join(reviewDir,'screen/expanded',id+'.json'))) {
    const expanded=load('screen/expanded/'+id+'.json');
    assert.equal(expanded.rows.length,screen.rows.length);
    data.screen.allWide={best:Math.max(...expanded.rows.map(r=>r.margin)),count:expanded.rows.length};
    for(const arm of data.arms)arm.wide=expanded.rows[arm.index].margin;
  }
  const ranked=data.arms.slice(1).sort((a,b)=>
    Math.min(...b.reps.map(r=>r.margin))-Math.min(...a.reps.map(r=>r.margin))||b.meanMargin-a.meanMargin);
  data.bestConfirmedArm=ranked[0].arm;
  data.improved=ranked[0].comparison==='两次都高于实走复核范围';
  cases.push(data);
}
writeCSV('scores.csv',['局面','种子','续弈方式','行动','计分方',...categories,'总分','重放数据'],scoring);
write('results.json',JSON.stringify(cases,null,2)+'\n');
const fmt=n=>n>0?'+'+n:String(n);
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const table=(head,rows)=>'<div class="scroll"><table><thead><tr>'+head.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+
  rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const link=(path,title)=>'<a href="'+esc(path)+'">'+esc(title)+'</a>';
const arms=a=>a==='actual'?'实走':'替代 '+a.split('-').at(-1);
let html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>六次纯资源行动复盘</title><style>body{max-width:76rem;margin:2rem auto;padding:0 1rem;font:16px/1.65 system-ui;color:#192a24}th,td{padding:.28em .65em;border:1px solid #cbd6cf;text-align:left}th{background:#e9f0ec}table{border-collapse:collapse;font-size:.93rem;margin:.4rem 0 1rem}.scroll{overflow-x:auto}a{color:#155d4d}section{border-top:1px solid #b3c6bb;margin-top:1.7rem}summary{cursor:pointer}h2{margin-bottom:.2em}</style><h1>六次纯资源行动复盘</h1>';
html+='<p><strong>六个局面中，有 '+cases.filter(c=>c.improved).length+' 个找到两次 5 秒复核净分均优于实走的替代。</strong> 共对 '+cases.reduce((n,c)=>n+c.arms.length-1,0)+' 条替代路线进行了 5 秒复核，逐条证据见下表。</p>';
html+='<p>从十局对照的原存档恢复六个局面。所有路线沿用同一副实际牌堆和后续每轮九颗骰子。换走法后，摸牌的时点、拿到牌的玩家和可用的骰子会随之改变。起手的替代整动按该世界展开，包含揭牌后的具体选择。</p>';
html+='<p>用 C++ 穷举整动结束状态。所有状态先由双方相同的确定性策略走到终局，每次整动用宽度 16 和 2,200 个节点。再对代表路线以宽度 48 和 12,000 个节点复筛。最后强制走完指定整动，原双方 MCTS 各用每整动 5 秒续弈。每条正式复核路线独立走两次，时间截止会使结果波动。同局两次复盘各自从原局面分岔。</p>';
html+='<p>净分为行动方终分减对手终分。两次替代净分都高于两次实走净分的最大值，表中才标为“两次都高于”。这是固定牌骰的复核结果。MCTS 当时依据多个未知牌骰情景落子。</p>';
html+='<p>原档按首动作记录了访问次数、累计模拟收益和观测数。以冻结 Wasm 按各局原有模拟次数和树大小复算，六个局面的选中行动及全部 210 组首动作记录均吻合。下文的具体宏边和已到达的整动末态来自这次重建。证据区分原动作串、与原序完全相同的末态，以及牌面库存相同但操作步数不同的末态。</p>';
html+='<p>原 MCTS 用访问次数最多的单条宏边落子，次数相同时比较平均净分。首动作统计合并了同一骰子与点位下的不同后续。树的末态覆盖仅计入原牌序对应的分支确实得到回传的情况。完整筛查每个末态的续弈保存在 screen/replays，将对应原局存档在该局面之前的动作与续弈 actions 拼接即可重放。下列 5 秒复核存档可直接载入。</p>';
html+=table(['原局 / 存档步（0 起）','首动作数','整动末态','宽16实走 / 最好净分','宽16超过实走的末态数','实走 5 秒净分','复核表现最高的替代 / 两次净分'],cases.map(c=>{
  const best=c.arms.find(a=>a.arm===c.bestConfirmedArm);
  return [c.game+' / '+c.firstStep,c.coverage.legalFirstActions,c.coverage.exactEndpoints,fmt(c.screen.actual)+' / '+fmt(c.screen.best),
    c.screen.better,c.arms[0].reps.map(r=>fmt(r.margin)).join(' / '),arms(best.arm)+'，'+best.reps.map(r=>fmt(r.margin)).join(' / ')];
}));
html+='<p>'+link('scores.csv','正式复核双方七项计分 CSV')+' · '+link('all-endpoint-scores.csv.gz','全量筛查七项分 CSV 压缩包')+' · '+link('results.json','逐案比较与归因')+'</p>';
for(const c of cases) {
  html+='<section><h2>第 '+c.game+' 局 · 第 '+c.round+' 轮双方第 '+c.turn+' 动</h2><p>种子 '+c.seed+'，存档第 '+(c.firstStep+1)+' 步进入。原比赛本方 '+c.history.totals[c.seat]+' 分，对手 '+c.history.totals[1-c.seat]+' 分。'+link(c.archiveReplay,'原始存档')+'</p>';
  const best=c.arms.find(a=>a.arm===c.bestConfirmedArm);
  html+='<p><strong>'+(c.improved?'找到两次均改善的走法。':'已复核的替代未能在两次均超过实走。')+'</strong> '+arms(best.arm)+'为 '+best.keyLabels.map(esc).join(' → ')+'，两次净分 '+best.reps.map(r=>fmt(r.margin)).join(' / ')+'。实走两次为 '+c.arms[0].reps.map(r=>fmt(r.margin)).join(' / ')+'。'+esc(best.attribution)+'</p>';
  const comparisons=c.arms.map(a=>[arms(a.arm),a.keyLabels.join(' → '),a.group.visits,a.group.mean.toFixed(2),fmt(a.fast),a.wide===undefined?'':fmt(a.wide),
    ...a.reps.map(r=>r.own+'–'+r.other+'（'+fmt(r.margin)+'）'),a.comparison??'']);
  html+=table(['行动','落骰及人物行动','原首动作访问','首动作模拟均值','宽16净分','宽48净分','5 秒第一次，本方–对手','5 秒第二次，本方–对手','相对实走'],comparisons);
  html+='<p>按原牌骰追踪重建树，已访问 '+c.treeCoverage.count+' 个不同的整动结束状态，合法末态共有 '+c.coverage.exactEndpoints+' 个。已访问末态的宽16最高净分为 '+fmt(c.treeCoverage.bestScreenMargin)+'，全量最高为 '+fmt(c.screen.best)+'。</p>';
  html+=table(['行动','原搜索对这条走法的覆盖'],c.arms.map(a=>[arms(a.arm),a.attribution]));
  html+='<p>'+link('diagnosis/'+c.id+'.json','逐步搜索证据')+' · '+link('screen/'+c.id+'.json','该局面全部筛查得分')+' · '+link('alternatives/'+c.id+'.json','完整候选路径')+'</p>';
  for(const a of c.arms)html+='<p><strong>'+arms(a.arm)+'</strong>　'+a.labels.map(esc).join(' → ')+'　'+a.reps.map((r,i)=>link(r.replay,'重放 '+(i+1))).join(' · ')+'</p>';
  html+='<details><summary>展开本局面双方七项终分</summary>'+table(['续弈','行动','计分方',...categories,'总分'],
    scoring.filter(r=>r[0]===c.id).map(r=>r.slice(2,-1)))+'</details></section>';
}
write('index.html',html+'</html>\n');
console.log('Verified '+cases.length+' cases, '+cases.flatMap(c=>c.arms).length*2+' complete MCTS replays and '+scoring.length+' score rows.');
