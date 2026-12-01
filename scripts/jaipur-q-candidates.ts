import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {decodeAction, encodeAction, instantiateCore} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Action, Game} from '../src/game/types.ts';
import {offlineFeatures} from './uct-value-offline.ts';

export const jaipurQWasm = fileURLToPath(new URL('../outputs/jaipur-outcome-v2/core.wasm', import.meta.url));
export function loadJaipurQCore(wasmPath = jaipurQWasm) {
  return instantiateCore(readFileSync(wasmPath));
}

export function terminalWinner(core: NativeCore, state: Game): 0 | 1 {
  const {reader} = core.run(state, 19);
  const seat = reader.n();
  assert.ok(seat === 0 || seat === 1);
  assert.equal(reader.index, reader.values.length);
  return seat;
}

export type JaipurQPlan = {
  path: Action[];
  actions: number[][];
  boundary: 'turn' | 'reveal';
  terminalMargin: number | null;
  terminalOutcome: -1 | 1 | null;
};

export function jaipurQCandidates(core: NativeCore, state: Game) {
  assert.equal(state.phase, 'turn', 'Q candidate ranking expects a dice decision');
  // Native transitions may draw the first card while applying a revealing
  // action. Only the sizes enter the diagnostic; use public placeholders in
  // both decks and stop the proposal at that action.
  const publicState: Game = {
    ...state,
    rng: 1,
    config: {...state.config, seed: 1},
    decks: state.decks.map((deck, tier) => Array(deck.length).fill(state.rooms[tier === 0 ? 0 : 3].card)),
  };
  const {scores, features} = offlineFeatures(core, publicState);
  const totals = scores.map(row => row.reduce((sum, x) => sum + x, 0));
  const {reader} = core.run(publicState, 20);
  assert.equal(reader.n(), 2, 'Unsupported Q candidate wire version');
  const roots = reader.n(), plans: JaipurQPlan[] = [];
  for (let i = 0; i < roots; ++i) {
    const count = reader.n();
    assert.ok(count > 0);
    for (let j = 0; j < count; ++j) {
      const boundary = reader.n() ? 'reveal' : 'turn';
      const terminalMargin = reader.n() ? reader.n() : null;
      const terminalOutcome = terminalMargin === null ? null : reader.n();
      assert.ok(terminalOutcome === null || terminalOutcome === 1 || terminalOutcome === -1);
      const path = Array.from({length: reader.n()}, () => decodeAction(reader));
      plans.push({path, actions:path.map(encodeAction), boundary, terminalMargin, terminalOutcome});
    }
  }
  assert.equal(reader.index, reader.values.length);
  return {board:features[state.actor], current:totals[state.actor] - totals[1 - state.actor], plans};
}
