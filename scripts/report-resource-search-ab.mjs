import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { newGame } from '../src/game/engine.ts';
import { formatAction } from '../src/game/action-labels.ts';

const out = resolve(process.argv[2]);
const read = name => JSON.parse(readFileSync(join(out,name),'utf8'));
const write = (name,text) => writeFileSync(join(out,name),text);
const protocol = read('protocol.json');
const frozenKey = ['before','after'].find(v=>protocol.hashes[v]===protocol.rulesHash);
const bytes = readFileSync(frozenKey ? join(out,frozenKey+'.wasm') : new URL('../src/game/wasm/white-castle.wasm', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), protocol.rulesHash);
const core = await instantiateCore(bytes);
const roles = ['after','before'], name = {after:'资源兑现候选',before:'冻结基线'};
const {components,resources} = protocol;
const count = (arr,predicate) => arr.filter(predicate).length;
const sum = arr => arr.reduce((s,v)=>s+v,0);
const mean = arr => sum(arr)/arr.length;
const scored = [{type:'garden',field:'gardeners'}, {type:'warrior',field:'warriors'}, {type:'gate',field:'courtiers'}, {type:'climb',field:'courtiers'}];
const scoreFields = new Set(scored.map(x=>x.type));
const category = m => m.main ? '人物推进' : m.resource ? '纯拿资源' : m.other ? '其他进展' : '无上述进展';
const rows = [], pure = [], gameData = [], macros = [], proposals = [];
const csv = (name,header,rows) => write(name,'\uFEFF'+[header,...rows].map(row=>row.map(cell=>'"'+String(cell??'').replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
const percent = (value,n) => (100*value/n).toFixed(1)+'%';
for(const task of protocol.games) {
  const g = read('games/game-'+task.id+'.json'), save = read(g.replayPath);
  assert.deepEqual(g.hashes,protocol.hashes);
  assert.equal(g.id,task.id); assert.equal(g.seed,task.seed);assert.equal(g.candidateSeat,task.candidateSeat);
  assert.deepEqual(save.config,{...protocol.config,seed:g.seed});
  let state = newGame(save.config);
  const resourceMoves = g.moves.filter(m=>m.resource);
  for(const move of resourceMoves) move.alternatives = [];
  for(let step=0; step<save.actions.length; step++) {
    const chosen = save.actions[step], m = resourceMoves.find(x=>step>=x.firstStep && step<x.endStep);
    if (m) {
      const offered = core.actions(state).filter(a=>scoreFields.has(a.type) && JSON.stringify(a)!==JSON.stringify(chosen));
      for(const a of offered) {
        const n = core.advance(state,a), before=state.players[m.seat], after=n.players[m.seat];
        const floorSum = player => sum(player.courtiers.map(c=>c.floor));
        if (scored.some(({field})=>after[field].length>before[field].length) || floorSum(after)>floorSum(before)) {
          m.alternatives.push({step,action:a,label:formatAction(state,a).label});break;
        }
      }
    }
    state = core.advance(state,chosen);
  }
  assert.equal(state.phase,'over'); assert.deepEqual(core.scores(state),g.scores);
  const all = [];
  for(const role of roles) {
    const seat = role==='after'?g.candidateSeat:1-g.candidateSeat;
    const mine = g.moves.filter(m=>m.seat===seat), subset=mine.filter(m=>m.resource);
    assert.equal(mine.length,9);
    for(const [i,m] of mine.entries()) {
      const following=mine.slice(i+1), positive=resources.filter((r,j)=>m.end.resources[j]>m.start.resources[j]);
      const sameSpend=x=>positive.some(r=>x.spent[resources.indexOf(r)]>0);
      m.conversion={netResourceTypes:positive, nextMain:following.length>0?following[0].main:null,
        nextMainSameResource:following.length>0?following[0].main&&sameSpend(following[0]):null,
        everSpent:following.some(sameSpend), laterMainSameResource:following.some(x=>x.main&&sameSpend(x))};
      const observed={game:g.id,seed:g.seed,role,ownTurn:i+1,...m};
      macros.push(observed);
      if(m.resource) pure.push(observed);
    }
    const p={id:g.id,seed:g.seed,role,seat,scores:g.scores[seat],total:g.totals[seat],win:g.winner===seat,
      perRound:[1,2,3].map(round=>count(subset,x=>x.round===round)),resource:subset.length,
      main:count(mine,x=>x.main),timing:mine.map(m=>m.coreMs),replay:g.replayPath};
    rows.push(p);all.push(p);
  }
  for (const m of g.moves.filter(m=>m.seat===g.candidateSeat)) {
    for (const d of g.decisions.filter(d=>d.step>=m.firstStep && d.step<m.endStep)) {
      const ds = d.diagnostics;
      const scope = d.step===m.firstStep ? '整动首决策' : ds?.replanning ? '连锁重规划' : null;
      if (!scope) continue;
      assert(Number.isInteger(ds.scoringCandidates) && [0,1].includes(ds.selectedScoringCandidate));
      assert(!ds.selectedScoringCandidate || ds.scoringCandidates>0);
      proposals.push({game:g.id,seed:g.seed,round:m.round,turn:m.turn+1,scope,step:d.step,
        additions:ds.scoringCandidates,selected:ds.selectedScoringCandidate,worlds:ds.worlds,compared:ds.comparedRoots,
        legal:ds.legalActions,wholeDieResult:category(m),
        chosen:d.action});
    }
  }
  const [current,base] = all;
  gameData.push({id:g.id,seed:g.seed,margin:current.total-base.total,resource:current.resource-base.resource,
    opening:current.perRound[0]-base.perRound[0],entries:all,replay:g.replayPath,actions:g.actionsVerified});
}
assert.equal(rows.length,20);assert.equal(macros.length,180);
const pairs=protocol.seeds.map(seed=>{
  const gs=gameData.filter(g=>g.seed===seed);
  assert.equal(gs.length,2);
  return {seed,games:gs.map(g=>g.id),margins:gs.map(g=>g.margin),meanMargin:mean(gs.map(g=>g.margin)),
    resourceDifference:mean(gs.map(g=>g.resource)),openingDifference:mean(gs.map(g=>g.opening))};
});
const summaries = roles.map(role=>{
  const players=rows.filter(p=>p.role===role), samples=pure.filter(m=>m.role===role), timing=players.flatMap(p=>p.timing).sort((a,b)=>a-b);
  return {role,wins:count(players,p=>p.win),meanScore:mean(players.map(p=>p.total)),meanItems:components.map((_,i)=>mean(players.map(p=>p.scores[i]))),
    resource:samples.length,byRound:[1,2,3].map(round=>count(samples,m=>m.round===round)),main:sum(players.map(p=>p.main)),
    nextAvailable:count(samples,m=>m.conversion.nextMain!==null),nextMainSameType:count(samples,m=>m.conversion.nextMainSameResource),
    laterMainSameType:count(samples,m=>m.conversion.laterMainSameResource),everSpent:count(samples,m=>m.conversion.everSpent),
    immediateAlternative:count(samples,m=>m.alternatives.length>0),finalResource:count(samples,m=>m.ownTurn===9),
    meanMs:mean(timing),p95Ms:timing[Math.ceil(.95*timing.length)-1],maxMs:timing.at(-1),
    over5000:count(timing,ms=>ms>5000),over5050:count(timing,ms=>ms>5050)};
});
const pairedMeans=[];
function sample(total,n) {
  if(n===5) {pairedMeans.push(total/5);return;}
  for(const p of pairs) sample(total+p.meanMargin,n+1);
}
sample(0,0);pairedMeans.sort((a,b)=>a-b);
const interval=[.025,.975].map(q=>pairedMeans[Math.floor(q*(pairedMeans.length-1))]);
const searchGroups = ['整动首决策','连锁重规划'].map(scope=>{
  const ds=proposals.filter(p=>p.scope===scope);
  return {scope,calls:ds.length,withAdditions:count(ds,p=>p.additions>0),additions:sum(ds.map(p=>p.additions)),
    selected:count(ds,p=>p.selected),selectedWithMain:count(ds,p=>p.selected&&p.wholeDieResult==='人物推进'),
    selectedWithFewWorlds:count(ds,p=>p.selected&&p.worlds<=1)};
});
assert.equal(searchGroups[0].calls,90);
csv('scoring-candidates.csv',['局','种子','轮','轮内行动号','搜索阶段','存档步','新增候选数','选中新增候选','完整情景数','合法首动作数量','参与比较首动作','实际完整行动归类'],
  proposals.map(p=>[p.game,p.seed,p.round,p.turn,p.scope,p.step,p.additions,p.selected,p.worlds,p.legal,p.compared,p.wholeDieResult]));
const result={summaries,pairs,searchGroups,meanMargin:mean(pairs.map(p=>p.meanMargin)),interval,
  gamesVerified:gameData.length,transitions:sum(gameData.map(g=>g.actions)),verifiedScoreComponents:rows.length*7};
write('summary.json',JSON.stringify(result,null,2)+'\n');
write('resource-decisions.json',JSON.stringify(pure,null,2)+'\n');
csv('scores.csv',['局','种子','版本','座位',...components,'总分','胜负','首轮纯资源','二轮纯资源','末轮纯资源','全局纯资源','回放'],
  rows.map(p=>[p.id,p.seed,name[p.role],p.seat,...p.scores,p.total,p.win?'胜':'负',...p.perRound,p.resource,p.replay]));
csv('pairs.csv',['种子','对局一','对局二','候选净分一','候选净分二','换座平均净分','每局纯资源次数差','每局首轮纯资源次数差'],
  pairs.map(p=>[p.seed,...p.games,...p.margins,p.meanMargin,p.resourceDifference,p.openingDifference]));
csv('moves.csv',['局','种子','版本','自己的第几动','轮','轮内双方行动号','分类','净增资源类型','下一动人物花同类资源','后续人物花同类资源','链内可即刻派人或晋升','核心毫秒','CPU毫秒','首步','结束步','动作链'],
  macros.map(m=>[m.game,m.seed,name[m.role],m.ownTurn,m.round,m.turn+1,category(m),m.conversion.netResourceTypes.join('/'),
    m.resource?m.conversion.nextMainSameResource:'',m.resource?m.conversion.laterMainSameResource:'',m.alternatives?.map(a=>a.label).join('/')??'',m.coreMs,m.cpuMs,m.firstStep,m.endStep,m.labels.join(' → ')]));
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function table(header,rows) {
  return '<table><thead><tr>'+header.map(v=>'<th>'+esc(v)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
}
const [a,b]=summaries, fix=v=>v.toFixed(2), rate=(v,d)=>v+'/'+d+'（'+percent(v,d)+'）';
const metrics=(label,fn)=>[label,...summaries.map(fn)];
let html='<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>AI 搜索十局对照</title><style>body{font:16px/1.7 system-ui;color:#172f29;max-width:1180px;margin:2rem auto;padding:0 1rem}h2{margin-top:2rem}table{font-size:14px;border-collapse:collapse;margin-bottom:1rem}td,th{border:1px solid #b9c8c0;padding:.35rem .55rem;text-align:right}td:first-child,th:first-child{text-align:left}th{background:#e4ede8}a{color:#135752}section{overflow-x:auto}</style><h1>资源兑现候选 · 十局换座对照</h1>';
html+='<p>候选为同一骰子、点位的不同后续保留一条本整动兑现资源的完整链，再比较终局净分。五个新种子各打两局并交换座位。普通难度，开局沿用网页随机骰标、井与演武场。双方每次完整骰子行动及连锁选择共享 5 秒，四局可并行，同局两席依次行动。</p>';
html+='<p>候选 '+a.wins+' 胜 '+b.wins+' 负，均分 '+fix(a.meanScore)+' 对 '+fix(b.meanScore)+'。每对取换座两局净分的平均，再在五个种子间平均，候选平均净分为 '+fix(result.meanMargin)+' 分。按种子对重采样的探索性 95% 区间为 ['+interval.map(fix).join(', ')+']。样本为五组开局。</p>';
html+='<p><a href="scores.csv">全十局双方七项得分</a> · <a href="moves.csv">180 次整动分类和消耗明细</a> · <a href="resource-decisions.json">逐次纯资源行动诊断</a> · <a href="pairs.csv">换座净分</a> · <a href="protocol.json">协议与版本哈希</a> · <a href="summary.json">汇总及验证计数</a></p>';
if (existsSync(join(out,'probes/summary.json'))) html+='<p><a href="probes/summary.json">旧档首轮资源局面专项探针</a> · <a href="before.wasm">冻结基线 Wasm</a> · <a href="after.wasm">资源兑现候选 Wasm</a></p>';
html+='<h2>整动与后续用途</h2><p>骰子行动链中获得过粮、铁、珍珠母、钱币或印章，且整链结束时均未派人、晋升、增加直接家族分或影响力、换卡、添灯笼或领取大名奖励，记为纯资源。后续花同类资源采用本次净增加的资源种类，逐小步观察后续自己的整动库存下降。支付或兑换都可导致下降，资源可以混用，这项指标描述实走衔接。链内替代只统计实际走到的小选择，当时 C++ 列为合法、执行一步便会派人或晋升。其他首骰和更深分支仍可能存在替代。</p>';
html+=table(['指标','资源兑现候选','冻结基线'],[metrics('纯资源整动',s=>rate(s.resource,90)),...[0,1,2].map(i=>metrics('第 '+(i+1)+' 轮纯资源',s=>rate(s.byRound[i],30))),
  metrics('人物推进',s=>rate(s.main,90)),metrics('有下一整动的纯资源样本',s=>s.nextAvailable),
  metrics('下一整动派人或晋升且花同类资源',s=>s.nextMainSameType+'/'+s.nextAvailable),
  metrics('后续任一整动花同类资源',s=>s.everSpent+'/'+s.nextAvailable),
  metrics('后续任一人物整动花同类资源',s=>s.laterMainSameType+'/'+s.nextAvailable),metrics('最后一动为纯资源',s=>s.finalResource),
  metrics('实际路径上曾有立即人物替代',s=>s.immediateAlternative+'/'+s.resource),metrics('整动平均 / P95 / 最大毫秒',s=>[s.meanMs,s.p95Ms,s.maxMs].map(fix).join(' / ')),
  metrics('整动超过 5000 / 5050 毫秒',s=>s.over5000+' / '+s.over5050)]);
html+='<h2>新增行动链的搜索结果</h2>'+table(['搜索阶段','决策数','出现新增链的次数','新增链总数','选中新增链的次数','选中后实走派人或晋升的次数'],searchGroups.map(s=>[s.scope,s.calls,s.withAdditions,s.additions,s.selected,s.selectedWithMain]));
html+='<p>选中新增链表示该次 C++ 搜索选定新增候选并提交它的当步操作。之后揭示信息可能触发重规划，同一首动作也可能对应多条完整链。<a href="scoring-candidates.csv">逐决策日志</a></p>';
if (existsSync(join(out,'probes/heldout-summary.json'))) {
  const sim=read('probes/heldout-summary.json');
  html+='<h2>旧局面在共同情景下的复评</h2><p>在原十局的四个首轮纯资源局面中，两次改走园丁。将两条完整路径代入相同的新牌序和未来骰子，后续双方沿用同一冻结续弈策略。每个局面 64 对模拟，区间描述该局面的抽样差异。这些模拟单独归档。</p>';
  html+=table(['旧局面种子','共同情景数','候选相对基线的终局净分差','配对 95% 区间'],
    sim.summaries.map(s=>[s.seed,s.worlds,fix(s.pairedMargin.mean),s.pairedMargin.interval95.map(fix).join(' 至 ')]));
  html+='<p><a href="probes/summary.json">原四个局面的完整决策对照</a> · <a href="probes/heldout-summary.json">复评与计分</a> · <a href="probes/heldout-samples.json">逐情景结果</a> · <a href="probes/heldout-simulation-replays.json.gz">全部模拟轨迹（gzip）</a></p>';
}
if (existsSync(join(out,'probes/selected-path.json'))) html+='<p>新对照第 1 局的存档第 68 步，候选选中新增链。同盘同预算复查时，两版都招募家臣并升至大名，候选在该整动还派出一名园丁，园丁项增加 5 分。<a href="probes/selected-path.json">候选入选记录、两版完整行动与逐项计分</a></p>';
html+='<h2>按开局种子配对</h2>'+table(['种子','候选第 0 席净分','候选第 1 席净分','平均净分','纯资源次数差/局'],pairs.map(p=>[p.seed,...p.margins,p.meanMargin,p.resourceDifference]));
html+='<h2>全部十局七项得分和回放</h2>';
for(const g of gameData) {
  html+='<section><h3>第 '+g.id+' 局 · 种子 '+g.seed+'</h3>'+table(['版本','座位',...components,'总分','胜负','纯资源（一 / 二 / 三轮）'],
    g.entries.map(p=>[name[p.role],p.seat,...p.scores,p.total,p.win?'胜':'负',p.perRound.join(' / ')]));
  html+='<p><a href="'+esc(g.replay)+'">本局可导入存档</a> · <a href="games/game-'+g.id+'.json">完整决策和计时</a></p></section>';
}
html+='<p>从磁盘回读十局，逐步比对当前 C++ 裁判、基线和候选的合法动作表与状态转移，共 '+result.transitions+' 步。各终分的 140 项计分完全一致。</p></html>';
write('index.html',html);
console.log(JSON.stringify(result,null,2));
