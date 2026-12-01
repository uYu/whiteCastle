import assert from 'node:assert/strict';
import {CAP, Codec, Reader, decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Action, Game} from '../src/game/types.ts';

export interface LegacySearchCandidate {
  rootIndex: number;
  salt: number;
  generationSalt: number;
  priority: number;
  generatedValue: number;
  sum: number;
  active: boolean;
  chosen: boolean;
  outcomes: number[];
  visits: number;
  mean: number | null;
  path: Action[];
}

// Decode diagnostics only. All search decisions, transitions and scores are C++.
export function legacySearchDiagnostics(core: NativeCore, state: Game, {
  difficulty = 1, clockTrace = true,
} = {}) {
  const input = new Codec(state).encode();
  input.push(clockTrace ? 1 : 0);
  assert.ok(input.length <= CAP);
  new Float64Array(core.exports.memory.buffer, core.exports.input_ptr(), input.length).set(input);
  const size = core.exports.run(12, input.length, difficulty);
  assert.ok(size > 0 && size <= CAP, `Legacy diagnostic core rejected input: ${size}`);
  const r = new Reader(new Float64Array(core.exports.memory.buffer, core.exports.output_ptr(), size).slice());
  assert.equal(r.n(), 1, 'Unsupported legacy diagnostic version');
  const action = decodeAction(r), nodes = r.n(), elapsedMs = r.n();
  const candidateCount = r.n(), completeWorlds = r.n(), activeCount = r.n(), reason = r.n();
  const generationWorlds = r.n(), eliminatedCount = r.n(), replanning = Boolean(r.n());
  const remainingBeforeMs = r.n(), allocatedMs = r.n(), kind = r.n(), chosenIndex = r.n();
  const measuredTimings = Boolean(r.n()), spentBeforeMs = r.n(), spentAfterMs = r.n();
  const generationMs = r.n(), rolloutMs = r.n(), generationNodes = r.n(), rolloutNodes = r.n();
  const completedRollouts = r.n(), incompleteWorlds = r.n();
  const roots: Action[] = Array.from({length: r.n()}, () => decodeAction(r));
  const candidates: LegacySearchCandidate[] = Array.from({length: r.n()}, () => {
    const rootIndex = r.n(), salt = r.n(), priority = r.n(), sum = r.n();
    const active = Boolean(r.n()), chosen = Boolean(r.n());
    const outcomes = Array.from({length: r.n()}, () => r.n());
    const path = Array.from({length: r.n()}, () => decodeAction(r));
    return {rootIndex, salt, generationSalt: salt, priority, generatedValue: priority, sum, active, chosen, outcomes,
      visits: outcomes.length, mean: outcomes.length ? sum / outcomes.length : null, path};
  });
  assert.equal(r.index, r.values.length, 'Unexpected trailing legacy trace');
  assert.equal(candidateCount, candidates.length);
  assert.equal(candidates.filter(c => c.chosen).length, kind === 6 ? 1 : 0);
  const coveredRoots = new Set(candidates.map(c => c.rootIndex).filter(i => i >= 0));
  const comparedRoots = new Set(candidates.filter(c => c.visits).map(c => c.rootIndex).filter(i => i >= 0));
  const diagnostics = {candidateCount, completeWorlds, activeCount, reason,
    generationWorlds, eliminatedCount, replanning, remainingBeforeMs, allocatedMs, kind,
    kindLabel: ['none', 'duplicate-cache', 'cached-prefix', 'unique-action', 'easy', 'expired-fallback', 'search'][kind],
    chosenIndex, measuredTimings, spentBeforeMs, spentAfterMs,
    remainingAfterMs: Math.max(0, (difficulty === 2 ? 8000 : 5000) - spentAfterMs),
    generationMs, rolloutMs, generationNodes, rolloutNodes, completedRollouts, incompleteWorlds,
    roots, legalRoots: roots.length, coveredRoots: coveredRoots.size, comparedRoots: comparedRoots.size,
    candidates};
  return {action, nodes, elapsedMs, ...diagnostics, diagnostics};
}

export const legacySearchDecision = legacySearchDiagnostics;
