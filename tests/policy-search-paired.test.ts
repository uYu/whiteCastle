import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Codec, encodeAction, instantiateCore} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
import {newGame} from '../src/game/engine.ts';
import {pairedDecision} from '../scripts/policy-search-paired.ts';

const path = process.env.WC_POLICY_PAIRED_CORE;
const bytes = path ? readFileSync(resolve(path)) : undefined;
const replayPath = process.env.WC_POLICY_PAIRED_REPLAY;
const initial = () => newGame({seed: 6500003, difficulty: 'normal', humanFirst: true, yardSetup: 'random'});
const key = (value: unknown) => JSON.stringify(value);
async function fixedCore(step = .01) {
  let ticks = 0;
  return instantiateCore(bytes!, () => ++ticks * step);
}
async function replayStates() {
  const core = await instantiateCore(bytes!);
  const replay = JSON.parse(readFileSync(resolve(replayPath!), 'utf8'));
  let state = newGame(replay.config);
  const states = [state];
  for (const action of replay.actions) {
    assert.ok(core.actions(state).some(a => key(a) === key(action)), 'Fixture must replay legally through C++');
    state = core.advance(state, action);
    states.push(state);
  }
  return {core, states};
}
function sharedPool(reply: ReturnType<typeof pairedDecision>) {
  return reply.pool.map(candidate => ({rootIndex: candidate.rootIndex, boundary: candidate.boundary,
    priority: candidate.priority, logit: candidate.logit, path: candidate.path}));
}

test('paired bridge preserves the op11 wire layout and sends only encoded state plus options', () => {
  const state = initial(), action = {type: 'draft', index: 0} as const;
  const memory = new WebAssembly.Memory({initial: 32});
  let request: number[] = [];
  // A protocol fixture, not a TS rules/search implementation.
  const wire = [1, ...encodeAction(action),
    99, 11, 5000, 4989, 4400, 600, 2, 1, 8,
    1, 1, 1, 1, 2, 2, 0, 0, 1, 0, 1, 0, 0, 1, 17, 1, 123, 456,
    ...encodeAction(action), 0, 0,
    0, 1, 7.5, -2.5, 1, 2, 15, 14, 1, 1, 1, ...encodeAction(action)];
  const core = {exports: {memory, input_ptr: () => 0, output_ptr: () => 524288,
    run(op: number, length: number, difficulty: number) {
      assert.equal(op, 11); assert.equal(difficulty, 1);
      request = Array.from(new Float64Array(memory.buffer, 0, length));
      new Float64Array(memory.buffer, 524288, wire.length).set(wire);
      return wire.length;
    }}} as unknown as NativeCore;
  const reply = pairedDecision(core, state, {mode: 0, extrasPerRoot: 2});
  assert.deepEqual(request, [...new Codec(state).encode(), 128, 256, 5000, 0, 2]);
  assert.deepEqual(reply.action, action);
  assert.equal(reply.remainingBeforeMs, 5000); assert.equal(reply.remainingAfterMs, 4989);
  assert.equal(reply.poolHashLo, 123); assert.equal(reply.poolHashHi, 456);
  assert.deepEqual(reply.roots, [{action, baselinePoolId: 0, extraPoolIds: []}]);
  assert.deepEqual(reply.pool[0], {rootIndex: 0, boundary: 1, priority: 7.5, logit: -2.5,
    selectionRole: 1, visits: 2, mean: 15, firstOutcome: 14, exact: 1, active: 1, path: [action]});
});

test('paired arms use identical public pools, frozen logits, root baselines and extra counts', {skip: !bytes}, async () => {
  const state = initial(), heuristic = await fixedCore(), learned = await fixedCore();
  const a = pairedDecision(heuristic, state, {total: 250, mode: 0});
  const b = pairedDecision(learned, state, {total: 250, mode: 1});
  assert.ok(a.poolCount > 0, 'Probe must finish candidate construction');
  assert.equal(a.legalRoots, heuristic.actions(state).length);
  assert.deepEqual(sharedPool(a), sharedPool(b));
  assert.equal(a.poolHashLo, b.poolHashLo); assert.equal(a.poolHashHi, b.poolHashHi);
  assert.equal(a.selectedCount, b.selectedCount);
  assert.equal(a.inferenceCalls, b.inferenceCalls);
  assert.ok(a.inferenceCalls >= a.poolCount, 'Control performs the same frozen forward pass');
  assert.deepEqual(a.roots.map(r => ({action: r.action, baseline: r.baselinePoolId, extras: r.extraPoolIds.length})),
    b.roots.map(r => ({action: r.action, baseline: r.baselinePoolId, extras: r.extraPoolIds.length})));
  for (const reply of [a, b]) {
    assert.equal(reply.selectedCount, reply.pool.filter(c => c.selectionRole > 0).length);
    for (let root = 0; root < reply.roots.length; ++root) {
      const row = reply.roots[root], baseline = reply.pool[row.baselinePoolId];
      assert.ok(baseline); assert.equal(baseline.selectionRole, 1); assert.equal(baseline.rootIndex, root);
      assert.deepEqual(baseline.path[0], row.action);
      assert.ok(row.extraPoolIds.length <= 1);
      assert.ok(row.extraPoolIds.every(id => id !== row.baselinePoolId && reply.pool[id].selectionRole === 2));
      const available = reply.pool.map((candidate, id) => ({candidate, id}))
        .filter(({candidate, id}) => candidate.rootIndex === root && id !== row.baselinePoolId);
      if (!available.length) assert.deepEqual(row.extraPoolIds, []);
      else {
        const metric = reply === a ? 'priority' : 'logit';
        const best = Math.max(...available.map(({candidate}) => candidate[metric]));
        assert.equal(row.extraPoolIds.length, 1);
        assert.equal(reply.pool[row.extraPoolIds[0]][metric], best,
          `Mode ${reply === a ? 0 : 1} must rank only additional chains by ${metric}`);
      }
    }
  }
});

