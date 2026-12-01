import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {DEFAULT_CONFIG, newGame} from '../src/game/engine.ts';
import {encodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import {core as rules} from '../scripts/native-runtime.ts';
import {offlineFeatures} from '../scripts/uct-value-offline.ts';
import {jaipurQCandidates, loadJaipurQCore, terminalWinner} from '../scripts/jaipur-q-candidates.ts';

const scratch = mkdtempSync(join(tmpdir(), 'whitecastle-jaipur-q-'));
let diagnostic: NativeCore;
before(async () => {
  const wasm = join(scratch, 'after.wasm');
  execFileSync(process.execPath, ['scripts/build-jaipur-q.mjs', wasm]);
  diagnostic = await loadJaipurQCore(wasm);
});
after(() => rmSync(scratch, {recursive:true, force:true}));

function diceState(modern: boolean) {
  let state = newGame({...DEFAULT_CONFIG, seed: 2817, humanFirst: modern,
    ...(modern ? {dieSetup: 'random-v1' as const, confirmRewardsAfterStep: 0} : {})});
  for (let i = 0; state.phase !== 'turn'; ++i) {
    assert.ok(i < 100);
    state = rules.advance(state, rules.actions(state)[0]);
  }
  // Exercise exchanges, deploys and promotions with both configurations.
  const actor = state.players[state.actor];
  Object.assign(actor, {coin:8, seal:3, pearl:5, food:5, iron:5});
  actor.courtiers = [{floor:0, room:'gate'}];
  state.round = 3;
  state.turn = 5;
  return state;
}

for (const modern of [true, false]) {
  test(`public Q proposals cover and replay all legal roots (${modern ? 'random tiles + confirmations' : 'legacy setup'})`, () => {
    const state = diceState(modern);
    const output = jaipurQCandidates(diagnostic, state);
    const altered = structuredClone(state);
    altered.rng ^= 778112;
    altered.config.seed += 193741;
    altered.decks.forEach(deck => deck.reverse());
    assert.deepEqual(jaipurQCandidates(diagnostic, altered), output);
    const raw = offlineFeatures(diagnostic, state);
    assert.deepEqual(output.board, raw.features[state.actor]);
    const difference = (s: typeof state) => {
      const totals = rules.scores(s).map(row => row.reduce((total, x) => total + x, 0));
      return totals[state.actor] - totals[1 - state.actor];
    };
    assert.equal(output.current, difference(state));
    const legal = rules.actions(state);
    assert.ok(legal.some(a => a.type === 'trade'));
    assert.deepEqual(new Set(output.plans.map(plan => JSON.stringify(plan.path[0]))),
      new Set(legal.map(action => JSON.stringify(action))));
    assert.equal(new Set(output.plans.map(plan => JSON.stringify(plan.path))).size, output.plans.length);
    assert.ok(output.plans.length > legal.length);
    let reveals = 0, terminals = 0;
    for (const plan of output.plans) {
      assert.deepEqual(plan.actions, plan.path.map(encodeAction));
      let s = state;
      for (const [i, action] of plan.path.entries()) {
        assert.ok(rules.actions(s).some(a => JSON.stringify(a) === JSON.stringify(action)));
        const next = rules.advance(s, action);
        const reveal = next.rng !== s.rng || s.decks.some((d, tier) => d.length !== next.decks[tier].length);
        const boundary = next.actor !== state.actor || next.turn !== state.turn || next.phase === 'over';
        assert.equal(reveal || boundary, i === plan.path.length - 1);
        if (reveal) {
          ++reveals;
          assert.equal(plan.boundary, 'reveal');
          assert.equal(plan.terminalMargin, null);
          assert.equal(plan.terminalOutcome, null);
        } else if (next.phase === 'over') {
          ++terminals;
          assert.equal(plan.boundary, 'turn');
          assert.equal(plan.terminalMargin, difference(next));
          assert.equal(plan.terminalOutcome, terminalWinner(diagnostic, next) === state.actor ? 1 : -1);
        } else if (i === plan.path.length - 1) {
          assert.equal(plan.terminalOutcome, null);
        }
        s = next;
      }
    }
    assert.ok(reveals > 0, 'exercise a room refill');
    assert.ok(terminals > 0, 'exercise real C++ terminal margins');
  });
}

test('equal terminal scores award the initiative winner, including from seat 1', () => {
  for (const winner of [0, 1]) {
    const state = diceState(false);
    state.actor = 1;
    state.order = [0, 1];
    state.players[winner].influence = 20;
    state.players[1 - winner].influence = 0;
    assert.throws(() => terminalWinner(diagnostic, state), /C\+\+/);
    const original = jaipurQCandidates(diagnostic, state).plans.find(plan => plan.terminalMargin !== null)!;
    assert.ok(original);
    const margin = original.terminalMargin!;
    state.players[margin >= 0 ? 0 : 1].point += Math.abs(margin);
    const candidate = jaipurQCandidates(diagnostic, state).plans.find(
      plan => JSON.stringify(plan.path) === JSON.stringify(original.path));
    assert.ok(candidate);
    assert.equal(candidate.terminalMargin, 0);
    let end = state;
    for (const action of candidate.path) end = rules.advance(end, action);
    const scores = rules.scores(end).map(row => row.reduce((total, x) => total + x, 0));
    assert.equal(end.phase, 'over');
    assert.equal(scores[0], scores[1]);
    assert.equal(end.order[0], winner);
    assert.equal(terminalWinner(diagnostic, end), winner);
    assert.equal(candidate.terminalOutcome, winner === 1 ? 1 : -1);
  }
});
