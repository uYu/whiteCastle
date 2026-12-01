import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { Codec, encodeAction, instantiateCore } from '../src/game/wasm/bridge.ts';
import { newGame } from '../src/game/engine.ts';
import { loadPositions, read, reviewDir, sha } from './mcts-resource-positions.mjs';
import { loadReviewContinuation } from './mcts-resource-future.mjs';

const out=resolve('outputs/mcts-continuation-ab-20261121'), dir=join(out,'cases');
const renderOnly=process.argv.includes('--html-only');
const save=(name,x)=>{if(!renderOnly||name==='index.html')writeFileSync(join(dir,name),x);};
const json=(name,x)=>save(name,JSON.stringify(x,null,2)+'\n');
const lookup=join(mkdtempSync(join(tmpdir(),'wc-mcts-cases-')),'lookup');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/mcts-resource-alternatives.cpp','-o',lookup]);
const manifest=read(join(out,'mcts-build.json')), protocol=read(join(dir,'protocol.json'));
assert.equal(protocol.after,manifest.builds['macro-after'].wasmSha256);
assert.equal(protocol.before,manifest.builds['macro-before'].wasmSha256);
const bytes=readFileSync(join(out,'rules.wasm'));
assert.equal(sha(bytes),protocol.rules);
const rules=await instantiateCore(bytes);
const evaluate=await loadReviewContinuation(reviewDir);
const prev=read(join(reviewDir,'results.json'));
const cases=[],scores=[],byReview=[];
const fields=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const mean=xs=>sum(xs)/xs.length;
const fmt=x=>Number.isInteger(x)?String(x):x.toFixed(1);
const labels={before:'旧版',after:'新版'};
let verified=0;
function verifySaved(p,result) {
  const raw=readFileSync(join(dir,result.replay));
  assert.equal(sha(raw),result.sha256);
  const replay=JSON.parse(raw);
  assert.deepEqual(replay.actions.slice(0,p.m.firstStep),p.replay.actions.slice(0,p.m.firstStep));
  let s=newGame(replay.config);
  for(const a of replay.actions) s=rules.advance(s,a);
  assert.equal(s.phase,'over');
  assert.deepEqual(rules.scores(s),result.scores);
  assert.deepEqual(result.scores.map(sum),result.totals);
  verified++;
}
function scoreRows(p,c,method,result) {
  for(const [seat,row] of result.scores.entries()) {
    assert.equal(row.length,7);
    scores.push([p.id,c.trial,labels[c.version],method,seat===p.root.actor?'行动方':'对手',...row,sum(row),result.replay]);
  }
}
for(const p of await loadPositions()) {
  const run=read(join(dir,p.id+'.json')), initial=prev.find(x=>x.id===p.id);
  assert.deepEqual([run.rules,run.before,run.after],[protocol.rules,protocol.before,protocol.after]);
  const confirmed=initial.arms.find(a=>a.arm===initial.bestConfirmedArm);
  const encoded=new Codec(p.root).encode();
  const paths=run.choices.flatMap(c=>[c.path,...c.trace.branches.map(b=>b.path)]);
  const input=[encoded.length,encoded.join(' '),0,paths.length,...paths.map(path=>[path.length,...path.flatMap(encodeAction)].join(' '))].join('\n')+'\n';
  const keys=execFileSync(lookup,['--lookup'],{input,encoding:'utf8'}).trim().split('\n').map(Number);
  const picks=[];
  for(const c of run.choices) {
    const endpoint=keys.shift(), edgeKeys=keys.splice(0,c.trace.branches.length);
    assert.ok(endpoint>=0);
    const reached=new Set(), byGroup=new Map();
    for(const [i,b] of c.trace.branches.entries()) {
      if(b.visits<=0 || !b.prepared || edgeKeys[i]<0) continue;
      reached.add(edgeKeys[i]);
      if(!byGroup.has(b.group)) byGroup.set(b.group,new Set());
      byGroup.get(b.group).add(edgeKeys[i]);
    }
    const d=c.decisions[0];
    const info={trial:c.trial,version:c.version,first:c.labels[0],labels:c.labels,pure:c.pure,endpoint,
      visitedFirst:d.roots.filter(r=>r.visits>0).length,legalFirst:rules.actions(p.root).length,
      distinctEndpoints:reached.size,groupsWithVariants:[...byGroup.values()].filter(set=>set.size>=2).length,
      foundPriorBest:reached.has(confirmed.index),sameAsPriorBest:endpoint===confirmed.index,
      completedSearches:d.iterations,spentMs:c.decisions.at(-1).spentAfterMs,mcts:c.mcts,wide:c.wide};
    for(const [name,result] of [['原双方5秒续弈',c.mcts],['定量续弈',c.wide]]) {
      verifySaved(p,result);
      scoreRows(p,c,name,result);
    }
    if(c.review?.rows.slice(1).some(r=>r.samples>0) && c.review.original>=0 && c.review.selected>=0) {
      const review=c.review, comparisons=[];
      for(const [key,edge] of [['访问领先',review.original],['配对复核',review.selected]]) {
        const b=c.trace.branches[edge];
        assert.ok(b);
        if(key==='配对复核') {
          assert.ok(b.path.length>0);
          assert.deepEqual(c.path.slice(0,b.path.length),b.path);
        }
        const result=evaluate(p.root,b.path,{width:48,work:12000});
        assert.deepEqual(result.actions.slice(0,b.path.length),b.path);
        const filename='replays/'+p.id+'-review-'+c.trial+'-'+edge+'.json';
        const text=JSON.stringify({...p.replay,actions:[...p.replay.actions.slice(0,p.m.firstStep),...result.actions]})+'\n';
        save(filename,text);
        const scored={scores:result.scores,totals:result.totals,margin:result.margin,replay:filename,sha256:sha(text)};
        verifySaved(p,scored);
        scoreRows(p,c,key+'分支·定量续弈',scored);
        comparisons.push({key,edge,endpoint:edgeKeys[edge],...scored});
      }
      info.paired={prior:review.original,selected:review.selected,worlds:review.worlds,rollouts:review.rollouts,
        rows:review.rows.length,minPaired:Math.min(...review.rows.slice(1).map(r=>r.samples)),
        maxPaired:Math.max(...review.rows.slice(1).map(r=>r.samples)),
        comparisons,delta:comparisons[1].margin-comparisons[0].margin};
      byReview.push(info.paired);
    }
    picks.push(info);
  }
  assert.equal(keys.length,0);
  assert.equal(picks.length,4);
  cases.push({id:p.id,round:run.round,turn:run.turn+1,game:run.game,step:run.step,seat:run.seat,
    historical:initial.actualLabels[0],historicalMargins:initial.arms[0].reps.map(x=>x.margin),
    confirmedAlternative:confirmed.index,alternativeMargins:confirmed.reps.map(x=>x.margin),
    historicalImproved:initial.improved,picks});
}
function aggregate(version) {
  const items=cases.flatMap(c=>c.picks.filter(p=>p.version===version));
  const priorWins=cases.filter(c=>c.historicalImproved).flatMap(c=>c.picks.filter(p=>p.version===version));
  return {searches:items.length,pure:items.filter(p=>p.pure).length,
    meanNet5s:mean(items.map(p=>p.mcts.margin)),meanNetWide:mean(items.map(p=>p.wide.margin)),
    meanEndpoints:mean(items.map(p=>p.distinctEndpoints)),meanGroupsWithVariants:mean(items.map(p=>p.groupsWithVariants)),
    visitedFirst:sum(items.map(p=>p.visitedFirst)),legalFirst:sum(items.map(p=>p.legalFirst)),
    priorWinTrials:priorWins.length,priorWinSeen:priorWins.filter(p=>p.foundPriorBest).length,
    priorWinPicked:priorWins.filter(p=>p.sameAsPriorBest).length,
    maxSpentMs:Math.max(...items.map(p=>p.spentMs))};
}
const changed=byReview.filter(r=>r.prior!==r.selected);
const stats={before:aggregate('before'),after:aggregate('after'),review:{measured:byReview.length,
  switches:byReview.filter(r=>r.prior!==r.selected).length,better:byReview.filter(r=>r.delta>0).length,
  equal:byReview.filter(r=>r.delta===0).length,worse:byReview.filter(r=>r.delta<0).length,
  changedOnly:{count:changed.length,better:changed.filter(r=>r.delta>0).length,equal:changed.filter(r=>r.delta===0).length,
    worse:changed.filter(r=>r.delta<0).length,meanDelta:changed.length?mean(changed.map(r=>r.delta)):null},
  changes:byReview.map(r=>r.delta),meanDelta:byReview.length?mean(byReview.map(r=>r.delta)):null}};
