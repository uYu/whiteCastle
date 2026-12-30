import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { core, DEFAULT_CONFIG, newGame } from "../scripts/native-runtime.ts";
import type { Game } from "../src/game/types.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";

const bytes = readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url));

function advanceToTurn(state: Game, turn: number) {
  for (let i = 0; i < 120; ++i) {
    if (state.phase === "turn" && state.turn === turn) return state;
    state = core.advance(state, core.actions(state)[0]);
  }
  throw new Error("Failed to prepare a dice turn");
}

function fixture() {
  return newGame({ ...DEFAULT_CONFIG, seed: 37013, difficulty: "normal" });
}

async function review(state: Game, replies: number, follows: number) {
  // An advancing clock makes the amount of search independent of CPU load.
  let time = 0;
  const ai = await instantiateCore(bytes, () => (time += .01));
  const result = ai.choose(state);
  const d = result.diagnostics!;
  assert.ok(d.linkedWorlds! >= 3);
  assert.ok(d.linkedCandidates! >= 2);
  const paths = d.linkedWorlds! * d.linkedCandidates!;
  assert.equal(d.replyBranches, paths * replies);
  assert.equal(d.followBranches, paths * follows);
  assert.equal(d.reason, 3);
  assert.equal(d.remainingMs, 5000);
  assert.equal(d.comparedRoots, d.legalActions);
  return result;
}

test("linked choices and all completed batches ignore hidden order and future RNG", async () => {
  const s = advanceToTurn(fixture(), 0);
  const changed = structuredClone(s);
  changed.decks.forEach(deck => deck.reverse());
  changed.rng = 1234567;
  assert.deepEqual(await review(s, 1, 1), await review(changed, 1, 1));
});

test("the linked horizon follows actual initiative and stops at game end", async () => {
  const penultimate = advanceToTurn(fixture(), 4);
  penultimate.round = 2;
  penultimate.players[0].influence = 0;
  penultimate.players[1].influence = 20;
  await review(penultimate, 2, 1);
  const last = advanceToTurn(penultimate, 5);
  await review(last, 0, 1);
  last.players[0].influence = 20;
  last.players[1].influence = 0;
  await review(last, 1, 1);
  penultimate.round = 3;
  await review(penultimate, 1, 0);
});
