import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { formatAction } from '../src/game/action-labels.ts';
import { chooseOpeningLink } from './opening-link.ts';
import { uniformDecision } from './uct-uniform.ts';

const output = resolve(process.argv[2]);
const dir = name => join(output, name);
const read = name => JSON.parse(readFileSync(dir(name), 'utf8'));
function save(name, value) {
  const target = dir(name), temp = target + '.' + process.pid;
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n');
  renameSync(temp, target);
}
const hash = data => createHash('sha256').update(data).digest('hex');
const sum = xs => xs.reduce((a, b) => a + b, 0);
const resources = ['food','iron','pearl','coin','seal'];
const versions = ['before','after'];
const mcts = existsSync(dir('mcts-build.json')) ? read('mcts-build.json') : null;
const fixedOpening = mcts?.openingMode === 'frozen-prefix';
const decodePairedChoice = mcts?.sharedOpening && !fixedOpening
  ? (await import('./mcts-paired-choice.mjs')).decodePairedChoice : null;
const binaryIds = mcts ? Object.keys(mcts.builds) : versions;
const bytes = Object.fromEntries(binaryIds.map(id => [id, readFileSync(dir(id + '.wasm'))]));
const hashes = Object.fromEntries(binaryIds.map(id => [id, hash(bytes[id])]));
if (mcts) {
  for (const id of binaryIds) assert.equal(hashes[id], mcts.builds[id].wasmSha256);
}
const productionFile = new URL('../src/game/wasm/white-castle.wasm', import.meta.url);
const frozenRulesHash = existsSync(dir('protocol.json')) ? read('protocol.json').rulesHash : null;
const frozenRules = versions.find(v=>hashes[v]===frozenRulesHash);
const official = mcts ? readFileSync(dir('rules.wasm')) : frozenRules ? bytes[frozenRules] : readFileSync(productionFile);
if (mcts) assert.equal(hash(official),mcts.rulesHash);
const seeds = mcts?.seeds ?? [6112101, 6112102, 6112103, 6112104, 6112105];
const workers = mcts?.workers ?? 4;
const games = seeds.flatMap((seed, pair) => [0,1].map(candidateSeat => ({
  id: pair * 2 + candidateSeat + 1, seed, candidateSeat
})));
const components = ['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const spec = {seeds, games, workers, hashes, rulesHash:hash(official), components, resources, candidate:'资源兑现候选',
  config:{difficulty:'normal', humanFirst:true, dieSetup:'random-v1', yardSetup:'random'},
  completeDieBudgetMs:5000, method:'每个种子双方各执一席；每次完整骰子行动及连锁小选择共享 5 秒。每局独立 Wasm 实例，同局双方顺序搜索。各局开始选牌；记录全部合法操作与七项终分。'};
if (mcts) Object.assign(spec,{candidate:'MCTS 缓存与候选复用修复',routing:mcts.routing,
  source:'mcts-build.json',resourceDefinition:'完整骰子行动内五种资源有毛收入，且没有新增或晋升人物、家族分或影响力增加、新灯笼、换牌或新大名恩赏。开局选牌和轮末结算单独处理。'});
