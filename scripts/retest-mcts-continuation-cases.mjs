import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { formatAction } from '../src/game/action-labels.ts';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { macroTrace } from './macro-mcts.ts';
import { uniformDecision } from './uct-uniform.ts';
import { loadPositions, matchDir, read, reviewDir, sha } from './mcts-resource-positions.mjs';
import { exactPositionKey } from './audit-mcts-resource-traces.mjs';
import { loadReviewContinuation } from './mcts-resource-future.mjs';

const out = resolve('outputs/mcts-continuation-ab-20261121');
const casesDir = join(out, 'cases');
const replayDir = join(casesDir, 'replays');
const script = fileURLToPath(import.meta.url);
const ids = ['case-4-78','case-6-109','case-7-39','case-7-45','case-8-73','case-10-204'];
const sum = row => row.reduce((a,b) => a+b, 0);
const write = (file, value) => writeFileSync(file, JSON.stringify(value)+'\n');

async function loadCore(dir, name, hash) {
  const bytes = readFileSync(join(dir,name+'.wasm'));
  assert.equal(sha(bytes),hash,name);
  return instantiateCore(bytes);
}

function checkedStep(rules, p, s, a) {
  assert.ok(rules.actions(s).some(x => same(x,a)), 'Illegal move '+JSON.stringify(a));
  const next = rules.advance(s,a);
  // Both physical decks always lose a prefix. A new round resets to the
  // original nine dice even when different rooms or cards were taken.
  s.decks.forEach((deck,tier) => {
    const left = next.decks[tier], used = deck.length-left.length;
    assert.ok(used >= 0);
    assert.deepEqual(left.map(c=>c.id),deck.slice(used).map(c=>c.id));
  });
  if(next.round !== s.round) assert.deepEqual(next.bridges,p.futureDice[next.round]);
  return next;
}

function isPure(start, end, gained) {
  const seat = start.actor, p = start.players[seat], q = end.players[seat];
  return gained && q.gardeners.length<=p.gardeners.length && q.warriors.length<=p.warriors.length &&
    q.courtiers.length<=p.courtiers.length && sum(q.courtiers.map(x=>x.floor))<=sum(p.courtiers.map(x=>x.floor)) &&
    q.point<=p.point && q.influence<=p.influence && q.lanterns.length<=p.lanterns.length && q.card.id===p.card.id &&
    end.daimyo.taken.filter(x=>x===seat).length<=start.daimyo.taken.filter(x=>x===seat).length;
}

async function choose(p, version, trial, rules, build) {
  const stage = 'macro-'+version, core = await loadCore(out, stage, build.builds[stage].wasmSha256);
  const path = [], labels = [], decisions = [];
  let s=p.root, trace, review, gained=false;
  do {
    assert.equal(s.actor,p.root.actor);
    const d=uniformDecision(core,s,5000);
    assert.equal(d.remainingBeforeMs,Math.max(0,5000-d.spentBeforeMs));
    assert.ok(d.allocatedMs<=d.remainingBeforeMs && d.spentAfterMs>=d.spentBeforeMs);
    if(decisions.length) assert.equal(d.spentBeforeMs, decisions.at(-1).spentAfterMs);
    else {
      assert.equal(d.spentBeforeMs,0);
      trace=macroTrace(core,s);
      if(version==='after') {
        const {decodePairedChoice}=await import('./mcts-paired-choice.mjs');
        review=decodePairedChoice(core.run(s,21).reader.values);
      }
    }
    const next=checkedStep(rules,p,s,d.action);
    assert.deepEqual(core.advance(s,d.action),next);
    gained ||= ['food','iron','pearl','coin','seal'].some(k=>next.players[s.actor][k]>s.players[s.actor][k]);
    path.push(d.action);
    labels.push(formatAction(s,d.action).label);
    decisions.push(d);
    assert.ok(path.length<500);
    s=next;
  } while(s.round===p.root.round && s.turn===p.root.turn && s.phase!=='over' && s.phase!=='round');
  return {version,trial,path,labels,decisions,trace,review,pure:isPure(p.root,s,gained),endpoint:exactPositionKey(s)};
}

// The historical two controllers have no access to either experimental root
// search. Starting fresh on the next die holds both continuation policies fixed.
async function continueMcts(p, choice, rules, frozen) {
  const cores = [];
  for(let seat=0;seat<2;seat++) {
    const name='macro-'+(seat===p.game.candidateSeat?'after':'before');
    cores.push(await loadCore(matchDir,name,frozen.builds[name].wasmSha256));
  }
  let s=p.root;
  for(const a of choice.path) s=checkedStep(rules,p,s,a);
  assert.equal(exactPositionKey(s),choice.endpoint);
  const tail=[];
  while(s.phase!=='over') {
    assert.ok(tail.length<1600);
    const a=s.phase==='round'?{type:'next'}:uniformDecision(cores[s.actor],s,5000).action;
    tail.push(a);
    s=checkedStep(rules,p,s,a);
  }
  return {tail,scores:rules.scores(s)};
}

