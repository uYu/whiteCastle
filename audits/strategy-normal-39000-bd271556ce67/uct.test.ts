import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { instantiateCore } from "../../src/game/wasm/bridge.ts";
import { newGame, DEFAULT_CONFIG } from "../../scripts/native-runtime.ts";
import { G, START_CARD } from "../../src/game/data.ts";
import type { Game, Task } from "../../src/game/types.ts";

const bytes = readFileSync(new URL("./after.wasm", import.meta.url));
let core = await instantiateCore(bytes);
beforeEach(async () => { core = await instantiateCore(bytes); });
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
function contestedBridgeState(): Game {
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
  return s;
}
test("AI considers opponent's final turn when choosing which bridge to consume", () => {
  const s = contestedBridgeState();
  const action = core.choose(s).action;
  assert.equal(action.type, "place");
  if (action.type === "place") {
    assert.equal(action.color, "black");
    assert.equal(action.side, "right");
  }
});
test("AI protects the winning margin instead of crossing an arbitrary 40-point threshold", () => {
  const s = contestedBridgeState();
  s.players[0].point = 39;
  s.players[0].card.rows[0] = G("point", 2);
  const result = core.choose(s);
  assert.equal(result.action.type, "place");
  if (result.action.type === "place") {
    assert.equal(result.action.color, "black");
    assert.equal(result.action.side, "right");
  }
  assert.ok(result.diagnostics);
  assert.equal(result.diagnostics.algorithm, 1);
  assert.ok(result.diagnostics.simulations! > 0);
});

test("adding the same score to both players preserves the search decision", async () => {
  const original = contestedBridgeState();
  original.players[0].point = 39;
  original.players[0].card.rows[0] = G("point", 2);
  const shifted = structuredClone(original);
  shifted.players.forEach(player => { player.point += 100; });
  const independent = await instantiateCore(bytes);
  assert.deepEqual(core.choose(original).action, independent.choose(shifted).action);
});

test("AI decisions do not depend on hidden deck order or actual future RNG", async () => {
  for (const difficulty of ["normal", "hard"] as const) {
    const s = newGame({ ...DEFAULT_CONFIG, seed: 2718, difficulty });
    s.phase = "resolve";
    s.turn = 2;
    s.players.forEach(p => { p.turns = 1; });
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
      new URL("./after.wasm", import.meta.url),
    );
    let leftClock = 0, rightClock = 0;
    const left = await instantiateCore(bytes, () => (leftClock += .05)),
      right = await instantiateCore(bytes, () => (rightClock += .05));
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
  assert.ok(result.nodes > 0, `nodes: ${result.nodes}`);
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
  assert.equal(second.diagnostics?.cacheHit, 1);
  assert.ok(second.elapsedMs < 25);
  const thirdState = core.advance(next, second.action);
  const third = core.choose(thirdState);
  assert.equal(third.nodes, 0);
  assert.equal(core.advance(thirdState, third.action).phase, "over");
});

function replanFixture(): Game {
  const s = contestedBridgeState();
  s.config.difficulty = "normal";
  s.config.seed = 9170;
  s.well = [{ kind: "resource", n: 3 }];
  return s;
}

test("an invalidated dice plan compares continuations using only its remaining budget", async () => {
  const instance = await instantiateCore(readFileSync(
    new URL("./after.wasm", import.meta.url),
  ));
  const s = replanFixture();
  s.round = 2;
  s.players.forEach(p => { p.turns = 2; });
  s.bridges = {
    coral: [{ id: "2-coral-0", color: "coral", value: 1, position: 0 }],
    black: [{ id: "2-black-0", color: "black", value: 1, position: 0 }],
    white: [],
  };
  const first = instance.choose(s);
  assert.equal(first.diagnostics!.algorithm, 1);
  assert.ok(first.diagnostics!.simulations! > 48, "unresolved dice searches must not stop at the old 48-world cap");
  assert.equal(first.diagnostics!.reason, 3);
  const changed = instance.advance(s, first.action);
  assert.equal(changed.phase, "resolve");
  changed.players[changed.actor].food = 4;
  const decision = instance.choose(changed);
  const d = decision.diagnostics!;
  assert.equal(d.replanning, 1);
  assert.ok(d.candidates > 1);
  assert.ok(d.simulations! > 0, "a continuation must compare terminal outcomes");
  assert.ok(d.remainingMs! > 0 && d.remainingMs! < 5000);
  assert.ok(d.remainingMs! + first.elapsedMs < 5002);
  assert.ok(d.allowanceMs! <= d.remainingMs!);
  assert.ok(first.elapsedMs + decision.elapsedMs < 5050);
  assert.ok(instance.actions(changed).some(a => JSON.stringify(a) === JSON.stringify(decision.action)));
});

test("an expired dice budget does not restart search after the cached plan changes", async () => {
  // A clock jump models an exhausted allowance without a real-time sleep.
  let time = 0, tick = 1000;
  const instance = await instantiateCore(readFileSync(
    new URL("./after.wasm", import.meta.url),
  ), () => (time += tick));
  const s = replanFixture();
  // Two legal placements, both with an unresolved resource reward. Neither
  // may be returned through the sole-legal-action shortcut.
  s.bridges = {
    coral: [{ id: "3-coral-0", color: "coral", value: 1, position: 0 }],
    black: [{ id: "3-black-0", color: "black", value: 1, position: 0 }],
    white: [],
  };
  const first = instance.choose(s);
  const changed = instance.advance(s, first.action);
  assert.equal(changed.phase, "resolve");
  changed.players[changed.actor].food = 4;
  tick = 0;
  const decision = instance.choose(changed);
  assert.equal(decision.diagnostics?.replanning, 1);
  assert.equal(decision.diagnostics?.remainingMs, 0);
  assert.equal(decision.diagnostics?.reason, 4);
  assert.equal(decision.diagnostics?.worlds, 0);
  assert.equal(decision.nodes, instance.actions(changed).length);
});

