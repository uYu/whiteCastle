// Preflight only. Use the real C++ rules and a deterministic advancing clock
// so that comparing observations does not depend on machine load.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { core, DEFAULT_CONFIG, newGame } from './native-runtime.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';

const [dir] = process.argv.slice(2);
assert(dir, 'Usage: node --experimental-strip-types scripts/check-linked-triple.mjs BUILD_DIRECTORY');
const bytes = readFileSync(join(dir, 'after.wasm'));
const counters = ['trainingBatches', 'deepBatches', 'thirdBranches', 'validationBatches',
  'alternateBatches', 'changedByValidation', 'knownContinuations', 'validatedRoots'];

const chain=JSON.parse(readFileSync(join(dir,'long-build.json'),'utf8')).chain;
if(chain) counters.push('extraChains','reconsidered','rescueBatches','rescued',
  'validationCuts','finalActive','rescuedWin','chainWin');

function fixture(turn) {
  let s = newGame({ ...DEFAULT_CONFIG, seed: 37013, difficulty: 'normal' });
  for (let i = 0; i < 150; i++) {
    if (s.phase === 'turn' && s.turn === turn) return s;
    s = core.advance(s, core.actions(s)[0]);
  }
  assert.fail('Could not reach a die boundary');
}

// Two legal right-side placements, both followed by choices from the well.
// Keep initiative unambiguous across the round boundary. No card is revealed.
function boundary(round, leads) {
  const s = fixture(5);
  s.round = round;
  s.well = [{ kind: 'resource', n: 3 }];
  s.bridges = { coral: [], black: [], white: [] };
  for (const color of ['coral', 'black']) {
    s.bridges[color].push({ id: round + '-' + color + '-2', color, value: 1, position: 2 });
  }
  for (const [seat, p] of s.players.entries()) {
    p.food = p.iron = p.pearl = p.coin = p.seal = 0;
    p.influence = (seat === s.actor) === leads ? 20 : 0;
    p.gardeners = [];
  }
  assert.equal(core.actions(s).length, 2);
  return s;
}

function decision(ai, s) {
  const snapshot = structuredClone(s);
  const result = ai.choose(s);
  const stats = Object.fromEntries(counters.map((name, i) => [name, ai.exports.triple_stat(i)]));
  for (const [name, n] of Object.entries(stats)) assert(Number.isSafeInteger(n) && n >= 0, name);
  const d = result.diagnostics;
  assert.equal(d.linkedWorlds, stats.trainingBatches + stats.validationBatches);
  assert(stats.deepBatches <= stats.trainingBatches);
  assert(stats.alternateBatches <= stats.validationBatches);
  assert([0, 1].includes(stats.changedByValidation));
  if (chain) {
    assert([0, 2, 3, 4].includes(stats.validatedRoots));
    assert.equal(!!stats.validationBatches, !!stats.validatedRoots);
    if (stats.validationBatches) assert(stats.finalActive >= 2);
    assert.equal(stats.finalActive + stats.validationCuts, stats.validatedRoots);
    assert(stats.rescued <= stats.reconsidered);
    assert(!stats.rescuedWin || stats.rescued);
    assert(!stats.chainWin || stats.extraChains);
    if (d.candidates && (s.phase === 'turn' || d.replanning)) {
      const stage = Array.from({length:d.candidates},(_,i)=>ai.exports.chain_path(i,-1));
      assert.deepEqual(stage.filter(x=>x===4),[4]);
      assert(stage.every(x=>x>=0 && x<=4));
      assert.equal(ai.exports.chain_path(d.candidates,-1),-1);
    }
  } else {
    assert([0, 2].includes(stats.validatedRoots));
    if (stats.validationBatches) assert.equal(stats.validatedRoots, 2);
  }
  if (stats.changedByValidation) assert(stats.validationBatches > 0);
  assert(stats.thirdBranches <= d.followBranches);
  assert.deepEqual(s, snapshot);
  const legal = core.actions(s);
  assert.deepEqual(ai.actions(s), legal);
  assert(legal.some(a => isDeepStrictEqual(a, result.action)));
  assert(d.allowanceMs >= 0 && d.allowanceMs <= d.remainingMs && d.remainingMs <= 5000);
  return { ...result, stats };
}

