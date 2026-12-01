import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same,promisify} from 'node:util';
import {formatAction} from '../src/game/action-labels.ts';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {exactPositionKey} from './audit-mcts-resource-traces.mjs';
import {loadPositions,matchDir,read,sha} from './mcts-resource-positions.mjs';
import {uniformDecision} from './uct-uniform.ts';

const dir=resolve('outputs/mcts-continuation-ab-20261121/cases');
const script=fileURLToPath(import.meta.url);
const id='case-7-39';
const fixture=read(join(dir,id+'.json'));
const p=(await loadPositions()).find(x=>x.id===id);
const summary=read(join(dir,'summary.json')).cases.find(x=>x.id===id);
const frozen=read(join(matchDir,'mcts-build.json'));
const protocol=read(join(dir,'protocol.json'));
const inputBytes=(name)=>{
  const bytes=readFileSync(join(matchDir,name+'.wasm'));
  assert.equal(sha(bytes),name==='rules'?protocol.rules:frozen.builds[name].wasmSha256);
  return bytes;
};
const rules=await instantiateCore(inputBytes('rules'));
const finished=s=>s.turn!==p.root.turn||s.round!==p.root.round||s.phase==='over'||s.phase==='round';
const seven=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const totals=rows=>rows.map(row=>row.reduce((a,b)=>a+b,0));
function step(s,a) {
  assert.ok(rules.actions(s).some(x=>same(x,a)),'Illegal '+JSON.stringify(a));
  const next=rules.advance(s,a);
  for(const [index,deck] of s.decks.entries()) {
    const length=deck.length-next.decks[index].length;
    assert.ok(length>=0);
    assert.deepEqual(next.decks[index].map(c=>c.id),deck.slice(length).map(c=>c.id));
  }
  if(next.round!==s.round)assert.deepEqual(next.bridges,p.futureDice[next.round]);
  return next;
}
function loadReplay(file,expectedHash) {
  const bytes=readFileSync(join(dir,file));
  assert.equal(sha(bytes),expectedHash);
  const replay=JSON.parse(bytes);
  assert.deepEqual(replay.config,p.replay.config);
  assert.deepEqual(replay.actions.slice(0,p.m.firstStep),p.replay.actions.slice(0,p.m.firstStep));
  return replay;
}
function verify(file,expectedHash,path) {
  const replay=loadReplay(file,expectedHash);
  let s=newGame(replay.config);
  for(const a of replay.actions.slice(0,p.m.firstStep))s=rules.advance(s,a);
  assert.deepEqual(s,p.root);
  assert.deepEqual(replay.actions.slice(p.m.firstStep,p.m.firstStep+path.length),path);
  const draws=[[],[]],rolls={};
  for(const a of replay.actions.slice(p.m.firstStep)) {
    const next=step(s,a);
    s.decks.forEach((cards,t)=>draws[t].push(...cards.slice(0,cards.length-next.decks[t].length).map(c=>c.id)));
    if(next.round!==s.round)rolls[next.round]=next.bridges;
    s=next;
  }
  assert.equal(s.phase,'over');
  assert.deepEqual(rolls,Object.fromEntries(Object.entries(p.futureDice).filter(([round])=>Number(round)>p.root.round)));
  const scores=rules.scores(s),points=totals(scores);
  return {scores,totals:points,margin:points[p.m.seat]-points[1-p.m.seat],
    replay:file,sha256:expectedHash,draws,rolls,actions:replay.actions.length};
}
function loadArm(kind) {
  const name=kind==='original'?'访问领先':'配对复核';
  let first;
  for(const choice of fixture.choices.filter(c=>c.version==='after')) {
    const record=summary.picks.find(c=>c.version==='after'&&c.trial===choice.trial).paired;
    const comparison=record.comparisons.find(c=>c.key===name),edge=choice.review[kind];
    assert.equal(comparison.edge,edge);
    const replay=loadReplay(comparison.replay,comparison.sha256);
    const prefix=choice.trace.branches[edge].path;
    assert.equal(choice.trace.branches[edge].boundary,2);
    assert.deepEqual(replay.actions.slice(p.m.firstStep,p.m.firstStep+prefix.length),prefix);
    let s=p.root;
    const path=[],actions=[];
    while(!finished(s)) {
      const a=replay.actions[p.m.firstStep+path.length];
      const options=rules.actions(s);
      const next=step(s,a);
      const drawn=s.decks.flatMap((deck,t)=>deck.slice(0,deck.length-next.decks[t].length).map(c=>({tier:t,card:c.id})));
      actions.push({action:a,label:formatAction(s,a).label,source:path.length<prefix.length?'root-edge':'width48',
        optionCount:options.length,...(path.length>=prefix.length?{options:options.map(x=>({action:x,label:formatAction(s,x).label}))}:{}),drawn});
      path.push(a);s=next;
    }
    const endpoint=exactPositionKey(s);
    assert.deepEqual(path.slice(0,prefix.length),prefix);
    assert.ok(actions[prefix.length-1].drawn.length>0);
    const wide=verify(comparison.replay,comparison.sha256,path);
    assert.deepEqual(wide.scores,comparison.scores);assert.equal(wide.margin,comparison.margin);
    const diagnostics=choice.review.rows.find(row=>row.edge===edge);
    const evidence={trial:choice.trial,worlds:choice.review.worlds,visits:diagnostics.visits,treeMean:diagnostics.treeMean,
      pairedSamples:diagnostics.samples,meanTerminalMargin:diagnostics.meanMargin,pairedMeanGain:diagnostics.pairedDelta,
      pairedSE:diagnostics.pairedSE,treePriorWeight:diagnostics.priorWeight,
      decisionGain:diagnostics.decisionDelta};
    if(!first)first={kind,name,edge,prefix,path,actions,endpoint,holdout:[evidence],wide:{...wide,secondTrialReplay:null}};
    else {
      first.holdout.push(evidence);assert.equal(first.edge,edge);assert.deepEqual(first.path,path);assert.equal(first.endpoint,endpoint);
      assert.deepEqual(first.wide.scores,wide.scores);first.wide.secondTrialReplay=wide.replay;
    }
  }
  assert.ok(first?.wide.secondTrialReplay);
  return first;
}
const arms=['original','selected'].map(loadArm);
function existing(arm,trial) {
  const result=fixture.choices.find(c=>c.trial===trial&&c.endpoint===arm.endpoint);
  if(!result)return null;
  const old=loadReplay(result.mcts.replay,result.mcts.sha256);
  let s=p.root;for(const a of result.path)s=step(s,a);
  assert.equal(exactPositionKey(s),arm.endpoint);assert.ok(finished(s));
  const verified=verify(result.mcts.replay,result.mcts.sha256,result.path);
  assert.deepEqual(verified.scores,result.mcts.scores);
  const forcedEnd=p.m.firstStep+result.path.length;
  if(!same(result.path,arm.path)) {
    // If different action orders lead to an identical rule state, retain the
    // requested prefix and attach only the previously evaluated continuation.
    const parts=[...old.actions.slice(0,p.m.firstStep),...arm.path,...old.actions.slice(forcedEnd)];
    return {parts,reusedFrom:result.mcts.replay};
  }
  return {reusedFrom:result.mcts.replay,result:verified};
}
function archive(arm,trial,actions) {
  const file='replays/'+id+'-rerank-'+arm.kind+'-'+trial+'-5s.json';
  const payload=JSON.stringify({...p.replay,actions})+'\n';
  writeFileSync(join(dir,file),payload);
  return verify(file,sha(payload),arm.path);
}
async function fresh(arm,trial) {
  const cores=await Promise.all([0,1].map(i=>instantiateCore(inputBytes('macro-'+(i===p.game.candidateSeat?'after':'before')))));
  let s=p.root;for(const a of arm.path)s=step(s,a);
  assert.ok(finished(s));assert.equal(exactPositionKey(s),arm.endpoint);
  const actions=[...p.replay.actions.slice(0,p.m.firstStep),...arm.path];
  const budgets=[];
  while(s.phase!=='over'){
    assert.ok(actions.length<1700);
    const d=s.phase==='round'?null:uniformDecision(cores[s.actor],s,5000);
    const a=d?d.action:{type:'next'};
    if(d)budgets.push({actor:s.actor,round:s.round,turn:s.turn,before:d.spentBeforeMs,after:d.spentAfterMs});
    actions.push(a);s=step(s,a);
  }
  const result=archive(arm,trial,actions);assert.deepEqual(result.scores,rules.scores(s));
  return {...result,trial,reusedFrom:null,budgets};
}