test("wide dice/destination searches compare every first action before extra continuations", async () => {
  const instance = await instantiateCore(readFileSync(
    new URL("./after.wasm", import.meta.url),
  ));
  const s = contestedBridgeState();
  s.config.seed = 9181;
  s.config.difficulty = "normal";
  s.turn = 5;
  s.players[0].turns = 2;
  s.players[1].turns = 3;
  s.players[0].coin = 10;
  s.players[1].card.rows = [G("point", 0), G("point", 0), G("point", 0)];
  s.well = [G("point", 1)];
  s.bridges = Object.fromEntries((["coral", "black", "white"] as const).map(color => [color,
    [0, 2].map(position => ({ id: `3-${color}-${position}`, color, value: 6, position })),
  ])) as Game["bridges"];
  const legal = instance.actions(s).length;
  assert.ok(legal > 24);
  const d = instance.choose(s).diagnostics!;
  assert.equal(d.legalActions, legal);
  assert.equal(d.generatedRoots, legal);
  assert.equal(d.retainedRoots, legal);
  assert.equal(d.comparedRoots, legal);
  assert.equal(d.reason, 5, "chance-free paths ending the game have exact scores");
  assert.equal(d.algorithm, 1);
  assert.ok(d.simulations! > legal);
  assert.ok(d.maxDepth! > 1);
});

test("resource choices preserve a complete combination that affords the following action", async () => {
  const instance = await instantiateCore(readFileSync(
    new URL("./after.wasm", import.meta.url),
  ));
  let s = lastTurn({ kind: "resource", n: 3 });
  s.config.seed = 9182;
  s.players[0].food = 6;
  s.players[0].iron = 2;
  s.pending = [
    { kind: "resource", n: 3 },
    { kind: "warrior" },
    { kind: "endTurn" },
  ];
  s.yards = [
    { cost: 1, value: 1, effects: [G("point", 0)] },
    { cost: 3, value: 1, effects: [G("point", 0)] },
    { cost: 5, value: 1, effects: [G("point", 20)] },
  ];
  const first = instance.choose(s);
  assert.deepEqual(first.action, { type: "resource", resource: "iron" });
  assert.equal(first.diagnostics!.algorithm, 1);
  assert.ok(first.diagnostics!.linkedBranches! > 2 * first.diagnostics!.retainedRoots!,
    "the tree must keep expanding linked choices instead of fixing two complete continuations");
  assert.ok(first.diagnostics!.maxDepth! >= 4);
  s = instance.advance(s, first.action);
  for (let i = 0; s.phase !== "over" && i < 12; i++) {
    const next = instance.choose(s);
    assert.equal(next.nodes, 0, "resource/payment choices must execute the original full chain");
    s = instance.advance(s, next.action);
  }
  assert.equal(s.phase, "over");
  assert.equal(s.players[0].point, 20);
});

test("additional UCT work expands new resource branches and deeper states", async () => {
  const s = replanFixture();
  s.round = 2;
  s.players.forEach(p => { p.turns = 2; });
  s.bridges = {
    coral: [{ id: "2-coral-0", color: "coral", value: 1, position: 0 }],
    black: [{ id: "2-black-0", color: "black", value: 1, position: 0 }],
    white: [],
  };
  let shortClock = 0, longClock = 0;
  const short = await instantiateCore(bytes, () => (shortClock += .05));
  const longer = await instantiateCore(bytes, () => (longClock += .01));
  const a = short.choose(s).diagnostics!, b = longer.choose(s).diagnostics!;
  assert.equal(a.algorithm, 1);
  assert.equal(b.comparedRoots, b.legalActions);
  assert.ok(b.simulations! > a.simulations!);
  assert.ok(b.treeNodes! > a.treeNodes!);
  assert.ok(b.linkedBranches! > a.linkedBranches!);
  assert.ok(b.maxDepth! >= a.maxDepth!);
});

test("a different observed continuation reuses its explored subtree and remaining budget", async () => {
  let time = 0;
  const instance = await instantiateCore(bytes, () => (time += .01));
  const s = replanFixture();
  const first = instance.choose(s);
  const alternative = instance.actions(s).find(a => a.type === "place" && a.space === "well" &&
    JSON.stringify(a) !== JSON.stringify(first.action));
  assert.ok(alternative);
  const observed = instance.advance(s, alternative);
  assert.equal(observed.phase, "resolve");
  const next = instance.choose(observed);
  assert.equal(next.diagnostics!.replanning, 1);
  assert.ok(next.diagnostics!.reusedVisits! > 0);
  assert.ok(next.diagnostics!.remainingMs! < 5000);
  assert.ok(first.elapsedMs + next.elapsedMs < 5050);
  assert.ok(instance.actions(observed).some(a => JSON.stringify(a) === JSON.stringify(next.action)));
});
