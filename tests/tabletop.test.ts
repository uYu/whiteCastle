import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONFIG,
  newGame,
  legalOptions,
  advance,
} from "../src/game/engine.ts";
import { pieceActions, lanternHistory } from "../src/game/tabletop.ts";
import type { Game, Option } from "../src/game/types.ts";
import { STEWARDS, G } from "../src/game/data.ts";
function court(): Game {
  const s = newGame(DEFAULT_CONFIG);
  s.phase = "resolve";
  s.draftOrder = [];
  s.actor = 0;
  s.pending = [{ kind: "court", gate: true, climb: true }, { kind: "endTurn" }];
  const p = s.players[0];
  p.coin = 10;
  p.pearl = 7;
  p.courtiers = [
    { floor: 0, room: "gate" },
    { floor: 1, room: "room1" },
    { floor: 2, room: "room3" },
  ];
  return s;
}
test("a picked courtier only offers moves for that physical piece", () => {
  const s = court(),
    options = legalOptions(s);
  for (let index = 0; index < 3; index++) {
    const actions = pieceActions({ kind: "courtier", index }, options);
    assert.ok(actions.length > 0);
    assert.ok(actions.every((a) => a.type === "climb" && a.courtier === index));
  }
  assert.deepEqual(pieceActions({ kind: "courtier", index: null }, options), [
    { type: "gate" },
  ]);
  assert.deepEqual(
    pieceActions({ kind: "gardener", index: null }, options),
    [],
  );
});
test("no second climb is offered after placing a courtier into a room", () => {
  let s = court();
  s = advance(s, { type: "climb", courtier: 0, steps: 1, room: "room0" });
  while (s.pending[0]?.kind !== "court") {
    s = advance(s, { type: "stop" });
  }
  assert.deepEqual(
    pieceActions({ kind: "courtier", index: 0 }, legalOptions(s)),
    [],
  );
  assert.ok(
    pieceActions({ kind: "courtier", index: null }, legalOptions(s)).some(
      (a) => a.type === "gate",
    ),
  );
});
test("reserve gardener and warrior targets cannot cross professions", () => {
  const options: Option[] = [
    { action: { type: "garden", index: 4 }, label: "garden" },
    { action: { type: "warrior", yard: 2 }, label: "warrior" },
  ];
  assert.deepEqual(pieceActions({ kind: "gardener", index: null }, options), [
    { type: "garden", index: 4 },
  ]);
  assert.deepEqual(pieceActions({ kind: "warrior", index: null }, options), [
    { type: "warrior", yard: 2 },
  ]);
});
test("lantern display recovers the actual starting card and retired action cards", () => {
  const s = newGame(DEFAULT_CONFIG),
    p = s.players[0];
  p.start = "百工之礼";
  p.name = "青岚家";
  p.card = STEWARDS[4];
  p.lanterns = [G("food"), { kind: "influence", n: 1 }];
  s.log = ["青岚家选择百工之礼 / 武士", "青岚家取得执事 05，旧卡加入灯笼区"];
  let history = lanternHistory(s, 0);
  assert.equal(history.starting?.id, "food2");
  assert.deepEqual(
    history.retired.map((c) => c.id),
    ["start-warrior"],
  );
  s.log.push("青岚家取得外交官 03，旧卡加入灯笼区");
  history = lanternHistory(s, 0);
  assert.deepEqual(
    history.retired.map((c) => c.id),
    ["start-warrior", "s5"],
  );
  assert.equal(history.retired[1].lantern.kind, "gain");
});
