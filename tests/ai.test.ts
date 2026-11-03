import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame, DEFAULT_CONFIG } from "../src/game/engine.ts";
import { G, START_CARD } from "../src/game/data.ts";
import type { Game, Task } from "../src/game/types.ts";

const core = await instantiateCore(
  readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url)),
);
function lastTurn(task: Task): Game {
  const s = newGame({ ...DEFAULT_CONFIG, difficulty: "hard" });
  s.round = 3;
  s.turn = 5;
  s.actor = 0;
  s.phase = "resolve";
  s.draftOrder = [];
  s.order = [1, 0];
  s.pending = [task, { kind: "endTurn" }];
  s.players.forEach((p, i) => {
    p.food = p.iron = p.pearl = p.coin = p.seal = p.point = 0;
    p.turns = i === 0 ? 2 : 3;
    p.courtiers = [];
    p.warriors = [];
    p.gardeners = [];
    p.lanterns = [];
  });
  return s;
}
test("AI values actual final scoring thresholds over unused resources", () => {
  const s = lastTurn({ kind: "resource", n: 1 });
  s.players[0].food = 6;
  s.players[0].pearl = 3;
  assert.deepEqual(core.choose(s).action, {
    type: "resource",
    resource: "food",
  });
});
test("AI buys fourth and fifth iron to unlock a stronger final warrior", () => {
  let s = lastTurn({ kind: "warrior" });
  s.players[0].iron = 3;
  s.players[0].seal = 4;
  s.players[0].courtiers = Array.from({ length: 4 }, () => ({
    floor: 1,
    room: "room0",
  }));
  s.yards = [
    { cost: 1, value: 1, effects: [G("point", 0)] },
    { cost: 3, value: 1, effects: [G("point", 0)] },
    { cost: 5, value: 2, effects: [G("point", 5)] },
  ];
  assert.deepEqual(core.choose(s).action, { type: "trade", resource: "iron" });
  for (let i = 0; s.phase !== "over" && i < 20; i++)
    s = core.advance(s, core.choose(s).action);
  assert.equal(s.phase, "over");
  assert.deepEqual(s.players[0].warriors, [2]);
  assert.equal(s.players[0].point, 5);
});
test("AI considers opponent's final turn when choosing which bridge to consume", () => {
  const s = lastTurn({ kind: "warrior" });
  s.phase = "turn";
  s.pending = [];
  s.turn = 4;
  s.order = [0, 1];
  s.players[1].turns = 2;
  s.bridges = {
    coral: [1, 1, 6].map((value, position) => ({
      id: `3-coral-${position}`,
      color: "coral",
      value,
      position,
    })),
    black: [1, 6].map((value, i) => ({
      id: `3-black-${i === 0 ? 0 : 2}`,
      color: "black",
      value,
      position: i === 0 ? 0 : 2,
    })),
    white: [],
  };
  s.occupied = {};
  s.rooms.forEach((r) => {
    r.card = {
      id: `empty-${r.id}`,
      name: "Empty",
      tier: r.floor,
      lantern: G("coin", 0),
      rows: Array.from({ length: r.floor === 1 ? 3 : 2 }, () => G("point", 0)),
    };
  });
  s.players[0].card = {
    ...START_CARD("warrior"),
    rows: [G("point", 0), G("point", 0), G("point", 0)],
  };
  s.players[1].card = {
    ...START_CARD("warrior"),
    id: "opponent-black",
    rows: [G("point", 0), G("point", 20), G("point", 0)],
  };
  s.yards.forEach((y) => {
    y.effects = [G("point", 0)];
  });
  const action = core.choose(s).action;
  assert.equal(action.type, "place");
  if (action.type === "place") {
    assert.equal(action.color, "black");
    assert.equal(action.side, "right");
  }
});
test("AI decisions do not depend on hidden deck order or actual future RNG", async () => {
  for (const difficulty of ["normal", "hard"] as const) {
    const s = newGame({ ...DEFAULT_CONFIG, seed: 2718, difficulty });
    s.phase = "resolve";
    s.actor = 0;
    s.draftOrder = [];
    s.players[0].coin = 4;
    s.players[0].pearl = 5;
    s.players[0].courtiers = [{ floor: 0, room: "gate" }];
    s.pending = [
      { kind: "court", gate: true, climb: true },
      { kind: "endTurn" },
    ];
    const hidden = structuredClone(s);
    hidden.decks.forEach((deck) => deck.reverse());
    hidden.rng = 123456789;
    // Use fresh instances: a cache hit must not conceal a planning dependency.
    const bytes = readFileSync(
      new URL("../src/game/wasm/white-castle.wasm", import.meta.url),
    );
    const left = await instantiateCore(bytes),
      right = await instantiateCore(bytes);
    assert.deepEqual(left.choose(s).action, right.choose(hidden).action);
  }
});

test("a changed visible state invalidates a cached resource plan", () => {
  const s = lastTurn({ kind: "resource", n: 3 });
  s.config.seed = 9164;
  s.players[0].food = 4;
  const first = core.choose(s);
  const changed = core.advance(s, first.action);
  changed.players[0].food = 7;
  changed.players[0].pearl = 6;
  const decision = core.choose(changed);
  assert.ok(decision.nodes > 0);
  assert.deepEqual(decision.action, { type: "resource", resource: "pearl" });
  assert.ok(decision.elapsedMs < 800);
});
test("AI search leaves its input state intact and returns a legal bounded decision", () => {
  const s = newGame({ ...DEFAULT_CONFIG, difficulty: "hard", seed: 881 });
  const snapshot = structuredClone(s);
  const result = core.choose(s);
  assert.deepEqual(s, snapshot);
  assert.ok(
    core
      .actions(s)
      .some((a) => JSON.stringify(a) === JSON.stringify(result.action)),
  );
  assert.ok(result.nodes <= 12050000, `nodes: ${result.nodes}`);
  assert.ok(result.elapsedMs < 8500, `elapsed: ${result.elapsedMs}`);
});

test("one dice action caches its resource choices and shares one time allowance", () => {
  const s = lastTurn({ kind: "resource", n: 3 });
  s.config.seed = 9163;
  s.players[0].food = 4;
  const first = core.choose(s);
  const next = core.advance(s, first.action);
  const second = core.choose(next);
  assert.equal(
    second.nodes,
    0,
    "resource continuation should reuse the macro plan",
  );
  assert.ok(second.elapsedMs < 25);
  const thirdState = core.advance(next, second.action);
  const third = core.choose(thirdState);
  assert.equal(third.nodes, 0);
  assert.equal(core.advance(thirdState, third.action).phase, "over");
});
