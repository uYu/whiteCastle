import test from "node:test";
import assert from "node:assert/strict";
import {
  core,
  advance,
  DEFAULT_CONFIG,
  newGame,
} from "../scripts/native-runtime.ts";
import type { Task } from "../src/game/types.ts";

function fixture(task: Task) {
  const s = newGame({ ...DEFAULT_CONFIG, confirmRewardsAfterStep: 0 });
  s.phase = "resolve";
  s.actor = 0;
  s.turn = 1;
  s.draftOrder = [];
  s.pending = [task, { kind: "endTurn" }];
  return s;
}
const gain = (
  resource: "food" | "iron" | "pearl" | "coin" | "seal" | "point",
  n = 1,
): Task => ({ kind: "gain", resource, n });

test("C++ automatically collects fixed and nested rewards through legal replayable actions", () => {
  let s = fixture({
    kind: "group",
    effects: [
      gain("coin", 2),
      {
        kind: "group",
        effects: [
          gain("food"),
          gain("iron"),
          gain("pearl"),
          gain("seal"),
          gain("point"),
        ],
      },
    ],
  });
  for (let count = 0; s.phase === "resolve"; count++) {
    assert.ok(count < 10);
    const { automatic, canSkip } = core.rewardInteraction(s);
    assert.ok(automatic);
    assert.equal(canSkip, false);
    assert.ok(
      core
        .actions(s)
        .some((a) => JSON.stringify(a) === JSON.stringify(automatic)),
    );
    s = advance(s, automatic);
  }
  assert.deepEqual(
    [
      s.players[0].food,
      s.players[0].iron,
      s.players[0].pearl,
      s.players[0].coin,
      s.players[0].seal,
      s.players[0].point,
    ],
    [1, 1, 1, 2, 1, 1],
  );
});

test("mixed rewards collect the free gain but keep payment and deployment optional", () => {
  const pay: Task = {
    kind: "pay",
    resource: "coin",
    n: 1,
    effect: gain("iron", 2),
  };
  let s = fixture({ kind: "group", effects: [gain("coin", 2), pay] });
  const action = core.rewardInteraction(s).automatic!;
  s = advance(s, action);
  assert.equal(s.players[0].coin, 2);
  assert.equal(s.pending[0].kind, "group");
  assert.equal(core.rewardInteraction(s).automatic, null);
  s = advance(s, { type: "choose", index: 0 });
  assert.equal(s.pending[0].kind, "pay");
  assert.deepEqual(core.rewardInteraction(s), {
    automatic: null,
    canSkip: true,
  });
  for (const kind of ["gardener", "warrior", "courtier"] as const)
    assert.equal(core.rewardInteraction(fixture({ kind })).automatic, null);
});

test("resource choices remain choices, without a skip question; capped resources finish automatically", () => {
  let s = fixture({ kind: "resource", n: 2 });
  assert.deepEqual(core.rewardInteraction(s), {
    automatic: null,
    canSkip: false,
  });
  s = fixture({ kind: "choice", effects: [gain("food"), gain("iron")] });
  assert.deepEqual(core.rewardInteraction(s), {
    automatic: null,
    canSkip: false,
  });
  s = fixture({ kind: "resource", n: 2 });
  s.players[0].food = s.players[0].iron = s.players[0].pearl = 7;
  assert.deepEqual(core.rewardInteraction(s).automatic, { type: "stop" });
  assert.equal(advance(s, core.rewardInteraction(s).automatic!).phase, "turn");
});

test("free influence advances automatically while seal costs and overflow exchanges remain choices", () => {
  const s = fixture({ kind: "influence", n: 2 });
  assert.deepEqual(core.rewardInteraction(s).automatic, { type: "pay" });
  s.players[0].influence = 5;
  s.players[0].seal = 2;
  assert.deepEqual(core.rewardInteraction(s), {
    automatic: null,
    canSkip: true,
  });
  const overflow = fixture({ kind: "overflow", n: 2 });
  overflow.players[0].seal = 4;
  assert.deepEqual(core.rewardInteraction(overflow), {
    automatic: null,
    canSkip: false,
  });
  assert.ok(core.actions(overflow).some((a) => a.type === "trade"));
  assert.ok(core.actions(overflow).some((a) => a.type === "pay"));
});