const csv=(name,header,rows)=>save(name,'\uFEFF'+[header,...rows].map(row=>row.map(x=>'"'+String(x??'').replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
csv('scores.csv',['原局面','重复','版本','续弈','计分方',...fields,'总分','重放'],scores);
json('summary.json',{stats,cases});
const escape=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const table=(headers,rows)=>'<div class="scroll"><table><tr>'+headers.map(x=>'<th>'+escape(x)+'</th>').join('')+'</tr>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+escape(x)+'</td>').join('')+'</tr>').join('')+'</table></div>';
const link=(path,title)=>'<a href="'+escape(path)+'">'+escape(title)+'</a>';
let html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>六个原局面的 MCTS 复测</title><style>body{max-width:81rem;margin:2rem auto;padding:0 1rem;font:16px/1.65 system-ui;color:#1d332d}table{border-collapse:collapse;font-size:.91rem}td,th{padding:.35em .65em;border:1px solid #c8d4ce}th{background:#e9f2ec}a{color:#095e4b}.scroll{overflow-x:auto;margin:1em 0}h2{margin-top:2em}</style><h1>六个原局面的 MCTS 复测</h1>';
html+='<p>从原存档恢复行动前的完整局面，各版本独立选择两次。每个完整骰子行动共用 5 秒。裁判沿用原两层牌堆，核对每次抽牌和跨轮九颗骰子。两次运行交替新旧顺序。原双方 5 秒续弈保留当时的两席搜索版本，从下一动重新开始。同一次复测中，若整动末态完全相同，两边共享该局后续。另以双方相同的定量策略（宽 48，每动 12,000 节点）复核，便于区分选招与后续搜索的计时波动。下表比分均为行动方在前。</p>';
html+=table(['版本','选择次数','纯拿资源','完整根边的不同整动末态均数','平均有多种整动末态的首动作数','5 秒续弈平均净分','定量续弈平均净分'],Object.entries(stats).filter(([k])=>k!=='review').map(([k,s])=>[labels[k],s.searches,s.pure,fmt(s.meanEndpoints),fmt(s.meanGroupsWithVariants),fmt(s.meanNet5s),fmt(s.meanNetWide)]));
html+='<p>根边覆盖只计入根节点实际访问且该段动作可在原牌序直接走到整动结束的不同末态。揭牌后需要继续搜索的子树未计入。复核前后比较使用同一棵新版树，同一实际牌骰，先强制执行两种决策各自选中的公开行动串，再用定量策略走到终局。'+link('scores.csv','全部逐项计分')+' · '+link('summary.json','比较指标与逐局结果')+'</p>';
for(const c of cases) {
  html+='<h2>原第 '+c.game+' 局，第 '+c.step+' 步（从 0 起）</h2><p>第 '+c.round+' 轮双方第 '+c.turn+' 动。原存档实走为 '+escape(c.historical)+'，上次实走两次复核净分为 '+c.historicalMargins.join('、')+'。替代 #'+c.confirmedAlternative+' 两次为 '+c.alternativeMargins.join('、')+'。</p>';
  html+=table(['重复','版本','实际执行的完整行动','纯拿资源','根边不同末态','访问首动作 / 合法','上次替代已在根边走完','5 秒续弈','定量续弈'],c.picks.map(p=>[p.trial,labels[p.version],p.labels.join(' → '),p.pure?'是':'否',p.distinctEndpoints,p.visitedFirst+' / '+p.legalFirst,p.foundPriorBest?'是':'否',p.mcts.own+'–'+p.mcts.other,p.wide.own+'–'+p.wide.other]));
  const reviewed=c.picks.filter(p=>p.paired);
  html+='<p>'+link(c.id+'.json','逐步选择、搜索访问和每条候选的配对分差')+'</p>';
  if(reviewed.length)html+=table(['重复','复核候选数','各挑战走法的配对情景数','改变原选边','访问领先走法净分','复核选中走法净分','净分变化（定量续弈）'],reviewed.map(p=>[p.trial,p.paired.rows,p.paired.minPaired+'–'+p.paired.maxPaired,p.paired.selected===p.paired.prior?'否':'是',...p.paired.comparisons.map(x=>x.margin),p.paired.delta]));
  if(reviewed.some(p=>p.paired.selected!==p.paired.prior)&&existsSync(join(dir,'rerank-audit.json'))) {
    const audit=read(join(dir,'rerank-audit.json'));
    if(audit.id===c.id) {
      const pair=(scores)=>scores[audit.actor]+'–'+scores[1-audit.actor];
      html+='<h3>改选后用原双方每动 5 秒续弈</h3>'+table(['行动链','定量续弈','5 秒第一次','5 秒第二次'],
        audit.arms.map(arm=>[arm.name,pair(arm.wide.totals),...arm.fiveSeconds.map(r=>pair(r.totals))]));
      html+='<p>象牙线在揭牌后还有两个合法选择。沿用定量策略选出的“谒见 · 派家臣到城门”完成整动后，双方按原 MCTS 续弈。珊瑚线在揭牌时已完成整动。两次改选的 5 秒续弈净分变化分别为 '+audit.pairedMarginChange.map(fmt).join('、')+' 分。'+link('rerank-audit.json','完整比较与重放')+' · '+link('rerank-scores.csv','双方七项得分')+'</p>';
    }
  }
  html+='<details><summary>双方逐项终分与可重放存档</summary>'+table(['重复','版本','续弈','计分方',...fields,'合计'],scores.filter(r=>r[0]===c.id).map(r=>r.slice(1,-1)))+'<p>'+[...new Set(scores.filter(r=>r[0]===c.id).map(r=>r.at(-1)))].map(path=>link(path,path.split('/').at(-1))).join(' · ')+'</p></details>';
}
if(existsSync(join(dir,'rerank-audit.json'))) html+='<p>'+link('rerank-audit.json','改选局面两条行动链的 5 秒续弈核验')+' · '+link('rerank-scores.csv','改选核验双方七项得分')+'</p>';
save('index.html',html+'</html>\n');
assert.equal(cases.length,6);
assert.equal(stats.before.searches,12);
assert.equal(stats.after.searches,12);
assert.ok(verified>=48);
json('validation.json',{verified:true,caseCount:cases.length,searches:24,scoreTables:verified,scoreRows:scores.length,uniqueReplays:new Set(scores.map(r=>r.at(-1))).size,
  rules:protocol.rules,before:protocol.before,after:protocol.after,completeAt:new Date().toISOString()});
console.log(JSON.stringify(stats));