test('fixed-work paired search ignores real hidden decks and future RNG', {skip: !bytes}, async () => {
  const state = initial(), hidden = structuredClone(state);
  hidden.rng ^= 7654321; hidden.decks.forEach(deck => deck.reverse());
  const a = pairedDecision(await fixedCore(), state, {total: 250, mode: 1});
  const b = pairedDecision(await fixedCore(), hidden, {total: 250, mode: 1});
  assert.ok(a.poolCount > 0);
  assert.deepEqual(a.roots, b.roots); assert.deepEqual(a.pool, b.pool);
  assert.equal(a.completeWorlds, b.completeWorlds); assert.equal(a.incompleteWorlds, b.incompleteWorlds);
  assert.equal(a.nodes, b.nodes); assert.deepEqual(a.action, b.action);
});

test('network candidate prefixes stop at the first real reveal action', {skip: !bytes || !replayPath}, async () => {
  const {core, states} = await replayStates();
  const chance = (before: Game, after: Game) => before.rng !== after.rng ||
    before.decks.some((deck, i) => deck.length !== after.decks[i].length);
  const state = states.find(s => s.phase !== 'over' && core.actions(s).length > 1 &&
    core.actions(s).some(action => chance(s, core.advance(s, action))));
  assert.ok(state, 'Replay must include a public choice that reveals a card or rolls dice');
  const reply = pairedDecision(await fixedCore(), state, {total: 350});
  assert.ok(reply.pool.some(candidate => candidate.boundary === 2), 'Reveal boundary must be exercised');
  for (const candidate of reply.pool) {
    let before = state, revealed = false;
    for (let i = 0; i < candidate.path.length; ++i) {
      const after = core.advance(before, candidate.path[i]);
      if (chance(before, after)) {
        assert.equal(i, candidate.path.length - 1, 'The network may not encode decisions after the reveal');
        assert.equal(candidate.boundary, 2);
        revealed = true;
      }
      before = after;
    }
    assert.equal(revealed, candidate.boundary === 2);
  }
});

test('only complete common worlds enter scores and both arms share first outcomes', {skip: !bytes}, async () => {
  const state = initial();
  const a = pairedDecision(await fixedCore(), state, {total: 350, mode: 0});
  const b = pairedDecision(await fixedCore(), state, {total: 350, mode: 1});
  assert.ok(a.poolCount > 0 && b.poolCount > 0);
  assert.deepEqual(sharedPool(a), sharedPool(b));
  for (const reply of [a, b]) {
    assert.ok(reply.pool.filter(c => c.active).every(c => c.visits === reply.completeWorlds));
    assert.ok(reply.pool.every(c => c.visits <= reply.completeWorlds));
    assert.ok(reply.pool.filter(c => !c.selectionRole).every(c => c.visits === 0 && c.mean === 0));
    const committedSimulations = reply.pool.reduce((sum, c) => sum + (c.exact && c.visits ? 1 : c.visits), 0);
    // rollouts also counts completed simulations in the discarded final world;
    // the candidate statistics deliberately exclude that unfinished comparison.
    // An exact terminal outcome can also be reused in later committed worlds.
    assert.ok(reply.rollouts >= committedSimulations);
    if (!reply.incompleteWorlds) assert.equal(reply.rollouts, committedSimulations);
    if (!reply.completeWorlds) assert.ok(reply.pool.every(c => c.visits === 0 && c.mean === 0));
  }
  for (let id = 0; id < a.pool.length; ++id) {
    if (a.pool[id].visits && b.pool[id].visits) assert.equal(a.pool[id].firstOutcome, b.pool[id].firstOutcome);
  }
});