const mode=process.argv[2]??'inspect';
if(mode==='inspect') {
  console.log(JSON.stringify(arms.map(a=>({kind:a.kind,edge:a.edge,prefix:a.prefix.length,endpoint:a.endpoint,completion:a.actions.slice(a.prefix.length),
    wide:a.wide.totals,reusable:[1,2].map(t=>existing(a,t)?.reusedFrom??null)})),null,2));
} else if(mode==='worker') {
  const arm=arms.find(a=>a.kind===process.argv[3]),trial=Number(process.argv[4]);assert.ok(arm&&[1,2].includes(trial));
  console.log(JSON.stringify(await fresh(arm,trial)));
} else {
  assert.equal(mode,'run');
  await Promise.all(arms.map(async arm=>{
    arm.fiveSeconds=await Promise.all([1,2].map(async trial=>{
      const saved=existing(arm,trial);
      if(saved)return {...(saved.result??archive(arm,trial,saved.parts)),trial,reusedFrom:saved.reusedFrom};
      const {stdout}=await promisify(execFile)(process.execPath,[script,'worker',arm.kind,String(trial)],{maxBuffer:2**20});
      return JSON.parse(stdout);
    }));
  }));
  const deltas=arms[1].fiveSeconds.map((r,i)=>r.margin-arms[0].fiveSeconds[i].margin);
  const output={id,actor:p.m.seat,firstStep:p.m.firstStep,seed:p.game.seed,scoreOrder:seven,sourceCase:'case-7-39.json',sourceSummary:'summary.json',
    measurement:{holdout:'Positive pairedMeanGain is the average change in simulated terminal score margin under the same sampled futures. pairedSE is its standard error. decisionGain also includes the prior tree evidence and the uncertainty adjustment.',
      wide:'Both branches use the archived real decks and rolls, with equal width-48 continuation.',
      fiveSeconds:'Both full-die endpoints use the original per-seat, 5-second controllers until terminal on the archived real decks and rolls.'},
    sources:{ruleWasm:protocol.rules,historicalControllerBySeat:[0,1].map(i=>frozen.builds['macro-'+(i===p.game.candidateSeat?'after':'before')].wasmSha256)},
    protocol:{completion:'The archived width-48 / 12,000-node policy completes each revealed prefix to the end of this die only. Each continuation starts fresh with the same original controllers and the live stored deck order and subsequent rolls.',
      budgetPerDieMs:5000,independentRunsPerArm:2},arms,pairedMarginChange:deltas};
  writeFileSync(join(dir,'rerank-audit.json'),JSON.stringify(output,null,2)+'\n');
  const rows=[['根选择','续弈','重复','计分方',...seven,'合计','存档']];
  for(const arm of arms) {
    for(const [method,trial,r] of [['宽48',1,arm.wide],...arm.fiveSeconds.map(r=>['5秒',r.trial,r])]) {
      for(const [seat,scores] of r.scores.entries())rows.push([arm.name,method,trial,seat===p.m.seat?'行动方':'对手',...scores,r.totals[seat],r.replay]);
    }
  }
  writeFileSync(join(dir,'rerank-scores.csv'),'\uFEFF'+rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
  const page=join(dir,'index.html'),html=readFileSync(page,'utf8');
  const links='<p><a href="rerank-audit.json">改选局面两条行动链的 5 秒续弈核验</a> · <a href="rerank-scores.csv">改选核验双方七项得分</a></p>';
  if(!html.includes('href="rerank-audit.json"')){
    assert(html.includes('</html>'));writeFileSync(page,html.replace('</html>',links+'</html>'));
  }
  console.log(JSON.stringify({fiveSecondMargins:arms.map(a=>a.fiveSeconds.map(r=>r.margin)),deltas}));
}
