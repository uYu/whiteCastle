import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attributeReplyPath } from './classify-reply-loss-path.mjs';
import { read,losses,out,source,referee,history,walk,hash,save,decisionWindow } from './reply-loss-confirm.mjs';
const partial=process.argv.includes('--partial');
const r=await referee();
const sum=arr=>arr.reduce((a,b)=>a+b,0);
const avg=arr=>sum(arr)/arr.length;
const signed=x=>x>0?'+'+x:String(x);
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const link=(p,t)=>'<a href="'+esc(p)+'">'+esc(t)+'</a>';
const table=(heads,rows)=>'<div class="scroll"><table><thead><tr>'+heads.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const csv=(f,heads,rows)=>writeFileSync(join(out,f),'\uFEFF'+[heads,...rows].map(r=>r.map(x=>'"'+String(x??'').replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
const from=(...p)=>read(join(out,...p));
const cols=['家族','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const highlights=from('ledger','highlights.json');
const summary=read(join(source,'summary.json'));
const allScreens=from('screen','coverage.json');
const screening=from('screen','summary.json');
const treeAudit=from('tree','evidence-summary.json');
const records=readdirSync(join(out,'confirmations')).filter(n=>n.endsWith('.json')).map(n=>from('confirmations',n));
const cases=[],allArms=[],scoreRows=[];
const statusNames={'exact-actions-visited':'完整动作串已回传','exact-state-via-other-order':'经其他顺序已到同一完整末态',
  'same-board-different-step-count':'到过同一棋盘和库存，操作步数不同','shared-graph-only':'共享子图存在，未见一次连续走完',
  'plan-visited-other-observation':'走过这串动作，未在这条模拟出现原局观测','complete-line-unseen':'未搜到这条完整走法及同一末态',
  'equivalent-plan-other-observation':'已比较等效完整计划，采到另一牌骰结果','same-board-plan-other-observation':'已比较等效棋盘计划，采到另一牌骰且步数不同',
  'original-root-only':'仅有首动作记录'};
const tier=rec=>rec.margin===0?(rec.winner===rec.seat?.25:-.25):rec.margin;
const resultNames={higher:'两次均高于实走范围',lower:'两次均低于实走范围',equal:'两次均持平',overlap:'两组结果有重叠'};
function attribution(a,result){
  if(result!=='higher')return '两次复走尚不能把此处分差归为原搜索错误';
  if(a.decisionStatus==='only-one-action-in-search-menu')return '分叉处未进入搜索菜单';
  if(!a.owner)return '分叉处的决策证据不足';
  const v=a.owner;
  if(v.status==='complete-line-unseen')return '漏搜完整后续';
  if(v.status==='shared-graph-only')return '仅共享子图覆盖';
  if(['plan-visited-other-observation','equivalent-plan-other-observation','same-board-plan-other-observation'].includes(v.status))return '已比较公开计划，采样牌骰不同';
  const edge=v.exactPath??v.equivalentEnd;
  if(edge&&edge.rootEdge!==v.chosenRoot.rootEdge&&edge.rootEstimate<v.chosenRootValue)return '已搜到，本局牌骰下估值排序反了';
  if(edge)return '已到完整末态，估值归因有限';
  return '只有相似局面或证据不足';
}
function treeExplanation(a) {
  const v=a.owner??a.dieRoot;
  if(!v)return '缺少原树记录';
  if(a.decisionStatus==='only-one-action-in-search-menu')return '实际分叉处的搜索菜单只有实走一项';
  if(a.decisionStatus==='one-step-fallback')return '实际分叉处采用单步回退';
  const row=v.exactPath??v.equivalentEnd;
  const status=statusNames[v.status];
  if(row){
    const n=v.exactPathVisits||v.equivalentEndVisits;
    return status+' '+n+' 次。对应首分支估值 '+row.rootEstimate.toFixed(2)+'，实选分支 '+v.chosenRootValue.toFixed(2);
  }
  const obs=v.otherObservation??v.equivalentPlanOtherObservation??v.sameBoardPlanOtherObservation;
  if(obs)return status+'。公开计划访问 '+obs.edgeVisits+' 次，候选估值 '+obs.rootEstimate.toFixed(2)+'，实选 '+v.chosenRootValue.toFixed(2);
  return status+(v.verified?'。最长已访问前缀 '+v.visitedPrefix+'/'+v.length:'');
}
function selectedConfig() {
  const byId=new Map();
  for(const f of readdirSync(join(out,'selections')).filter(n=>n.endsWith('.json'))){
    for(const c of from('selections',f))for(const a of c.arms)if(a.arm!=='actual'){
      const k=[c.game,c.step,a.arm].join('/');
      if(byId.has(k))assert.deepEqual(a.path,byId.get(k).path);
      byId.set(k,{game:c.game,step:c.step,...a});
    }
  }
  return [...byId.values()];
}
const selections=selectedConfig();
for(const id of losses){
  const h=await history(id,r),seat=h.game.candidateSeat,other=1-seat,ledger=from('ledger','game-'+id+'.json');
  const byStep=new Map();
  const getTree=step=>{
    if(!byStep.has(step)){
      const f=join(out,'tree','g'+id+'-s'+step+'.json');byStep.set(step,existsSync(f)?read(f):null);
    }return byStep.get(step);
  };
  const natural=summary.games.find(x=>x.id===id);
  const item={id,seat,actual:natural.after.total,opponent:natural.before.total,terminalDiff:ledger.terminalDiff,
    startDiff:ledger.round2StartDiff,score:h.game.scores,note:highlights.notes[id],trials:[],screen:allScreens.filter(c=>c.game===id)};
  if(existsSync(join(out,'screen','exact-final'))){
    const name=readdirSync(join(out,'screen','exact-final')).find(n=>new RegExp('^game-'+id+'-s[0-9]+.json$').test(n));
    if(name){const f=from('screen','exact-final',name);item.lastDie={step:f.step,count:f.exactEndStates,
      historical:f.historical,best:f.best,path:'screen/exact-final/'+name};}
  }
  item.ending=screening.exactEndings.find(c=>c.game===id);
  function rows(rep,step,arm,method){
    for(const [i,sc] of rep.scores.entries())scoreRows.push([id,step,arm,method,rep.rep??'',i===seat?'新版':'旧版',...sc,sum(sc),rep.replay]);
  }
  rows({scores:h.game.scores,replay:'ledger/replays/game-'+id+'.json'},'','原局','原比赛');
  for(const rec of records.filter(x=>x.id===id)){
    const saved=readFileSync(join(out,rec.replay));assert.equal(hash(saved),rec.sha256);
    assert.equal(rec.margin,rec.totals[seat]-rec.totals[other]);assert.deepEqual(rec.scores.map(sum),rec.totals);
    rows(rec,rec.step,rec.arm,'原双方每动5秒');
  }
  for(const selected of selections.filter(c=>c.game===id)){
    const step=selected.step,m=decisionWindow(h,step);
    const get=arm=>records.filter(x=>x.id===id&&x.step===step&&x.arm===arm).sort((a,b)=>a.rep-b.rep);
    const controls=get('actual'),alts=get(selected.arm);
    if(partial&&(controls.length!==2||alts.length!==2||!getTree(step)))continue;
    assert.equal(controls.length,2);assert.equal(alts.length,2);
    for(const a of alts)assert.deepEqual(a.path,selected.path);
    const actual=h.replay.actions.slice(step,m.endStep),root=h.states[step];
    const wc=walk(h,r,step,selected.path),baseline=walk(h,r,step,actual);
    assert.equal(wc.endpoint,alts[0].endpoint);assert.equal(baseline.endpoint,controls[0].endpoint);
    assert.notEqual(wc.endpoint,baseline.endpoint,'Equivalent to actual at '+id+' '+step);
    const attr=attributeReplyPath(h.game,r,root,m,actual,selected.path,getTree);
    const vs=alts.map(tier),base=controls.map(tier);
    const result=Math.min(...vs)>Math.max(...base)?'higher':Math.max(...vs)<Math.min(...base)?'lower':
      (Math.max(...vs,...base)===Math.min(...vs,...base)?'equal':'overlap');
    const meanDiff=avg(alts.map(x=>x.margin))-avg(controls.map(x=>x.margin));
    const sourceFile=selected.source==='visited'?'visited/case-'+id+'-'+step+'.json':
      'screen/'+(['targeted','settlement','short-search'].includes(selected.source)?selected.source+'/':'')+'case-'+id+'-'+step+'.json';
    const sourceCase=from(sourceFile),screenRow=selected.source==='visited'?sourceCase.alternatives.find(a=>a.id===selected.index):sourceCase.alternatives.find(a=>a.index===selected.index);
    assert.deepEqual(screenRow.path,selected.path);
    const row={id,step,arm:selected.arm,source:selected.source,result,meanDiff,round:m.round,turn:m.turn+1,
      originalLabels:baseline.labels,labels:wc.labels,events:wc.events,actualEndpoint:baseline.endpoint,endpoint:wc.endpoint,
      reveals:wc.revealIndices,attr,attribution:attribution(attr,result),evidence:treeExplanation(attr),fast:[sourceCase.actual.fast.margin,screenRow.fast.margin],
      wide:[sourceCase.actual.wide.margin,screenRow.wide.margin],local:screenRow.fromLabel?{step:screenRow.step,from:screenRow.fromLabel,to:screenRow.toLabel}:null,
      sampleFile:sourceFile,controls:controls.map(compress),alts:alts.map(compress)};
    function compress(rec){return {rep:rec.rep,own:rec.totals[seat],other:rec.totals[other],margin:rec.margin,
      winner:rec.winner,score:rec.scores[seat],opponentScore:rec.scores[other],replay:rec.replay};}
    item.trials.push(row);allArms.push(row);
  }
  cases.push(item);
}
if(partial){
  for(const c of cases)console.log(c.id,c.trials.map(a=>[a.step,a.arm,a.result,a.controls.map(r=>r.margin),a.alts.map(r=>r.margin),a.evidence]));
  process.exit(0);
}
assert(cases.every(c=>c.trials.length>0));
const stats={games:losses.length,positions:allScreens.length,firsts:sum(allScreens.map(c=>c.legalFirst)),
  fast:sum(allScreens.map(c=>c.exactEndpointsFast)),wide:sum(allScreens.map(c=>c.exactEndpointsWide)),
  tested:allArms.length,roots:new Set(allArms.map(a=>a.id+'-'+a.step)).size,
  confirmed:allArms.filter(a=>a.result==='higher').length,replays:records.length,
  positiveGames:cases.filter(c=>c.trials.some(a=>a.result==='higher')).map(c=>c.id),
  byCause:Object.fromEntries([...new Set(allArms.filter(a=>a.result==='higher').map(a=>a.attribution))].map(cause=>
    [cause,allArms.filter(a=>a.result==='higher'&&a.attribution===cause).length]))};
save(join(out,'review.json'),{stats,populations:highlights.populations,cases});
csv('score-details.csv',['局','存档步(0起)','走法','记录','重复','方',...cols,'总分','存档'],scoreRows);
csv('comparison.csv',['局','存档步(0起)','替代','完整替代','实走净分1/2','替代净分1/2','平均净分增量','比较','归因','原树证据','首次分歧','负责决策的存档步','估值或覆盖证据'],
  allArms.map(a=>[a.id,a.step,a.arm,a.labels.join(' → '),a.controls.map(r=>r.margin).join('/'),a.alts.map(r=>r.margin).join('/'),a.meanDiff,resultNames[a.result],
    a.attribution,statusNames[(a.attr.owner??a.attr.dieRoot).status],a.attr.firstDifferingStep,a.attr.ownerStep,a.evidence]));
const show=(rows,seat)=>rows.map(x=>x.own+'–'+x.other+'（'+(x.margin===0?'顺位'+(x.winner===seat?'胜':'负'):signed(x.margin))+'）').join(' / ');
const pivots={
  1:{step:108,arm:'q19',message:'改走墨黑 3 入鹤之间，派家臣再升大名居室。两次都走成顺位胜，自己的家臣终分仍低于实走复测。收益还包括对方园丁从 27 分降到 23 分。'},
  5:{step:88,arm:'v10',message:'实走把家臣升到梅之间，再派一人到城门。改用同一枚墨黑 6 去御菊井，先拿珍珠母和印章，随后两盘都取得更高的园丁与武士分。'},
  6:{step:126,arm:'s240',message:'墨黑 6 进梅之间，接 3 铁演武场、派家臣和入松之间。两次均以 44 平按顺位获胜，园丁仍为 0 分。原局确实少了园丁，但这里也能靠武士和入城把总局面追回来。'},
  7:{step:120,arm:'s130',message:'从城外改走墨黑 1 入竹之间，两次本方同为 48 分，对手从 51 分降到 39 分。替代局少给对手 5 分园丁和 4 分家臣，本方武士也少 2 分。'},
  8:{step:145,arm:'r406',message:'第二轮庭园结算同付 4 钱，改走武士、1 铁演武场和灯笼。这条线补足后，两次自己的武士都是 12 分。第 83 步另有完整搜过却低估的御菊井方案，见下表。'},
  9:{step:108,arm:'r5649',message:'同付 4 钱并取象牙领地行，改投 5 铁场，接 4 粮山樱之庭，再派家臣、晋升大名居室。原局在 1 铁场结束此动。两次替代局本方武士 12 分、对手 8 分，实走复测对手武士均为 16 分。'},
  10:{step:44,arm:'s212',message:'同一枚墨黑 6 改入竹之间，经御菊井、3 铁演武场接家臣入松之间。两次都缩小败差，仍负 1 至 2 分。'}
};
let html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>公开局面对抗搜索 · 七场败局复盘</title><style>body{max-width:86rem;margin:2rem auto;padding:0 1rem;color:#1c322a;font:16px/1.6 system-ui}table{border-collapse:collapse;font-size:.92rem}th,td{padding:.35rem .6rem;border:1px solid #cad5cb;text-align:left}th{background:#eaf2ec}.scroll{overflow-x:auto;margin:.7em 0}a{color:#095b46}section{border-top:1px solid #b3c6bb;margin-top:1.3em}summary{cursor:pointer}h2{margin-bottom:.3em}</style><h1>七场败局的人物得分和同牌骰复盘</h1>';
html+='<p>新版七局园丁少 10 名，园丁分合计 67–109。武士 50–58，家臣 135–122。新版有 13 名家臣停在城门，每人只计 1 分。所有已派出的人物最终都有得分。第 7 局双方 49 分，旧版依终局顺位获胜。</p>';
html+='<p>'+link('ledger/index.html','逐枚人物、逐步变分与原比赛存档')+' · '+link('score-details.csv','原局和 5 秒分支的双方七项得分')+' · '+link('comparison.csv','逐条比较与归因')+' · '+link('seven-loss-review.zip','下载含重放与裁判的离线包')+'</p>';
html+='<p>存档步从 0 起。表内比分为新版–旧版，净分是两者之差。七局首轮均由公共开局引擎完成。对新版实际决策的第二、三轮共 '+stats.positions+' 个落骰局面，覆盖 '+stats.firsts+' 个合法首动作，抽取 '+stats.fast+' 个不同整动末态快速筛查，在 '+stats.wide+' 个末态上加宽复核。筛查的双方均用确定性行动链规划，分别为宽 16 / 2,200 节点和宽 48 / 12,000 节点。</p>';
html+='<p>正式复走固定该局面的原牌堆和每轮九颗骰子。先执行实走或指定的完整替代行动，再由原来的两席搜索引擎各用每整动 5 秒走到结算。抽牌必取原牌堆的下一张，走法改变可能让不同的人在不同时点拿到牌。两侧各独立走两次，终局范围严格分开才记为稳定改善。'+stats.roots+' 个局面正式比较了 '+stats.tested+' 条替代，'+stats.confirmed+' 条达到该条件。各分叉独立，增分不能相加。真正末手的穷举与两种筛查另列。</p>';
html+='<p>对照原档重建 '+treeAudit.dieRoots+' 次落骰搜索、'+treeAudit.extraSearches+' 次链内重搜及 '+treeAudit.roundEndSearches+' 次轮末结算搜索，核对各首动作访问与收益、选边、图估值及实际工作量。完整链须在一次已回传的模拟内走完，等效末态和其他随机观测另记。归因定位到分歧处实际采用的搜索或缓存计划；未记录的默认模拟动作不能用于证明搜索比较过这条线。固定牌骰上的排序反转仅说明这盘的选择。'+link('tree/evidence-summary.json','原树核验')+' · '+link('screen/summary.json','筛查与末手穷举')+' · '+link('screen/all-screen-scores.csv.gz','筛查双方逐项计分')+' · '+link('validation.json','终局存档独立复验')+' · '+link('review.json','结构化结果')+'</p>';
html+='<p>改善路线按原树证据分组：'+Object.entries(stats.byCause).map(([cause,n])=>esc(cause)+' '+n+' 条').join('，')+'。轮末庭园结算也参与正式复走。候选由宽度筛查、人物局部替换、原树已访问分支及短时搜索提名，改善比例仅适用于选去复走的这些方案。</p>';
html+='<p>对手能改变应手。第 7 局第 179 步，同一条替代若让对手照抄原末手，新版 52–49 赢；允许对手走最佳末手，则以 52–55 输，比原局 49 平顺位负还差。在第 7 局第 120 步和第 6 局第 126 步，另各有一条替代保留了双方后续每一步的行动与标签，能让新版单独多得 2 分。'+link('screen/original-tail/frozen-tail-report.json','固定双方原后续的对照与重放')+' · '+link('screen/original-tail/example-scores.csv','三例双方七项终分')+'</p>';
html+=table(['原局','终局','首轮结束园丁差 / 武士差','终局园丁差 / 武士差','5 秒复核的替代条数','严格改善数'],cases.map(c=>[c.id,c.actual+'–'+c.opponent,[c.startDiff[6],c.startDiff[5]].map(signed).join(' / '),[c.terminalDiff[6],c.terminalDiff[5]].map(signed).join(' / '),c.trials.length,c.trials.filter(a=>a.result==='higher').length]));
for(const c of cases){
  html+='<section id="game-'+c.id+'"><h2>第 '+c.id+' 局 · '+c.actual+'–'+c.opponent+'</h2><p>'+esc(c.note)+'</p>';
  html+=table(['原局',...cols,'合计'],[c.seat,1-c.seat].map((s,i)=>[i?'旧版':'新版',...c.score[s],sum(c.score[s])]));
  const pivot=pivots[c.id],key=c.trials.find(a=>a.step===pivot.step&&a.arm===pivot.arm);
  assert.equal(key?.result,'higher');
  html+='<p><strong>第 '+key.step+' 步 · '+esc(key.attribution)+'</strong>　'+esc(pivot.message)+' 实走复测 '+esc(show(key.controls,c.seat))+'，替代 '+esc(show(key.alts,c.seat))+'。'+esc(key.evidence)+'。</p>';
  if(c.lastDie)html+='<p>第 '+c.lastDie.step+' 步是全局最后一动。C++ 穷举 '+c.lastDie.count+' 个完整合法末态，实走已达到该处最高净分。'+link(c.lastDie.path,'穷举与最优重放')+'</p>';
  else html+='<p>第 '+c.ending.step+' 步是新版最后一动，对手还有一动。固定原牌骰检查全部 '+c.ending.coverage+' 个新版整动末态，对每个方案给出合法防守见证或穷举对手应招。新版实走能保证的净分 '+signed(c.ending.historical)+' 已达上限，同分也计入终局顺位。'+link('screen/two-die/case-'+c.id+'-'+c.ending.step+'.json','对抗上限证明与应手')+'</p>';
  const sorted=c.trials.slice().sort((a,b)=>a.step-b.step||b.meanDiff-a.meanDiff);
  html+=table(['整动起点 / 首次分歧步','替代','实走两次','替代两次','比较','实际分叉处的原搜索证据'],sorted.map(a=>[a.step+' / '+a.attr.firstDifferingStep,a.local?a.local.from+' → '+a.local.to:a.arm+' '+a.labels[0],show(a.controls,c.seat),show(a.alts,c.seat),resultNames[a.result],a.evidence]));
  for(const a of sorted){
    const decision=a.attr.ownerStep===undefined?'':('第 '+a.attr.ownerStep+' 步决定，');
    html+='<details><summary>第 '+a.step+' 步 '+a.arm+' · 完整行动、人物分与存档</summary><p>实走　'+esc(a.originalLabels.join(' → '))+'</p><p>替代　'+esc(a.labels.join(' → '))+'</p>';
    html+='<p>'+decision+'第 '+a.attr.firstDifferingStep+' 步出现分歧。'+esc(a.evidence)+'。宽 16、宽 48 的实走→替代净分分别为 '+a.fast.map(signed).join(' → ')+'、'+a.wide.map(signed).join(' → ')+'。</p>';
    const data=[...a.controls.map(x=>['实走',x]),...a.alts.map(x=>['替代',x])];
    html+=table(['走法','重复','方',...cols,'合计'],data.flatMap(([t,x])=>[[t,x.rep,'新版',...x.score,x.own],[t,x.rep,'旧版',...x.opponentScore,x.other]]));
    html+='<p>'+data.map(([t,x])=>link(x.replay,t+'重放 '+x.rep)).join(' · ')+' · '+link('tree/g'+c.id+'-s'+a.step+'.json','原落骰搜索树')+' · '+link(a.sampleFile,'筛查路径与得分')+'</p></details>';
  }
  html+='<p>'+link('ledger/game-'+c.id+'.json','逐原子步计分与每枚人物末值')+' · '+link('ledger/replays/game-'+c.id+'.json','原局存档')+'</p></section>';
}
html+='</html>\n';writeFileSync(join(out,'index.html'),html);
console.log(JSON.stringify(stats));
