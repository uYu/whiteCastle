import assert from 'node:assert/strict';
import type {Game} from '../src/game/types.ts';
import {CAP, Codec, Reader, decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';

export function publicSearchSalt(state: Game, step: number) {
  return (Math.imul(state.round+1,0x9e3779b1) ^ Math.imul(state.turn+1,0x85ebca6b) ^
    Math.imul(step+1,0xc2b2ae35)) >>> 0;
}

export const revealed = (before: Game, after: Game) => before.rng !== after.rng ||
  before.decks.some((d,i) => d.length !== after.decks[i].length);

export function modelDecision(core: NativeCore, s: Game, remaining: number, salt: number) {
  const input = new Codec(s).encode(), allowed = Math.max(0, Math.floor(remaining));
  input.push(allowed, salt >>> 0);
  assert.ok(allowed <= 5000 && input.length <= CAP);
  const e = core.exports;
  new Float64Array(e.memory.buffer, e.input_ptr(), input.length).set(input);
  const size = e.run(51, input.length, 1);
  assert.ok(size > 0 && size <= CAP, 'Q core rejected position: ' + size);
  const r = new Reader(new Float64Array(e.memory.buffer, e.output_ptr(), size).slice());
  assert.equal(r.n(), 1);
  const roots = r.n(), covered = r.n(), chains = r.n(), transitions = r.n();
  const coreMs = r.n(), reason = r.n(), boundary = r.n(), exact = r.n(), rawQ = r.n();
  const length = r.n();
  assert.ok(Number.isInteger(length) && length >= 1 && length <= 2048);
  const path = Array.from({length}, () => decodeAction(r));
  assert.equal(r.index, r.values.length);
  return {path, coreMs, reason, boundary, exact, rawQ, roots, covered, chains, transitions, allowed};
}