async function exercise(start, { invalidate = false, initialOnly = false } = {}) {
  let time = 0;
  const ai = await instantiateCore(bytes, () => time += .009);
  assert.equal(typeof ai.exports.triple_stat, 'function');
  let s = structuredClone(start), elapsed = 0, placements = 0, hits = 0, replans = 0;
  const calls = [];
  while (s.round === start.round && s.turn === start.turn && !['round', 'over'].includes(s.phase)) {
    assert(calls.length < 150);
    assert.equal(s.actor, start.actor);
    const result = decision(ai, s);
    const { action, diagnostics: d } = result;
    if (!calls.length) {
      assert.equal(d.remainingMs, 5000);
      assert.equal(d.allowanceMs, 4400);
      assert.equal(d.comparedRoots, d.legalActions);
    } else if (d.cacheHit) {
      ++hits;
      assert.equal(result.nodes, 0);
      assert.equal(d.allowanceMs, 0);
    } else if (d.allowanceMs > 0) {
      assert(d.remainingMs < 5000 && d.remainingMs + elapsed <= 5001);
      if (d.replanning) ++replans;
    }
    calls.push(result);
    elapsed += result.elapsedMs;
    assert(elapsed <= 5001, 'A continuation restarted the die budget');
    if (initialOnly) return result;
    if (action.type === 'place') ++placements;
    const next = core.advance(s, action);
    assert.deepEqual(ai.advance(s, action), next);
    s = next;
    if (invalidate && calls.length === 1) {
      assert.equal(s.phase, 'resolve');
      s.players[s.actor].food = 4;
    }
  }
  assert.equal(placements, 1);
  if (invalidate) assert(replans > 0, 'A changed observation must invalidate the cached continuation');
  if (s.phase === 'over') assert.deepEqual(ai.scores(s), core.scores(s));
  return { first: calls[0], elapsed, hits, replans, phase: s.phase };
}

function verifyHorizon(first, repliesBeforeSecond) {
  const { diagnostics: d, stats: t } = first;
  assert(d.linkedWorlds >= 3 && d.linkedCandidates >= 2);
  assert(t.deepBatches > 0 && t.thirdBranches > 0, 'No completed third die in deep review');
  assert(t.validationBatches > 0, 'No independent validation batch completed');
  // These fixtures have one intervening opponent die between own dice 2 and 3.
  // Count actual completed paths, since validation may compare fewer candidates.
  assert.equal(d.replyBranches, repliesBeforeSecond * d.followBranches + t.thirdBranches);
}

const opening = fixture(0);
const hidden = structuredClone(opening);
hidden.decks.forEach(deck => deck.reverse());
hidden.rng = (hidden.rng ^ 0x4321abcd) >>> 0;
assert.notDeepEqual(opening.decks, hidden.decks);
const early = await exercise(opening, { initialOnly: true });
verifyHorizon(early, 1);
assert.deepEqual(await exercise(hidden, { initialOnly: true }), early);

const consecutive = await exercise(boundary(2, true));
const opponentFirst = await exercise(boundary(2, false), { invalidate: true });
verifyHorizon(consecutive.first, 0);
verifyHorizon(opponentFirst.first, 1);
assert(consecutive.hits > 0);
assert.equal(consecutive.phase, 'round');
assert.equal(opponentFirst.phase, 'round');

const penultimate = fixture(4);
penultimate.round = 3;
const late = await exercise(penultimate, { initialOnly: true });
assert.equal(late.stats.thirdBranches, 0);
assert.equal(late.diagnostics.followBranches, 0);
const final = await exercise(boundary(3, true));
assert.equal(final.phase, 'over');
assert.equal(final.first.diagnostics.reason, 5);
assert.equal(final.first.diagnostics.linkedWorlds, 0);
assert.equal(final.first.stats.thirdBranches, 0);
console.log(JSON.stringify({ opening: early.stats, consecutive, opponentFirst, late: late.stats,
  terminal: final.first.stats }, null, 2));
