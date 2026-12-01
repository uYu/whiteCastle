import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname, resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
import {legacySearchDiagnostics} from '../scripts/legacy-search-diagnostics.ts';

const root = resolve('outputs/policy-search-gap-20261106');
const corePath = resolve(process.env.WC_LEGACY_SEARCH_DIAG_CORE ?? resolve(root, 'legacy-core/after.wasm'));
const manifestPath = resolve(process.env.WC_LEGACY_SEARCH_GAP_MANIFEST ?? resolve(root, 'position-manifest.json'));
const available = existsSync(corePath) && existsSync(manifestPath);
if (process.env.WC_LEGACY_SEARCH_DIAG_CORE || process.env.WC_LEGACY_SEARCH_GAP_MANIFEST)
  assert.ok(available, 'Explicitly requested legacy diagnostics core/position manifest must exist');
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const json = (value: unknown) => JSON.stringify(value);
type Trace = ReturnType<typeof legacySearchDiagnostics>;

async function incrementingCore(bytes: Uint8Array) {
  // A genuine advancing clock keeps original deadline-based loops bounded.
  let calls = 0;
  return instantiateCore(bytes, () => ++calls * .1);
}

let fixturePromise: ReturnType<typeof makeFixtures> | undefined;
async function makeFixtures() {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const bytes = readFileSync(corePath);
  const build = JSON.parse(readFileSync(resolve(dirname(corePath), 'manifest.json'), 'utf8'));
  assert.equal(sha(bytes), build.wasmSha256);
  const originalPath = resolve(dirname(manifestPath), manifest.referee.path);
  const original = readFileSync(originalPath);
  assert.equal(sha(original), manifest.referee.sha256);
  assert.equal(sha(original), build.archivedWasmSha256);
  const firstSource = manifest.probes[0].sourceId;
  const sourceProbes = manifest.probes.filter((probe: any) => probe.sourceId === firstSource);
  // Score-independent natural positions: first round-2 dice action and last
  // dice action from the first archived source; no outcome chooses fixtures.
  const mid = sourceProbes.find((probe: any) => probe.round === 2);
  const late = sourceProbes.at(-1);
  assert.ok(mid && late && mid.id !== late.id);
  const rows: Array<{probe: any; state: Game; old: NativeCore; plain: NativeCore; traced: NativeCore;
    expected: ReturnType<NativeCore['choose']>; trace: Trace}> = [];
  for (const probe of [mid, late]) {
    assert.equal(sha(json(probe.state)), probe.stateSha256);
    const state: Game = probe.state;
    const old = await incrementingCore(original), plain = await incrementingCore(bytes), traced = await incrementingCore(bytes);
    const expected = old.choose(state), actual = plain.choose(state);
    const trace = legacySearchDiagnostics(traced, state, {clockTrace: false});
    assert.deepEqual(actual, expected, `Instrumented op3 differs from archived op3 at ${probe.id}`);
    rows.push({probe, state, old, plain, traced, expected, trace});
  }
  return {bytes, original, rows};
}
function fixtures() { return fixturePromise ??= makeFixtures(); }
function baseDiagnostics(trace: Trace) {
  return {candidates: trace.candidateCount, worlds: trace.completeWorlds, active: trace.activeCount,
    reason: trace.reason, candidateWorlds: trace.generationWorlds, eliminated: trace.eliminatedCount,
    replanning: Number(trace.replanning), remainingMs: trace.remainingBeforeMs, allowanceMs: trace.allocatedMs};
}

test('legacy diagnostic op12 preserves archived op3 decisions and complete terminal comparisons', {skip: !available}, async () => {
  const {rows} = await fixtures();
  for (const {probe, state, old, plain, traced, expected, trace} of rows) {
    assert.deepEqual(trace.action, expected.action, probe.id);
    assert.equal(trace.nodes, expected.nodes, probe.id);
    assert.equal(trace.elapsedMs, expected.elapsedMs, probe.id);
    assert.deepEqual(baseDiagnostics(trace), expected.diagnostics, probe.id);
    assert.equal(trace.kindLabel, 'search');
    assert.equal(trace.measuredTimings, false);
    assert.equal(trace.candidates.filter(candidate => candidate.chosen).length, 1);
    assert.ok(trace.candidates[trace.chosenIndex].active);
    assert.deepEqual(trace.action, trace.candidates[trace.chosenIndex].path[0]);
    const active = trace.candidates.filter(candidate => candidate.active);
    assert.ok(active.every(candidate => candidate.visits === active[0].visits));
    for (const candidate of trace.candidates) {
      assert.equal(candidate.sum, candidate.outcomes.reduce((sum, value) => sum + value, 0));
      assert.equal(candidate.generationSalt, candidate.salt);
      assert.equal(candidate.generatedValue, candidate.priority);
    }
    const oldAgain = old.choose(state), plainAgain = plain.choose(state);
    const traceAgain = legacySearchDiagnostics(traced, state, {clockTrace: false});
    assert.deepEqual(oldAgain, plainAgain);
    assert.deepEqual(traceAgain.action, oldAgain.action);
    assert.equal(traceAgain.nodes, oldAgain.nodes);
    assert.equal(traceAgain.elapsedMs, oldAgain.elapsedMs);
    assert.equal(traceAgain.kindLabel, 'duplicate-cache');
    assert.equal(traceAgain.spentAfterMs, trace.spentAfterMs);
  }
  assert.ok(rows.some(({trace}) => trace.completeWorlds > 0), 'Oracle must compare actual completed terminal worlds');
});

test('legacy candidate public prefixes replay legally through the C++ first-reveal boundary', {skip: !available}, async () => {
  const {original, rows} = await fixtures();
  // This instance only enumerates/replays; its clock never controls search.
  const referee = await instantiateCore(original, () => 0);
  let transitions = 0, revealBoundaries = 0;
  for (const {state, trace} of rows) for (const candidate of trace.candidates) {
    assert.ok(candidate.path.length > 0);
    assert.deepEqual(candidate.path[0], trace.roots[candidate.rootIndex]);
    let current = state;
    for (const action of candidate.path) {
      assert.ok(referee.actions(current).some(legal => json(legal) === json(action)),
        'A generated plan must be legal before any newly revealed information');
      const next = referee.advance(current, action);
      ++transitions;
      const reveal = current.rng !== next.rng || current.decks.some((deck, index) => deck.length !== next.decks[index].length);
      current = next;
      // The boundary-causing action is public. Subsequent generated choices
      // depend on its sampled card and must never enter the public prefix.
      if (reveal) { ++revealBoundaries; break; }
    }
  }
  assert.ok(transitions > 0);
  assert.ok(revealBoundaries > 0, 'Natural fixtures must exercise an actual first reveal');
});

test('legacy search ignores real hidden card order and future RNG under fixed work', {skip: !available}, async () => {
  const {bytes, rows} = await fixtures();
  for (const {state} of rows) {
    const changed = structuredClone(state);
    changed.rng = (changed.rng ^ 0x1234567) >>> 0;
    changed.decks.forEach(deck => deck.reverse());
    const original = legacySearchDiagnostics(await incrementingCore(bytes), state, {clockTrace: false});
    const perturbed = legacySearchDiagnostics(await incrementingCore(bytes), changed, {clockTrace: false});
    assert.deepEqual(perturbed, original,
      'Decision, generated paths, terminal outcomes, allocation and clock consumption must ignore the real hidden order');
  }
});
