// Diagnostic only. Replay one archived prefix at a time, then ask the candidate
// for a single die. It never receives archived choices beyond the prefix.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';

const [dir, archive = 'outputs/triple-vs-5647a6f-5s-100-v1'] = process.argv.slice(2);
assert(dir, 'Usage: node --experimental-strip-types scripts/check-linked-robust.mjs BUILD [ARCHIVE]');
const load = (...path) => JSON.parse(readFileSync(join(...path)));
const build = load(dir, 'long-build.json');
assert(build.triple && build.robust && !build.contrast);
assert.deepEqual(build.versions, ['初始基线 5 秒', '稳健三动版 5 秒']);
assert.deepEqual(build.budgets, {before: 5000, after: 5000});
assert.deepEqual(build.difficulties, {before: 'normal', after: 'normal'});
const readCore = key => {
  const bytes = readFileSync(join(dir, key + '.wasm'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), build.builds[key].wasmSha256);
  const source = readFileSync(join(dir, key + '.cpp'));
  assert.equal(createHash('sha256').update(source).digest('hex'), build.builds[key].sourceSha256);
  return bytes;
};
assert.equal(build.builds.before.wasmSha256, '898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4');
const referee = await instantiateCore(readCore('before'));
const bytes = readCore('after');
const counters = ['trainingBatches', 'deepBatches', 'thirdBranches', 'validationBatches',
  'alternateBatches', 'changedByValidation', 'knownContinuations', 'validatedRoots',
  'replyTests', 'alternativeReplies', 'distinctReplies', 'distinctDice',
  'adaptiveFollows', 'riskAdjusted', 'trainedReplies', 'thirdOrLater'];

function prefix(id, ply) {
  const game = load(archive, 'games', 'game-' + id + '.json');
  const move = game.moves.filter(m => m.seat === game.candidateSeat)[ply - 1];
  assert(move.resource, 'Fixture is not a stock-only decision in the reference game');
  const save = load(archive, game.replayPath);
  let s = newGame(save.config);
  for (const a of save.actions.slice(0, move.firstStep)) s = referee.advance(s, a);
  assert.equal(s.phase, 'turn');
  assert.equal(s.steps, move.firstStep);
  assert.equal(s.actor, move.seat);
  return s;
}

function inspect(ai, s) {
  const snapshot = structuredClone(s);
  const choice = ai.choose(s);
  const d = choice.diagnostics;
  const t = Object.fromEntries(counters.map((name, i) => [name, ai.exports.triple_stat(i)]));
  for (const [k, n] of Object.entries(t)) assert(Number.isSafeInteger(n) && n >= 0, k);
  for (const k of ['changedByValidation', 'riskAdjusted']) assert(t[k] <= 1, k);
  assert.equal(t.trainingBatches + t.validationBatches, d.linkedWorlds);
  assert(t.deepBatches <= t.trainingBatches && t.thirdBranches <= d.followBranches);
  assert(t.alternateBatches <= t.validationBatches);
  assert.equal(t.validatedRoots, t.validationBatches ? 2 : 0);
  assert(t.validatedRoots <= d.linkedCandidates);
  assert(t.thirdOrLater <= t.alternativeReplies && t.alternativeReplies <= t.replyTests);
  assert(t.distinctDice <= t.distinctReplies && t.distinctReplies <= t.replyTests);
  assert(t.trainedReplies <= t.replyTests && t.adaptiveFollows <= t.replyTests);
  assert(t.replyTests <= 2 * t.validationBatches);
  const forecast = Array.from({length: 132}, (_, i) => ai.exports.robust_count(i));
  assert(forecast.every(n => Number.isSafeInteger(n) && n >= 0));
  const sum = line => line.reduce((a,b) => a+b, 0);
  assert(sum(forecast.slice(0, 66)) <= Math.min(t.replyTests, t.validationBatches));
  assert(sum(forecast.slice(66)) <= t.validationBatches);
  if (!t.validationBatches) {
    for (const key of counters.slice(8)) assert.equal(t[key], 0, key);
  }
  assert(d.allowanceMs >= 0 && d.allowanceMs <= d.remainingMs && d.remainingMs <= 5000);
  assert.deepEqual(s, snapshot);
  const legal = referee.actions(s);
  assert.deepEqual(ai.actions(s), legal);
  assert(legal.some(a => isDeepStrictEqual(a, choice.action)));
  return {...choice, stats: t, forecast};
}