function archive(p, choice, method, result, rules) {
  const tag=p.id+'-'+choice.version+'-'+choice.trial+'-'+method;
  const actions=[...p.replay.actions.slice(0,p.m.firstStep),...choice.path,...result.tail];
  const file='replays/'+tag+'.json';
  write(join(casesDir,file),{...p.replay,actions});
  const saved=read(join(casesDir,file));
  let check=newGame(saved.config);
  for(const a of saved.actions.slice(0,p.m.firstStep)) check=rules.advance(check,a);
  assert.deepEqual(check,p.root);
  for(const a of saved.actions.slice(p.m.firstStep)) check=checkedStep(rules,p,check,a);
  assert.equal(check.phase,'over');
  assert.deepEqual(rules.scores(check),result.scores);
  const totals=result.scores.map(sum);
  return {scores:result.scores,totals,margin:totals[p.root.actor]-totals[1-p.root.actor],
    own:totals[p.root.actor],other:totals[1-p.root.actor],actions:actions.length,replay:file,sha256:sha(readFileSync(join(casesDir,file)))};
}

async function worker(id, index) {
  const p=(await loadPositions()).find(p=>p.id===id);
  const build=read(join(out,'mcts-build.json')), frozen=read(join(matchDir,'mcts-build.json'));
  assert.equal(build.rulesHash,frozen.rulesHash);
  assert.equal(build.builds['macro-before'].wasmSha256,frozen.builds['macro-after'].wasmSha256);
  const rules=await loadCore(out,'rules',build.rulesHash);
  const wide=await loadReviewContinuation(reviewDir);
  const choices=[];
  for(const trial of [1,2]) {
    const order=(trial+index)%2 ? ['before','after'] : ['after','before'];
    // Each arm makes its own live decisions, including choices following a draw.
    const pair=[];
    for(const version of order) {
      const choice=await choose(p,version,trial,rules,build);
      pair.push(choice);
      console.log(id,trial,version,'chosen',choice.labels.join(' → '));
    }
    const byState=new Map();
    for(const choice of pair) {
      const deterministic=wide(p.root,choice.path,{width:48,work:12000});
      assert.deepEqual(deterministic.actions.slice(0,choice.path.length),choice.path);
      choice.wide=archive(p,choice,'wide',{tail:deterministic.actions.slice(choice.path.length),scores:deterministic.scores},rules);
      if(!byState.has(choice.endpoint)) byState.set(choice.endpoint,await continueMcts(p,choice,rules,frozen));
      choice.mcts=archive(p,choice,'5s',byState.get(choice.endpoint),rules);
      choices.push(choice);
      console.log(id,trial,choice.version,choice.labels[0],choice.mcts.margin,choice.wide.margin);
    }
  }
  choices.sort((a,b)=>a.trial-b.trial||Number(a.version==='after')-Number(b.version==='after'));
  write(join(casesDir,p.id+'.json'),{id,game:p.m.game,step:p.m.firstStep,seat:p.m.seat,round:p.root.round,turn:p.root.turn,
    seed:p.game.seed,actual:p.actual,originalScores:p.game.scores,rootDigest:exactPositionKey(p.root),
    rules:build.rulesHash,before:build.builds['macro-before'].wasmSha256,after:build.builds['macro-after'].wasmSha256,choices});
}

if(process.argv[2]==='worker') {
  await worker(process.argv[3],ids.indexOf(process.argv[3]));
} else {
  mkdirSync(replayDir,{recursive:true});
  const build=read(join(out,'mcts-build.json'));
  const frozen=read(join(matchDir,'mcts-build.json'));
  write(join(casesDir,'protocol.json'),{cases:ids,trials:2,budgetMs:5000,
    before:build.builds['macro-before'].wasmSha256,after:build.builds['macro-after'].wasmSha256,
    rules:build.rulesHash,continuation:[frozen.builds['macro-before'].wasmSha256,frozen.builds['macro-after'].wasmSha256],
    controls:'Alternate arm order by trial and case. Two fresh searches per version and case. Fixed actual decks and subsequent rolls. From next die, original per-seat MCTS at 5s and deterministic width 48 work 12000. Reuse 5s tail within a pair only on identical full rule state including steps and RNG.',
    matchSeeds:[6112301,6112302,6112303,6112304,6112305],matchGames:10,matchBudgetMs:5000});
  const work=ids.slice();
  async function lane() {
    while(work.length) {
      const id=work.shift();
      await new Promise((done,fail)=>{
        const child=spawn(process.execPath,[script,'worker',id],{stdio:'inherit'});
        child.once('error',fail);
        child.once('exit',(code,signal)=>code===0?done():fail(Error(id+' '+(signal??code))));
      });
    }
  }
  await Promise.all(Array.from({length:Math.min(4,Math.max(1,Number(process.argv[2]??3)))},lane));
}