if (mcts?.sharedOpening) Object.assign(spec,{
  sharedOpening:true,
  candidate:mcts.candidate,
  versions:mcts.versions ?? ['旧版（缓存与候选复用已修复）','新版（扩展完整后续与配对终局复核）'],
  title:mcts.title ?? 'MCTS 完整后续与配对终局复核 · 十局换座对照',
});
const openingFiles = fixedOpening ? read('opening-prefixes/manifest.json') : null;
if (fixedOpening) {
  assert.deepEqual(openingFiles.seeds,seeds);
  assert.equal(openingFiles.openingSha256,hashes['opening-before']);
  assert.equal(openingFiles.rulesSha256,spec.rulesHash);
  assert.equal(openingFiles.completeDieBudgetMs,spec.completeDieBudgetMs);
  Object.assign(spec,{openingMode:mcts.openingMode,experiment:mcts.experiment,
    openingManifestHash:hash(readFileSync(dir('opening-prefixes/manifest.json'))),
    method:'每个种子用相同开局引擎完整下完一次选牌与首轮，双方每次完整骰子行动共享 5 秒。两场换座对局回放同一前缀，到达相同的第二轮起始局面才启用各自搜索。'});
}
function snapshot(state, seat) {
  const p = state.players[seat];
  return {resources:resources.map(r => p[r]), personnel:[p.courtiers.length, sum(p.courtiers.map(c => c.floor)), p.warriors.length, p.gardeners.length],
    point:p.point, influence:p.influence, lanterns:p.lanterns.length, card:p.card.id, favor:state.daimyo.taken.filter(i=>i===seat).length};
}
function isEnd(state, move) {
  return state.round !== move.round || state.turn !== move.turn || state.phase === 'round' || state.phase === 'over';
}
async function play(task) {
  const cores = Object.fromEntries(await Promise.all(binaryIds.map(async id => [id, await instantiateCore(bytes[id])])));
  const referee = await instantiateCore(official);
  const config = {...spec.config, seed:task.seed};
  const file=openingFiles?.files[task.seed];
  const prefix=file ? read('opening-prefixes/'+file.file) : null;
  if(prefix) {
    assert.equal(hash(readFileSync(dir('opening-prefixes/'+file.file))),file.sha256);
    assert.deepEqual(prefix.config,config);
  }
  let state = newGame(config), move;
  const actions = [], moves = [], decisions = [];
  const startTime = Date.now();
  const progress = () => save('live/' + task.id + '.json', {...task, moves:moves.length, step:actions.length, round:state.round, turn:state.turn, phase:state.phase, startTime});
  progress();
  while (state.phase !== 'over') {
    assert(actions.length < 1800);
    const seat = state.actor, version = seat === task.candidateSeat ? 'after' : 'before';
    if (!move && state.phase === 'turn') {
      move = {seat, version, round:state.round, turn:state.turn, firstStep:actions.length,
        start:snapshot(state, seat), gain:resources.map(()=>0), spent:resources.map(()=>0), labels:[], coreMs:0, wallMs:0, cpuMs:0};
    }
    let action;
    if (state.phase === 'round') action = {type:'next'};
    else {
      const clock = performance.now(), cpu = process.cpuUsage();
      let decision;
      if (!mcts) decision=cores[version].choose(state);
      else if (state.round===1 && prefix) {
        decision=prefix.decisions[actions.length];
        assert.equal(decision.seat,seat);
        assert.equal(decision.phase,state.phase);
        assert.equal(decision.step,actions.length);
      } else if (state.round===1) {
        decision=chooseOpeningLink(cores['opening-'+version],state,true);
        decision.search='opening-link';
      } else {
        const core=cores['macro-'+version];
        decision=uniformDecision(core,state,spec.completeDieBudgetMs);
        decision.search='stochastic-macro';
        if (decision.roots.length) {
          assert.equal(decision.rootVisits,decision.rootLeafVisits+sum(decision.roots.map(r=>r.visits)));
          if (version==='after' && decision.rootVisits===decision.rootLeafVisits) assert.equal(decision.fallback,1);
        }
        if (decision.reusedVisits) {
          const r=core.run(state,14).reader;
          assert.equal(r.n(),1);
          decision.rootPlans=r.n();
        }
      }
      // Frozen opening decisions retain the timing of the single recorded search.
      const cpuUsed = process.cpuUsage(cpu);
      const wallMs = decision.wallMs ?? performance.now()-clock;
      const cpuMs = decision.cpuMs ?? (cpuUsed.user+cpuUsed.system)/1000;
      if(decodePairedChoice && version==='after' && decision.search==='stochastic-macro' && decision.roots.length){
        const values=cores['macro-after'].run(state,21).reader.values;
        decision.pairedReview=decodePairedChoice(values);
      }
      if(mcts?.replyTrace && version==='after' && decision.search==='stochastic-macro' && decision.roots.length){
        const {op, fields}=mcts.replyTrace;
        const trace=cores['macro-after'].run(state,op).reader;
        assert.equal(trace.n(),1);
        decision.replySearch=Object.fromEntries(fields.map(field=>[field,trace.n()]));
        assert.equal(trace.index,trace.values.length);
      }
      if(mcts?.audit?.pairedDifferences && version==='after' && decision.search==='stochastic-macro' && decision.roots.length){
        const trace=cores['macro-after'].run(state,mcts.audit.pairedDifferences).reader;
        assert.equal(trace.n(),1);
        const node=trace.n(),reference=trace.n(),pairs=trace.n(),length=trace.n();
        const compared=[];
        for(let edge=0;edge<length;edge++) {
          const count=trace.n(),mean=trace.n(),error=trace.n();
          if(count)compared.push({edge,count,mean,error});
        }
        assert.equal(trace.index,trace.values.length);
        assert.equal(pairs,sum(compared.map(e=>e.count)));
        decision.pairedEndgames={node,reference,pairs,compared};
      }
      action = decision.action;
      decisions.push({step:actions.length, seat, version, round:state.round, turn:state.turn, phase:state.phase, wallMs, cpuMs, ...decision});
      if (move) {move.coreMs += decision.elapsedMs; move.wallMs += wallMs; move.cpuMs += cpuMs;}
    }
    if(prefix && state.round===1) assert.deepEqual(action,prefix.actions[actions.length]);
    const next = referee.advance(state, action);
    actions.push(action);
    if(prefix && state.round===1 && next.round===2) {
      assert.equal(actions.length,prefix.actions.length);
      const {log,...ruleState}=next;
      assert.equal(hash(JSON.stringify(ruleState)),prefix.round2StateHash);
    }
    if (move) {
      assert.equal(move.seat, seat);
      const old = snapshot(state, seat), end = snapshot(next, seat);
      for (let i=0; i<resources.length; i++) {
        const delta = end.resources[i] - old.resources[i];
        move.gain[i] += Math.max(0, delta);
        move.spent[i] += Math.max(0, -delta);
      }
      move.labels.push(formatAction(state, action).label);
      if (isEnd(next, move)) {
        move.end = end;
        move.endStep = actions.length;
        move.main = end.personnel.some((v,i)=>v>move.start.personnel[i]);
        move.other = end.point > move.start.point || end.influence > move.start.influence || end.lanterns > move.start.lanterns || end.card !== move.start.card || end.favor > move.start.favor;
        move.resource = !move.main && !move.other && move.gain.some(v=>v>0);
        moves.push(move);
        move = undefined;
      }
    }
    state = next;
    progress();
  }
  assert(!move);
  assert.equal(moves.length,18);
  for(const seat of [0,1]) assert.equal(moves.filter(m=>m.seat===seat).length,9);
  assert.equal(actions.filter(a=>a.type==='place').length,18);
  const scores = referee.scores(state), totals = scores.map(sum);
  const winner = totals[0] === totals[1] ? state.order[0] : Number(totals[1] > totals[0]);
  const saveData = {version:1, rulesVersion:2, config, actions};
  const replayPath = 'replays/game-' + task.id + '.json';
  save(replayPath, saveData);
  const replay = read(replayPath);
  let check = newGame(replay.config);
  for (const action of replay.actions) {
    const legal = referee.actions(check);
    assert(legal.some(a=>JSON.stringify(a)===JSON.stringify(action)));
    const next = referee.advance(check, action);
    for (const id of binaryIds) {
      assert.deepEqual(cores[id].actions(check), legal);
      assert.deepEqual(cores[id].advance(check, action), next);
    }
    check = next;
  }
  assert.deepEqual(check, state);
  for(const id of binaryIds) assert.deepEqual(cores[id].scores(check), scores);
  save('games/game-' + task.id + '.json', {...task, hashes, scores, totals, winner, actionsVerified:actions.length, replayPath, moves, decisions, startTime, endTime:Date.now()});
  console.log(JSON.stringify({game:task.id, scores:totals, winner:winner===task.candidateSeat?'after':'before', verified:actions.length}));
}
if (process.argv[3] === 'worker') {
  assert.deepEqual(read('protocol.json'), spec);
  await play(games[Number(process.argv[4])-1]);
} else {
  if (mcts) {
    if(mcts.sharedOpening) assert.equal(hashes['opening-before'],hashes['opening-after']);
    else assert.notEqual(hashes['opening-before'],hashes['opening-after']);
    assert.notEqual(hashes['macro-before'],hashes['macro-after']);
  } else assert.notEqual(hashes.before, hashes.after, 'The candidate and baseline must differ');
  for (const sub of ['games','replays','live']) mkdirSync(dir(sub), {recursive:true});
  if (existsSync(dir('protocol.json'))) assert.deepEqual(read('protocol.json'), spec);
  else save('protocol.json', spec);
  const pending = games.filter(g=>!existsSync(dir('games/game-' + g.id + '.json')));
  async function lane() {
    while (pending.length) {
      const task = pending.shift();
      await new Promise((done, fail) => {
        const child = spawn(process.execPath,[fileURLToPath(import.meta.url), output, 'worker', String(task.id)], {stdio:'inherit'});
        child.on('error', fail);
        child.on('exit', code=>code===0?done():fail(new Error('Game ' + task.id + ' exited ' + code)));
      });
    }
  }
  await Promise.all(Array.from({length:workers}, lane));
}