async function probe(start, mode = 'full') {
  let clock = 0;
  // Use a deterministic clock for repeatability. Matches use real time.
  const ai = await instantiateCore(bytes, () => clock += .009);
  let s = structuredClone(start), elapsed = 0, placements = 0, hits = 0, replans = 0, first;
  for (let step = 0; s.turn === start.turn && s.round === start.round &&
      !['over', 'round'].includes(s.phase); ++step) {
    assert(step < 150 && s.actor === start.actor);
    const choice = inspect(ai, s);
    const {diagnostics: d, action, elapsedMs} = choice;
    if (!step) {
      first = choice;
      assert.equal(d.remainingMs, 5000);
      assert.equal(d.allowanceMs, 4400);
      assert.equal(d.comparedRoots, d.legalActions);
      if (mode === 'first') return first;
    } else if (d.cacheHit) {
      ++hits;
      assert.equal(choice.nodes, 0);
      assert.equal(d.allowanceMs, 0);
    } else if (d.allowanceMs > 0) {
      if (d.replanning) ++replans;
      assert(d.remainingMs < 5000 && elapsed + d.remainingMs <= 5001);
    }
    elapsed += elapsedMs;
    assert(elapsed <= 5001, 'Budget restarted within a die');
    if (action.type === 'place') ++placements;
    const next = referee.advance(s, action);
    assert.deepEqual(ai.advance(s, action), next);
    s = next;
    if (mode === 'invalidate' && !step) {
      // Change the public observation to invalidate the cached continuation.
      assert.equal(s.phase, 'resolve');
      const p = s.players[s.actor];
      p.food = p.food === 4 ? 3 : 4;
    }
  }
  assert.equal(placements, 1);
  if (s.phase === 'over') assert.deepEqual(ai.scores(s), referee.scores(s));
  return {first, hits, replans, elapsed, phase: s.phase};
}

const checks = [];
for (const [id, ply] of [[1, 6], [68, 1], [48, 3], [12, 3], [2, 3], [37, 5], [60, 6], [68, 7], [18, 9]]) {
  const s = prefix(id, ply);
  const {first, hits, replans, elapsed, phase} = await probe(s);
  const t = first.stats;
  if (ply <= 8) {
    // Every completed evaluation must reach our own second die. This also
    // verifies both finalists were actually run in every fresh world.
    const d = first.diagnostics;
    assert.equal(d.followBranches,
      t.trainingBatches * d.linkedCandidates + t.validationBatches * t.validatedRoots);
  }
  if (id === 1 || (id === 68 && ply === 1)) {
    const hidden = structuredClone(s);
    hidden.decks.forEach(deck => deck.reverse());
    hidden.rng = (hidden.rng ^ 0x4321abcd) >>> 0;
    assert.notDeepEqual(hidden.decks, s.decks);
    assert.deepEqual(await probe(hidden, 'first'), first, 'Hidden cards or RNG changed the initial search');
  }
  if (ply === 9) {
    assert.equal(phase, 'over');
    assert.equal(first.diagnostics.reason, 5);
    assert.equal(first.diagnostics.linkedWorlds, 0);
  }
  const replies = first.forecast.slice(0,66).flatMap((n,i) => n ? [i] : []);
  const dice = new Set(replies.map(k => Math.floor(k / 11)));
  assert(replies.length <= t.distinctReplies && dice.size <= t.distinctDice);
  checks.push({id, ply, hits, replans, elapsed, ...t, selectedReplies: replies.length,
    selectedDice: dice.size, selectedNext: first.forecast.slice(66).filter(Boolean).length});
}
console.table(checks.map(t => Object.fromEntries(
  ['id','ply','validationBatches','validatedRoots',...counters.slice(8),'selectedReplies',
    'selectedDice','selectedNext'].map(k => [k,t[k]]))));
assert(checks.some(t => t.hits && t.thirdBranches > 0));
assert(checks.some(t => t.adaptiveFollows > 0 && t.alternativeReplies > 0),
  'No follow-up tested after varying opponent replies');
assert(checks.some(t => t.trainedReplies > 0), 'No opponent policy from exploration');
// Before round end there is no intervening reroll. More than four distinct
// reply placements across two finalists implies one saw at least three.
const sameRound = checks.filter(t => t.ply % 3 !== 0);
assert(sameRound.some(t => t.thirdOrLater && t.distinctReplies > 4),
  'No third distinct placement in a same-round position');
assert(sameRound.some(t => t.distinctDice > 2),
  'No same-round finalist tested multiple dice');
assert(sameRound.some(t => t.selectedReplies > 2 && t.selectedDice > 1 && t.selectedNext > 1),
  'No varied reply and follow-up forecasts on the selected plan');
const forced = await probe(prefix(2, 3), 'invalidate');
assert(forced.replans > 0);
console.log('Replanned within one die', forced.elapsed, 'simulated ms,', forced.replans, 'replans');
