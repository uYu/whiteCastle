import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import {
  newGame,
  DEFAULT_CONFIG,
  advance,
  legalActions,
  score,
} from "../src/game/engine.ts";
import { chooseAction } from "../src/game/ai.ts";
import type { Action, Game, Task } from "../src/game/types.ts";
import { E, G, group, STARTING, START_CARD } from "../src/game/data.ts";
import { BLUE_YARD_FACES, YELLOW_YARD_FACES } from "../src/game/yards.ts";
const core = await instantiateCore(
  readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url)),
);
const key = (x: unknown) => JSON.stringify(x);
function compare(s: Game) {
  assert.deepEqual(
    core.actions(s).map(key).sort(),
    legalActions(s).map(key).sort(),
  );
  assert.deepEqual(core.scores(s), [
    Object.values(score(s, 0)),
    Object.values(score(s, 1)),
  ]);
}
function step(s: Game, a: Action) {
  const ref = advance(s, a);
  const native = core.advance(s, a);
  assert.deepEqual(native, ref);
  return native;
}
function resolve(task: Task) {
  const s = newGame(DEFAULT_CONFIG);
  s.phase = "resolve";
  s.draftOrder = [];
  s.actor = 0;
  s.pending = [task, { kind: "endTurn" }];
  s.players.forEach((p) => {
    p.coin = 15;
    p.seal = 3;
    p.food = 7;
    p.iron = 7;
    p.pearl = 7;
    p.lanterns = [G("coin", 3)];
  });
  return s;
}
test("C++ ABI and malformed input are checked", () => {
  assert.equal(core.exports.abi_version(), 1);
  assert.ok(core.exports.run(0, -1, 1) < 0);
  assert.ok(core.exports.run(4, 1, 1) < 0);
});
test("five-piece storage preserves every entry and rejects a sixth piece", () => {
  const s = resolve({ kind: "resource", n: 1 });
  for (const p of s.players) {
    p.courtiers = [
      { floor: 0, room: "gate" },
      { floor: 1, room: "room0" },
      { floor: 1, room: "room2" },
      { floor: 2, room: "room3" },
      { floor: 3, room: "daimyo" },
    ];
    p.gardeners = [0, 1, 2, 3, 4];
    p.warriors = [0, 1, 2, 0, 1];
  }
  compare(s);
  step(s, { type: "resource", resource: "food" });
  for (const field of ["courtiers", "gardeners", "warriors"] as const) {
    const oversized = structuredClone(s);
    if (field === "courtiers")
      oversized.players[0].courtiers.push({ floor: 0, room: "gate" });
    else oversized.players[0][field].push(0);
    assert.throws(() => core.actions(oversized), /核心拒绝操作/);
    compare(s);
  }
});
test("C++ / TS complete games agree at every step, including logs and rerolls", () => {
  let checked = 0;
  for (let seed = 0; seed < 16; seed++) {
    let s = newGame({ ...DEFAULT_CONFIG, seed });
    let rng = seed + 1;
    for (let i = 0; s.phase !== "over"; i++) {
      assert.ok(i < 1300);
      compare(s);
      const actions = legalActions(s);
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      const noTrades = actions.filter((a) => a.type !== "trade");
      const a = noTrades[rng % noTrades.length];
      s = step(s, a);
      checked++;
    }
    compare(s);
  }
  assert.ok(checked > 1000);
  console.log("Cross-language random transitions:", checked);
});
test("C++ targeted courtier, domain, overflow, garden and influence continuations agree", () => {
  const cases = [
    resolve({ kind: "court", gate: true, climb: true }),
    resolve({ kind: "influence", n: 5 }),
    resolve(E("domain")),
    resolve(E("gardener")),
    resolve(E("warrior")),
    resolve({ kind: "overflow", n: 3 }),
    resolve(group(E("courtier"), G("point", 4))),
  ];
  cases[0].players[0].courtiers = [
    { floor: 0, room: "gate" },
    { floor: 1, room: "room1" },
    { floor: 2, room: "room3" },
  ];
  cases[1].players[0].influence = 13;
  for (let s of cases) {
    for (let i = 0; i < 18 && s.phase === "resolve"; i++) {
      compare(s);
      const a = chooseAction(s, "normal");
      s = step(s, a);
    }
  }
});
test("every randomized Yard face settles and continues identically in C++ and TS", () => {
  for (const face of [...BLUE_YARD_FACES, ...YELLOW_YARD_FACES]) {
    let state = resolve(E("warrior"));
    state.yards[0] = {
      cost: 1,
      value: 1,
      effects: [structuredClone(face.effect)],
    };
    state = step(state, { type: "warrior", yard: 0 });
    for (let i = 0; i < 10 && state.phase === "resolve"; i++) {
      compare(state);
      const action = core.actions(state).find((a) => a.type !== "trade");
      assert.ok(action, face.id);
      state = step(state, action);
    }
  }
});
test("C++ AI returns legal actions and completes full games at all three levels", () => {
  for (const difficulty of ["easy", "normal", "hard"] as const) {
    let s = newGame({ ...DEFAULT_CONFIG, seed: 5912, difficulty });
    let nodes = 0;
    for (let i = 0; s.phase !== "over"; i++) {
      assert.ok(i < 1000);
      const result =
        s.phase === "round"
          ? { action: { type: "next" } as Action, nodes: 0 }
          : core.choose(s);
      assert.ok(core.actions(s).some((a) => key(a) === key(result.action)));
      s = step(s, result.action);
      nodes += result.nodes;
    }
    console.log(
      "Native full game",
      difficulty,
      "steps",
      s.steps,
      "nodes",
      nodes,
    );
  }
});

