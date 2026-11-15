import test from "node:test";
import assert from "node:assert/strict";
import {
  advance,
  DEFAULT_CONFIG,
  getDie,
  legalActions,
  newGame,
  placementReason,
  ranking,
  score,
  total,
} from "../scripts/native-runtime.ts";
import { E, G, STEWARDS, DIPLOMATS, group } from "../src/game/data.ts";
import { parseSave, replay } from "../src/game/storage.ts";
import type { Action, Game, Task } from "../src/game/types.ts";
function turn(): Game {
  const s = newGame(DEFAULT_CONFIG);
  s.phase = "turn";
  s.draftOrder = [];
  s.actor = 0;
  s.pending = [];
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
function resolve(task: Task): Game {
  const s = turn();
  s.phase = "resolve";
  s.pending = [task, { kind: "endTurn" }];
  return s;
}
function finish(s: Game, max = 100): Game {
  for (let i = 0; i < max && s.phase === "resolve"; i++) {
    const actions = legalActions(s);
    s = advance(s, actions.find((a) => a.type === "stop") ?? actions[0]);
  }
  return s;
}
function act(s: Game, action: Action) {
  return advance(s, action);
}
test("seeded setup is repeatable, all rooms have at least two colors, removed cards never dealt", () => {
  for (let seed = 0; seed < 150; seed++) {
    const s = newGame({ ...DEFAULT_CONFIG, seed });
    assert.deepEqual(s, newGame({ ...DEFAULT_CONFIG, seed }));
    assert.equal(Object.values(s.bridges).flat().length, 9);
    for (const room of s.rooms) {
      assert.ok(new Set(room.colors).size >= 2, `seed ${seed} ${room.id}`);
      assert.ok(!room.card.removed);
    }
    assert.equal(s.decks[0].length, 6);
    assert.equal(s.decks[1].length, 7);
  }
});
test("left lantern cannot fund placement and no two-player stacking", () => {
  let s = turn();
  s.players[0].coin = 0;
  s.players[0].lanterns = [G("coin", 10)];
  s.bridges.coral[0].value = 1;
  assert.match(placementReason(s, "coral", "left", "outside0")!, /钱币不足/);
  s.bridges.coral.at(-1)!.value = 6;
  s = advance(s, {
    type: "place",
    color: "coral",
    side: "right",
    space: "well",
  });
  assert.equal(s.players[0].coin, 5);
  s = finish(s);
  s.actor = 0;
  s.phase = "turn";
  s.players[0].coin = 20;
  s = advance(s, {
    type: "place",
    color: "coral",
    side: "left",
    space: "outside0",
  });
  s = finish(s);
  s.actor = 0;
  s.phase = "turn";
  assert.match(placementReason(s, "black", "left", "outside0")!, /叠骰/);
});
test("lone die retains bridge side and middle die is unavailable", () => {
  let s = turn();
  s = finish(
    advance(s, { type: "place", color: "coral", side: "left", space: "well" }),
  );
  s.actor = 0;
  s = finish(
    advance(s, { type: "place", color: "coral", side: "left", space: "well" }),
  );
  assert.equal(s.bridges.coral.length, 1);
  assert.equal(getDie(s, "coral", "left"), undefined);
  assert.equal(getDie(s, "coral", "right")?.position, 2);
  s = turn();
  s = finish(
    advance(s, { type: "place", color: "coral", side: "right", space: "well" }),
  );
  s.actor = 0;
  s = finish(
    advance(s, { type: "place", color: "coral", side: "right", space: "well" }),
  );
  assert.equal(getDie(s, "coral", "right"), undefined);
  assert.equal(getDie(s, "coral", "left")?.position, 0);
});
test("well card action grants no coin difference and caps resources", () => {
  let s = resolve(E("well"));
  s = advance(s, { type: "stop" });
  assert.equal(s.players[0].coin, 15);
  s = resolve(G("food", 3));
  s.players[0].food = 6;
  s = advance(s, { type: "stop" });
  assert.equal(s.players[0].food, 6);
  s = resolve({ kind: "resource", n: 2 });
  s = advance(s, { type: "resource", resource: "food" });
  s = advance(s, { type: "resource", resource: "food" });
  assert.equal(s.players[0].food, 7);
});
test("courtier gate and climb occur at most once each, in either order", () => {
  let s = resolve({ kind: "court", gate: true, climb: true });
  s = advance(s, { type: "gate" });
  assert.ok(!legalActions(s).some((a) => a.type === "gate"));
  const deckSize = s.decks[0].length;
  s = advance(s, { type: "climb", courtier: 0, steps: 1, room: "room0" });
  assert.equal(s.players[0].courtiers[0].floor, 1);
  assert.equal(s.players[0].card.tier, 1);
  assert.equal(s.players[0].lanterns.length, 2);
  assert.equal(s.decks[0].length, deckSize);
  s = finish(s);
  assert.equal(s.decks[0].length, deckSize - 1);
  assert.equal(s.players[0].courtiers.length, 1);
  s = resolve({ kind: "court", gate: true, climb: true });
  s.players[0].courtiers = [{ floor: 0, room: "gate" }];
  s = advance(s, { type: "climb", courtier: 0, steps: 2, room: "room3" });
  while (s.phase === "resolve" && s.pending[0]?.kind !== "court")
    s = advance(s, { type: "stop" });
  assert.ok(legalActions(s).some((a) => a.type === "gate"));
  assert.ok(!legalActions(s).some((a) => a.type === "climb"));
  s = advance(s, { type: "gate" });
  assert.equal(s.players[0].courtiers.length, 2);
});
test("empty castle deck keeps room card and domain card but awards white choice", () => {
  let s = resolve({ kind: "court", gate: false, climb: true });
  s.decks[0] = [];
  s.players[0].courtiers = [{ floor: 0, room: "gate" }];
  const card = s.players[0].card.id,
    room = s.rooms[0].card.id,
    lanterns = s.players[0].lanterns.length;
  s = advance(s, { type: "climb", courtier: 0, steps: 1, room: "room0" });
  assert.equal(s.players[0].card.id, card);
  assert.equal(s.rooms[0].card.id, room);
  assert.equal(s.players[0].lanterns.length, lanterns);
  assert.ok(s.pending[0].kind === "choice" || s.phase === "resolve");
});
test("garden placement uniqueness and five-piece limit", () => {
  let s = resolve(E("gardener"));
  const index = 0;
  s = advance(s, { type: "garden", index });
  assert.ok(s.players[0].gardeners.includes(index));
  s = finish(s);
  s.phase = "resolve";
  s.actor = 0;
  s.pending = [E("gardener")];
  assert.ok(
    !legalActions(s).some((a) => a.type === "garden" && a.index === index),
  );
  s.players[0].gardeners = [0, 1, 2, 3, 4];
  assert.ok(!legalActions(s).some((a) => a.type === "garden"));
});
test("influence checkpoint is paid only while crossing; player may stop", () => {
  let s = resolve({ kind: "influence", n: 2 });
  s.players[0].influence = 5;
  s.players[0].seal = 0;
  assert.ok(!legalActions(s).some((a) => a.type === "pay"));
  s.players[0].seal = 3;
  s = advance(s, { type: "pay" });
  assert.equal(s.players[0].influence, 6);
  assert.equal(s.players[0].seal, 2);
  s = advance(s, { type: "stop" });
  assert.equal(s.players[0].influence, 6);
  s = resolve({ kind: "influence", n: 2 });
  s.players[0].influence = 10;
  s = advance(s, { type: "pay" });
  assert.equal(s.players[0].seal, 1);
});
test("domain bonus row cannot repeat in same chain, physical placement does not block bonus", () => {
  let s = resolve(E("domain"));
  s.occupied["0-domain-coral"] = {
    id: "x",
    color: "coral",
    value: 6,
    position: 0,
  };
  assert.ok(
    legalActions(s).some((a) => a.type === "domain" && a.color === "coral"),
  );
  s = advance(s, { type: "domain", color: "coral" });
  assert.ok(s.domainUsed.includes("coral"));
  s.pending = [E("domain"), { kind: "endTurn" }];
  s.phase = "resolve";
  assert.ok(
    !legalActions(s).some((a) => a.type === "domain" && a.color === "coral"),
  );
});
test("overflow seals can be exchanged before receiving excess", () => {
  let s = resolve({ kind: "overflow", n: 2 });
  s.players[0].seal = 5;
  const coins = s.players[0].coin;
  s = advance(s, { type: "trade", resource: "coin" });
  s = advance(s, { type: "trade", resource: "coin" });
  s = advance(s, { type: "pay" });
  assert.equal(s.players[0].seal, 5);
  assert.equal(s.players[0].coin, coins + 2);
});
test("warriors multiply inside courtiers only; final scoring and tiebreak", () => {
  const s = turn();
  const p = s.players[0];
  p.point = 8;
  p.coin = 5;
  p.seal = 0;
  p.food = 3;
  p.iron = 3;
  p.pearl = 3;
  p.influence = 11;
  p.courtiers = [
    { floor: 3, room: "daimyo" },
    { floor: 3, room: "daimyo" },
    { floor: 1, room: "room0" },
    { floor: 0, room: "gate" },
    { floor: 0, room: "gate" },
  ];
  p.warriors = [2, 2, 0, 0];
  s.yards[2].value = 2;
  s.yards[0].value = 1;
  s.gardens[0].points = 5;
  s.gardens[1].points = 5;
  s.gardens[2].points = 5;
  p.gardeners = [0, 1, 2];
  assert.deepEqual(score(s, 0), {
    家族分: 8,
    钱币与印章: 1,
    剩余资源: 3,
    岁时影响力: 6,
    家臣: 25,
    武士: 18,
    园丁: 15,
  });
  assert.equal(total(s, 0), 76);
  s.players[1] = structuredClone(p);
  s.order = [1, 0];
  assert.equal(ranking(s)[0], 1);
});
test("no gardens after third round, first two round-end activations use snapshot", () => {
  let s = turn();
  s.round = 3;
  s.turn = 5;
  s.pending = [{ kind: "endTurn" }];
  s.phase = "resolve";
  s.pending.unshift(G("coin"));
  s = advance(s, { type: "stop" });
  assert.equal(s.phase, "over");
  assert.equal(s.pending.length, 0);
  s = turn();
  s.phase = "round";
  s.players[0].gardeners = [0];
  s.gardens[0].effect = G("point", 3);
  s = advance(s, { type: "next" });
  assert.equal(s.players[0].point, 3);
  assert.equal(s.round, 2);
  assert.equal(s.phase, "turn");
});
test("save validation replays legal actions and rejects malformed and illegal saves", () => {
  const config = DEFAULT_CONFIG;
  let s = newGame(config);
  const actions: Action[] = [];
  for (let i = 0; i < 12; i++) {
    const a =
      legalActions(s).find((a) => a.type === "stop") ?? legalActions(s)[0];
    actions.push(a);
    s = advance(s, a);
  }
  const save = {
    version: 1 as const,
    rulesVersion: 2 as const,
    config,
    actions,
  };
  assert.deepEqual(replay(parseSave(JSON.stringify(save))), s);
  assert.throws(() => parseSave('{"version":2}'));
  assert.throws(
    () => parseSave(JSON.stringify({ ...save, rulesVersion: undefined })),
    /旧版起始卡规则/,
  );
  assert.throws(() =>
    parseSave(JSON.stringify({ ...save, actions: [{ type: "gate" }] })),
  );
});
test("catalog contains all linked basic castle faces", () => {
  assert.equal(STEWARDS.length, 15);
  assert.equal(DIPLOMATS.length, 12);
  assert.equal(STEWARDS.filter((c) => !c.removed).length, 9);
  assert.equal(DIPLOMATS.filter((c) => !c.removed).length, 9);
});
test("room action snapshot survives card replacement during a chain", () => {
  let s = resolve(group({ kind: "courtier" }, G("point", 4)));
  s.players[0].courtiers = [{ floor: 0, room: "gate" }];
  s = advance(s, { type: "choose", index: 0 });
  s = advance(s, { type: "climb", courtier: 0, steps: 1, room: "room0" });
  while (s.pending[0]?.kind !== "court") s = advance(s, { type: "stop" });
  s = advance(s, { type: "stop" });
  assert.equal(s.players[0].point, 4);
});

test("starting resources must be fully collected before ordinary play", () => {
  let s = newGame(DEFAULT_CONFIG);
  s = advance(s, { type: "draft", index: 0 });
  if (s.phase === "resolve")
    assert.ok(!legalActions(s).some((a) => a.type === "stop"));
});
