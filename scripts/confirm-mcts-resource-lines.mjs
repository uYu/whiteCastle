import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { formatAction } from '../src/game/action-labels.ts';
import { uniformDecision } from './uct-uniform.ts';
import { loadPositions, matchDir, read, reviewDir, sha } from './mcts-resource-positions.mjs';

const mode = process.argv[2] ?? 'actual';
const saveDir = join(reviewDir, 'confirmations'), replayDir = join(reviewDir, 'replays');
mkdirSync(saveDir, {recursive:true});
mkdirSync(replayDir, {recursive:true});

async function confirm(p, arm, forced) {
  const build = read(join(matchDir, 'mcts-build.json')), cores = [];
  const rulesBytes = readFileSync(join(matchDir, 'rules.wasm'));
  assert.equal(sha(rulesBytes), build.rulesHash);
  const ref = await instantiateCore(rulesBytes);
  for (let seat = 0; seat < 2; seat++) {
    const stage = 'macro-' + (seat === p.game.candidateSeat ? 'after' : 'before');
    const bytes = readFileSync(join(matchDir, stage + '.wasm'));
    assert.equal(sha(bytes), build.builds[stage].wasmSha256);
    cores.push(await instantiateCore(bytes));
  }
  let s = p.root;
  const actions = p.replay.actions.slice(0, p.m.firstStep);
  const labels = [], rolls = {}, elapsed = [], drawn = [[], []];
  function play(a) {
    assert.ok(ref.actions(s).some(x => isDeepStrictEqual(x, a)));
    const next = ref.advance(s, a);
    if (next.round > s.round) {
      assert.deepEqual(next.bridges, p.futureDice[next.round]);
      rolls[next.round] = next.bridges;
    }
    for (let tier = 0; tier < 2; tier++) {
      const deck = s.decks[tier], remaining = next.decks[tier];
      const used = deck.length - remaining.length;
      assert(used >= 0);
      if (used) drawn[tier].push(...deck.slice(0, used).map(c => c.id));
      assert.deepEqual(remaining.map(c => c.id), deck.slice(used).map(c => c.id));
    }
    actions.push(a);
    s = next;
  }
  for (const a of forced) {
    assert.equal(s.turn, p.root.turn);
    assert.equal(s.round, p.root.round);
    labels.push(formatAction(s, a).label);
    play(a);
  }
  assert.ok(s.turn !== p.root.turn || s.round !== p.root.round || ['round','over'].includes(s.phase));
  while (s.phase !== 'over') {
    assert.ok(actions.length < 1800);
    if (s.phase === 'round') { play({type:'next'}); continue; }
    const d = uniformDecision(cores[s.actor], s, 5000);
    elapsed.push({step:actions.length, round:s.round, turn:s.turn, actor:s.actor, ms:d.elapsedMs,
      spentBefore:d.spentBeforeMs, spentAfter:d.spentAfterMs, cacheHit:d.cacheHit, iterations:d.iterations});
    play(d.action);
  }
  for (let round=p.root.round+1; round<=3; round++) assert.ok(rolls[round]);
  const scores = ref.scores(s), totals = scores.map(row => row.reduce((a,b) => a+b, 0));
  const margin = totals[p.m.seat] - totals[1-p.m.seat];
  const winner = totals[0] === totals[1] ? s.order[0] : Number(totals[1] > totals[0]);
  const stem = p.id+'-'+arm, replay = {...p.replay, actions};
  const replayFile = join(replayDir, stem+'.json');
  writeFileSync(replayFile, JSON.stringify(replay));
  const stored = read(replayFile);
  let check = newGame(stored.config);
  for (const a of stored.actions) check = ref.advance(check,a);
  assert.deepEqual(check, s);
  assert.deepEqual(ref.scores(check), scores);
  const target = join(saveDir, stem+'.json');
  writeFileSync(target+'.tmp', JSON.stringify({id:p.id, arm, game:p.m.game, seat:p.m.seat, firstStep:p.m.firstStep,
    forced, labels, scores, totals, margin, winner, rolls, drawn, elapsed, actionsVerified:actions.length,
    replay:'replays/'+stem+'.json', replaySha256:sha(readFileSync(replayFile))}));
  renameSync(target+'.tmp', target);
  console.log(stem, JSON.stringify(totals), margin);
}

const positions = await loadPositions();
if (mode === 'worker') {
  const id = process.argv[3], arm = process.argv[4];
  const p = positions.find(p => p.id === id);
  const base = arm.replace(/-repeat$/, '');
  const path = base === 'actual' ? p.actual : read(join(reviewDir,'shortlist',id+'.json')).find(x => x.arm===base).path;
  await confirm(p,arm,path);
} else {
  assert.ok(['actual','actual-repeat','shortlist','shortlist-repeat'].includes(mode));
  const tasks = positions.flatMap(p => (mode.startsWith('actual') ? [mode] :
    read(join(reviewDir,'shortlist',p.id+'.json')).map(x => x.arm + (mode.endsWith('-repeat') ? '-repeat' : ''))).map(arm => ({id:p.id,arm})))
    .filter(t => !existsSync(join(saveDir,t.id+'-'+t.arm+'.json')));
  const concurrency = Math.max(1, Math.min(4, Number(process.argv[3] ?? 3)));
  async function lane() {
    while (tasks.length) {
      const t = tasks.shift();
      await new Promise((done,fail) => {
        const child = spawn(process.execPath,[fileURLToPath(import.meta.url),'worker',t.id,t.arm],{stdio:'inherit'});
        child.on('error',fail);
        child.on('exit',code => code===0 ? done() : fail(new Error(t.id+' '+t.arm+' exit '+code)));
      });
    }
  }
  await Promise.all(Array.from({length:concurrency},lane));
}