test("original starting cards award all setup money once and the banner resource on each lantern", () => {
  const expected = [
    [2, 1, 0, 2, 1],
    [2, 0, 0, 4, 2],
    [0, 2, 1, 5, 1],
    [1, 2, 1, 3, 1],
    [0, 1, 2, 4, 0],
    [3, 0, 0, 4, 1],
    [1, 0, 0, 2, 2],
    [2, 2, 1, 4, 1],
    [4, 2, 0, 3, 2],
  ];
  for (let i = 0; i < STARTING.length; i++) {
    const start = STARTING[i];
    let s = newGame(DEFAULT_CONFIG);
    const actor = s.actor;
    s.starts = [{ ...structuredClone(start), action: "courtier" }, ...s.starts];
    s = step(s, { type: "draft", index: 0 });
    for (let j = 0; s.phase === "resolve"; j++) {
      assert.ok(j < 30);
      const action = core
        .actions(s)
        .find((a) => a.type === "choose" || a.type === "resource");
      assert.ok(action);
      s = step(s, action);
    }
    const p = s.players[actor];
    assert.deepEqual(
      [p.food, p.iron, p.pearl, p.coin, p.seal],
      expected[i],
      start.id,
    );
    const resource = start.id.startsWith("food")
      ? "food"
      : start.id.startsWith("iron")
        ? "iron"
        : "pearl";
    assert.deepEqual(p.lanterns[0], G(resource), start.id);
    const before = structuredClone(p);
    s.actor = actor;
    s.phase = "resolve";
    s.draftOrder = [];
    s.pending = [group(E("lantern"), G("point")), { kind: "endTurn" }];
    s = step(s, { type: "choose", index: 0 });
    for (let j = 0; s.actor === actor && s.phase === "resolve"; j++) {
      assert.ok(j < 30);
      const action = core
        .actions(s)
        .find((a) => a.type === "choose" || a.type === "pay");
      assert.ok(action);
      s = step(s, action);
    }
    assert.equal(s.players[actor][resource], before[resource] + 1, start.id);
    assert.equal(
      s.players[actor].coin,
      before.coin + (start.decree === "coin" ? 1 : 0),
      start.id,
    );
    assert.equal(
      s.players[actor].seal,
      before.seal + (start.decree === "seal" ? 1 : 0),
      start.id,
    );
  }
  for (const clan of ["courtier", "gardener", "warrior"] as const)
    assert.deepEqual(START_CARD(clan).lantern, { kind: "influence", n: 1 });
});

test("human confirms the last group reward; legacy games and AI keep automatic settlement", () => {
  for (const actor of [0, 1]) {
    let s = resolve(group(G("coin", 1), G("iron", 1)));
    s.players[actor].iron = 0;
    s.actor = actor;
    s.config.confirmRewardsAfterStep = 0;
    s = step(s, { type: "choose", index: 0 });
    if (actor === 0) {
      assert.equal(s.pending[0].kind, "group");
      assert.equal(s.players[actor].iron, 0);
      compare(s);
      s = step(s, { type: "choose", index: 0 });
    }
    assert.equal(s.players[actor].iron, 1);
  }
  const legacy = resolve(group(G("coin", 1), G("iron", 1)));
  legacy.players[0].iron = 0;
  assert.equal(step(legacy, { type: "choose", index: 0 }).players[0].iron, 1);
});

test("confirmation begins after the saved step boundary and retains single-choice effects", () => {
  let s = resolve(group(G("coin", 1), G("iron", 1)));
  s.config.confirmRewardsAfterStep = 1;
  s.players[0].iron = 0;
  s = step(s, { type: "choose", index: 0 });
  assert.equal(s.players[0].iron, 1);
  s.phase = "resolve";
  s.actor = 0;
  s.pending = [
    {
      kind: "choice",
      effects: [G("coin", 1), { kind: "choice", effects: [G("iron", 1)] }],
    },
    { kind: "endTurn" },
  ];
  s = step(s, { type: "choose", index: 1 });
  assert.equal(s.pending[0].kind, "choice");
  compare(s);
  s = step(s, { type: "choose", index: 0 });
  assert.equal(s.players[0].iron, 2);
});