test('first search reserves 600 ms, proportionally scales short budgets, and linked choices do not renew it',
  {skip: !bytes || !replayPath}, async () => {
    const {core, states} = await replayStates();
    const state = states.find(s => s.phase === 'turn' && core.actions(s).some(action => {
      const n = core.advance(s, action);
      return n.phase === 'resolve' && n.round === s.round && n.turn === s.turn;
    }));
    assert.ok(state, 'Replay must contain a linked dice action');
    const fresh = await instantiateCore(bytes!);
    const first = pairedDecision(fresh, state, {total: 200});
    assert.equal(first.reservedMs, 24); assert.equal(first.allocatedMs, 176);
    assert.ok(first.elapsedMs <= first.allocatedMs + 35);
    const alternative = core.actions(state).find(action => {
      const n = core.advance(state, action);
      return n.phase === 'resolve' && n.round === state.round && n.turn === state.turn;
    });
    assert.ok(alternative);
    const linkedState = fresh.advance(state, alternative);
    const linked = pairedDecision(fresh, linkedState, {total: 200});
    assert.ok(linked.remainingBeforeMs <= first.remainingAfterMs + 1e-6);
    assert.ok(first.elapsedMs + linked.elapsedMs <= 235);
    // A fresh full-size request can be inspected without spending real 5 seconds.
    const full = pairedDecision(await fixedCore(10), state, {total: 5000});
    assert.equal(full.reservedMs, 600); assert.equal(full.allocatedMs, 4400);
  });

test('zero allowance safely returns a legal fallback and the unsupported op10 stays rejected', {skip: !bytes}, async () => {
  const core = await instantiateCore(bytes!), state = initial();
  const reply = pairedDecision(core, state, {total: 0});
  assert.ok(core.actions(state).some(action => key(action) === key(reply.action)));
  assert.equal(reply.completeWorlds, 0); assert.equal(reply.rollouts, 0);
  const input = new Codec(state).encode();
  new Float64Array(core.exports.memory.buffer, core.exports.input_ptr(), input.length).set(input);
  assert.ok(core.exports.run(10, input.length, 1) < 0);
});

test('a unique linked choice is cheap and preserves the reserve for the first actual search',
  {skip: !bytes || !replayPath}, async () => {
    const {core, states} = await replayStates();
    let fixture: {state: Game; next: Game} | undefined;
    for (const state of states) {
      if (state.phase !== 'resolve') continue;
      const actions = core.actions(state);
      if (actions.length !== 1) continue;
      const next = core.advance(state, actions[0]);
      if (next.phase === 'resolve' && next.round === state.round && next.turn === state.turn &&
        core.actions(next).length > 1) {fixture = {state, next}; break;}
    }
    assert.ok(fixture, 'Replay must contain a unique linked choice followed by a branching choice');
    const fresh = await fixedCore();
    const unique = pairedDecision(fresh, fixture.state, {total: 200});
    assert.equal(unique.poolCount, 0); assert.equal(unique.inferenceCalls, 0);
    assert.ok(unique.elapsedMs < 1);
    const firstSearch = pairedDecision(fresh, fixture.next, {total: 200});
    assert.ok(firstSearch.remainingBeforeMs <= unique.remainingAfterMs + 1e-6);
    assert.ok(Math.abs(firstSearch.reservedMs - firstSearch.allowanceMs * .12) < 1e-6);
    const repeated = pairedDecision(fresh, fixture.next, {total: 200});
    assert.equal(repeated.cacheHit, 1); assert.equal(repeated.poolCount, 0);
    assert.deepEqual(repeated.action, firstSearch.action);
    assert.ok(repeated.remainingBeforeMs <= firstSearch.remainingAfterMs + 1e-6);
  });

test('exact final candidates agree with independent C++ replay and seven-category totals',
  {skip: !bytes || !replayPath}, async () => {
    const {core, states} = await replayStates();
    const state: Game | undefined = states.slice().reverse().find(s => {
      if (s.phase === 'over') return false;
      const actions = core.actions(s);
      return actions.length > 1 && actions.every(action => {
        const n = core.advance(s, action);
        return n.phase === 'over' && n.rng === s.rng && n.decks.every((deck, i) => deck.length === s.decks[i].length);
      });
    });
    assert.ok(state, 'Replay must contain multiple deterministic final actions');
    const reply = pairedDecision(await instantiateCore(bytes!, () => 0), state, {total: 5000});
    assert.equal(reply.exactStop, 1); assert.equal(reply.comparedRoots, core.actions(state).length);
    for (const candidate of reply.pool.filter(c => c.selectionRole)) {
      let endpoint = state;
      for (const action of candidate.path) endpoint = core.advance(endpoint, action);
      assert.equal(endpoint.phase, 'over');
      const totals = core.scores(endpoint).map(row => row.reduce((sum, n) => sum + n, 0));
      assert.equal(candidate.mean, totals[state.actor] - totals[1 - state.actor]);
      assert.equal(candidate.exact, 1);
    }
    const winner = reply.pool[reply.chosenPoolId];
    assert.equal(winner.mean, Math.max(...reply.pool.filter(c => c.selectionRole).map(c => c.mean)));
    assert.deepEqual(reply.action, winner.path[0]);
  });
