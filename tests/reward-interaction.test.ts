import test from "node:test";
import assert from "node:assert/strict";
import {
  core,
  advance,
  DEFAULT_CONFIG,
  newGame,
} from "../scripts/native-runtime.ts";
import { parseSave, replay } from "../src/game/storage.ts";
import { confirmationRows, undoOperation } from "../src/game/turn-review.ts";
import { linkedPayment, singleRewardSelection } from "../src/game/tabletop.ts";
import { thinkingBudget } from "../src/game/search-engines.ts";
import { blockedGuidance } from "../src/game/action-labels.ts";
import type { Task, Save } from "../src/game/types.ts";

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

test("blocked garden quotes only unoccupied destinations and an affordable exchange", () => {
  const s = fixture({ kind: "gardener" });
  s.gardens.forEach((garden, index) => { garden.cost = index === 0 ? 1 : 3; });
  const p = s.players[0];
  p.gardeners = [0];
  p.food = 2;
  p.seal = 1;
  const costs = core.rewardInteraction(s).blockedCosts!;
  assert.deepEqual(costs, [{ resource: "food", required: 3, exchangeSeals: 0 }]);
  assert.match(blockedGuidance(s, costs).join(""), /3 粮食，现有 2，还差 1/);
  p.seal = 2;
  assert.match(blockedGuidance(s, core.rewardInteraction(s).blockedCosts!).join(""), /2 枚印章兑换 1 粮食/);
  const exchanged = advance(s, { type: "trade", resource: "food" });
  assert.equal(core.rewardInteraction(exchanged).blockedCosts, undefined);
  assert.ok(core.actions(exchanged).some(a => a.type === "garden"));
  p.gardeners = [0, 1, 2, 3, 4];
  assert.match(blockedGuidance(s, core.rewardInteraction(s).blockedCosts!)[0], /全部派出/);
});

test("blocked costs distinguish depleted reserves, iron, court choices and payment", () => {
  const s = fixture({ kind: "warrior" });
  const reasons = () => blockedGuidance(s, core.rewardInteraction(s).blockedCosts!).join("");
  const p = s.players[0];
  assert.match(reasons(), /1 铁/);
  p.warriors = [0, 0, 1, 1, 2];
  assert.match(reasons(), /没有待命的武士/);
  s.pending[0] = { kind: "court", gate: true, climb: true };
  assert.match(reasons(), /2 钱币.*先谒见/);
  p.courtiers = [{ floor: 0, room: "gate" }];
  assert.match(reasons(), /2 钱币.*2 珍珠母/);
  p.courtiers = [{ floor: 3, room: "daimyo" }];
  s.pending[0] = { kind: "court", gate: false, climb: true };
  assert.match(reasons(), /大名居室/);
  s.pending[0] = { kind: "pay", resource: "seal", n: 1, effect: { kind: "gardener" } };
  assert.match(reasons(), /园丁行动需要 1 大名印章/);
  p.seal = 1;
  assert.equal(core.rewardInteraction(s).blockedCosts, undefined);
});

test("one printed payment opens the garden, undoes once and is itemized on confirmation", () => {
  const save: Save = {
    version: 1, rulesVersion: 2,
    config: { ...DEFAULT_CONFIG, seed: 2, difficulty: "hard", dieSetup: "random-v1", confirmRewardsAfterStep: 0 },
    actions: [
      { type: "draft", index: 0 }, { type: "choose", index: 0 }, { type: "choose", index: 0 },
      { type: "draft", index: 0 }, ...Array.from({ length: 4 }, () => ({ type: "choose" as const, index: 0 })),
      { type: "place", color: "black", side: "right", space: "room1" },
    ],
    undoStart: 8,
  };
  const before = replay(save);
  const selection = { type: "choose", index: 0 } as const;
  assert.equal(singleRewardSelection(before, core.actions(before)), null);
  const selected = advance(before, selection);
  const payment = linkedPayment(before, selection, selected, s => core.actions(s));
  assert.deepEqual(payment, { type: "pay" });
  const paid = advance(selected, payment!);
  assert.equal(paid.players[0].seal, before.players[0].seal - 1);
  assert.equal(paid.pending[0].kind, "gardener");
  save.actions.push(selection, payment!);
  assert.deepEqual(replay(undoOperation(save, false)), before);
  save.actions.push({ type: "garden", index: 0 }, selection);
  save.pendingConfirmation = { start: 8, end: save.actions.length };
  const rows = confirmationRows(parseSave(JSON.stringify(save)), advance);
  assert.match(rows[0].title, /竹之间/);
  assert.deepEqual(rows.flatMap(r => r.changes), [
    { resource: "coin", amount: 1 }, { resource: "seal", amount: -1 },
    { resource: "food", amount: -2 }, { resource: "food", amount: 1 },
  ]);
  assert.match(rows[2].title, /派园丁/);
  assert.equal(rows[3].title, "点亮灯笼");
  assert.equal(rows[4].title, "灯笼奖励");
  selected.players[0].seal = 0;
  assert.equal(linkedPayment(before, selection, selected, s => core.actions(s)), undefined);
});

