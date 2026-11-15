import test from "node:test";
import assert from "node:assert/strict";
import {
  newGame,
  DEFAULT_CONFIG,
  advance,
  legalActions,
} from "../scripts/native-runtime.ts";
import { reviewCardRows } from "../src/game/action-review.ts";
import { DIPLOMATS, G } from "../src/game/data.ts";

function chain() {
  const before = newGame({ ...DEFAULT_CONFIG, confirmRewardsAfterStep: 0 });
  before.phase = "resolve";
  before.actor = 1;
  before.draftOrder = [];
  return before;
}

test("an AI castle chain keeps its exact selected card row after C++ execution", () => {
  const before = chain();
  before.pending = [{ kind: "castle", light: false }, { kind: "endTurn" }];
  const action = legalActions(before).find(
    (a) => a.type === "castle" && a.room === 3 && a.row === 1,
  )!;
  assert.ok(action);
  const snapshot = structuredClone(before);
  advance(before, action);
  assert.deepEqual(reviewCardRows(before, action), {
    room: 3,
    player: null,
    rows: [1],
  });
  assert.deepEqual(before, snapshot);
});

test("room reward order follows the remaining effect rather than the shrinking choice index", () => {
  let before = chain();
  before.rooms[0].card = {
    ...before.rooms[0].card,
    rows: [G("food"), G("iron"), G("pearl")],
  };
  before.pending = [
    {
      kind: "group",
      label: `${before.rooms[0].name} · 行动顺序`,
      effects: structuredClone(before.rooms[0].card.rows),
    },
    { kind: "endTurn" },
  ];
  // C++ settles the final remaining AI reward automatically.
  for (const row of [0, 1]) {
    const action = { type: "choose", index: 0 } as const;
    assert.ok(
      legalActions(before).some((a) => a.type === "choose" && a.index === 0),
    );
    assert.deepEqual(reviewCardRows(before, action), {
      room: 0,
      player: null,
      rows: [row],
    });
    before = advance(before, action);
  }
});

test("opponent domain chains use the actor snapshot and diplomat printed row geometry", () => {
  const before = chain();
  before.players[1].card = DIPLOMATS[0];
  before.pending = [{ kind: "domain" }, { kind: "endTurn" }];
  for (const [color, row] of [
    ["coral", 0],
    ["black", 0],
    ["white", 1],
  ] as const) {
    const action = { type: "domain", color } as const;
    assert.ok(
      legalActions(before).some(
        (a) => a.type === "domain" && a.color === color,
      ),
    );
    advance(before, action);
    assert.deepEqual(reviewCardRows(before, action), {
      room: null,
      player: 1,
      rows: [row],
    });
  }
});

test("unrelated reward choices do not light a room with the same reward", () => {
  const before = chain();
  before.pending = [
    {
      kind: "group",
      label: "灯笼奖励 · 自选结算顺序",
      effects: [before.rooms[0].card.rows[0]],
    },
  ];
  assert.equal(reviewCardRows(before, { type: "choose", index: 0 }), null);
  assert.equal(reviewCardRows(before, { type: "stop" }), null);
});