test("the three-iron yard opens the only effect, leaving the real castle row choice to the player", () => {
  const s = fixture({ kind: "warrior" });
  s.players[0].iron = 3;
  s.yards[1].effects = [{ kind: "castle", color: "white" }];
  const yard = advance(s, { type: "warrior", yard: 1 });
  const automatic = singleRewardSelection(yard, core.actions(yard));
  assert.deepEqual(automatic, { type: "choose", index: 0 });
  const castle = advance(yard, automatic!);
  assert.equal(castle.players[0].iron, 0);
  assert.equal(castle.pending[0].kind, "castle");
  assert.equal(singleRewardSelection(castle, core.actions(castle)), null);
  assert.ok(core.actions(castle).some(a => a.type === "castle"));
  const choices = fixture({ kind: "group", effects: [{ kind: "gardener" }, { kind: "warrior" }] });
  assert.equal(singleRewardSelection(choices, core.actions(choices)), null);
});

test("thinking clock separates opening from the first die but shares time with follow-ups", () => {
  const s = newGame({ ...DEFAULT_CONFIG, difficulty: "hard" });
  const draft = thinkingBudget(s);
  assert.equal(draft.totalMs, 5000);
  s.phase = "turn";
  const die = thinkingBudget(s);
  assert.equal(die.totalMs, 10000);
  assert.notEqual(draft.key, die.key);
  s.phase = "resolve";
  s.occupied.room0 = s.bridges.coral[0];
  assert.deepEqual(thinkingBudget(s), die);
  s.turn++;
  assert.notEqual(thinkingBudget(s).key, die.key);
  s.config.difficulty = "normal";
  assert.equal(thinkingBudget(s).totalMs, 5000);
});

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
    resourceRoom: { food: 7, iron: 7, pearl: 7 },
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

test("lantern advances free influence automatically but preserves exclusive choices", () => {
  const bird: Task = { kind: "influence", n: 2 };
  let s = fixture({ kind: "group", effects: [{ kind: "warrior" }, bird] });
  for (const expected of [
    { type: "choose", index: 1 },
    { type: "pay" },
    { type: "pay" },
  ]) {
    const a = core.rewardInteraction(s).automatic;
    assert.deepEqual(a, expected);
    s = advance(s, a!);
  }
  assert.equal(s.players[0].influence, 2);
  assert.equal(s.pending[0].kind, "group");
  assert.equal(
    core.rewardInteraction(
      fixture({ kind: "choice", effects: [bird, gain("coin")] }),
    ).automatic,
    null,
  );
});

test("unable or unwilling to cross a gate stops only this movement", () => {
  for (const [position, cost] of [
    [5, 1],
    [10, 2],
    [14, 3],
  ]) {
    for (const seals of [cost - 1, cost]) {
      let s = fixture({
        kind: "group",
        effects: [
          { kind: "influence", n: 1 },
          { kind: "resource", n: 2 },
        ],
      });
      s.players[0].influence = position;
      s.players[0].seal = seals;
      assert.deepEqual(core.rewardInteraction(s), {
        automatic: null,
        canSkip: false,
      });
      s = advance(s, { type: "choose", index: 0 });
      const interaction = core.rewardInteraction(s);
      assert.equal(interaction.canSkip, seals === cost);
      assert.deepEqual(
        interaction.automatic,
        seals === cost ? null : { type: "stop" },
      );
      s = advance(s, { type: "stop" });
      assert.equal(s.players[0].seal, seals);
      assert.equal(s.players[0].influence, position);
      s = advance(s, core.rewardInteraction(s).automatic!);
      assert.deepEqual(s.pending[0], { kind: "resource", n: 2 });
    }
  }
});

test("a single lantern bird moves to the gate before asking for payment", () => {
  let s = fixture({ kind: "group", effects: [{ kind: "influence", n: 3 }] });
  s.players[0].influence = 4;
  s.players[0].seal = 1;
  for (let i = 0; i < 2; i++)
    s = advance(s, core.rewardInteraction(s).automatic!);
  assert.equal(s.players[0].influence, 5);
  assert.deepEqual(core.rewardInteraction(s), {
    automatic: null,
    canSkip: true,
  });
  s = advance(s, { type: "pay" });
  s = advance(s, core.rewardInteraction(s).automatic!);
  assert.equal(s.players[0].influence, 7);
  assert.equal(s.players[0].seal, 0);
});

test("three resource picks replay together, count repeated picks and undo as one", () => {
  const config = {
    ...DEFAULT_CONFIG,
    seed: 5,
    humanFirst: false,
    confirmRewardsAfterStep: 0,
    dieSetup: "random-v1" as const,
    yardSetup: "random" as const,
  };
  const save: Save = {
    version: 1,
    rulesVersion: 2,
    config,
    actions: [{ type: "draft", index: 0 }],
  };
  let s = replay(save);
  while (core.rewardInteraction(s).automatic) {
    const action = core.rewardInteraction(s).automatic!;
    save.actions.push(action);
    s = advance(s, action);
  }
  assert.deepEqual(s.pending[0], { kind: "resource", n: 3 });
  const start = save.actions.length;
  for (const resource of ["food", "iron", "food"] as const) {
    const action = { type: "resource" as const, resource };
    save.actions.push(action);
    s = advance(s, action);
  }
  assert.deepEqual(replay(parseSave(JSON.stringify(save))), s);
  assert.equal(s.players[0].food, 2);
  assert.equal(s.players[0].iron, 1);
  assert.equal(
    undoOperation({ ...save, undoStart: 0 }, false).actions.length,
    start,
  );
});
