import test from "node:test";
import assert from "node:assert/strict";
import {
  advance,
  core,
  DEFAULT_CONFIG,
  legalOptions,
  newGame,
} from "../scripts/native-runtime.ts";
import { G, START_CARD, STEWARDS } from "../src/game/data.ts";
import { roomClimbs, roomRowActions } from "../src/game/tabletop.ts";
import { reviewCardRows } from "../src/game/action-review.ts";

function fixture() {
  const s = newGame({ ...DEFAULT_CONFIG, confirmRewardsAfterStep: 0 });
  s.phase = "resolve";
  s.turn = 1;
  s.actor = 0;
  s.draftOrder = [];
  s.pending = [
    { kind: "court", gate: false, climb: true },
    { kind: "endTurn" },
  ];
  s.players[0].pearl = 7;
  s.players[0].card = START_CARD("courtier");
  s.players[0].courtiers = [{ floor: 0, room: "gate" }];
  s.rooms[0].card = STEWARDS[7]; // Seal + chosen resource; dark; iron + food.
  s.rooms[1].card = STEWARDS[7]; // Same artwork must not become a target.
  s.decks[0] = [STEWARDS[14], STEWARDS[1]];
  return s;
}
const climb = { type: "climb", courtier: 0, steps: 1, room: "room0" } as const;

test("a highlighted card uses the exact room and selected courtier, including the daimyo", () => {
  const s = fixture();
  s.players[0].courtiers.push({ floor: 1, room: "room2" }, { floor: 2, room: "room4" });
  const options = legalOptions(s);
  assert.deepEqual(roomClimbs(options, "room0").map(o => o.action), [climb]);
  assert.deepEqual(roomClimbs(options, "room3").map(o => o.action.steps), [2, 1]);
  const held = { kind: "courtier", index: 1 } as const;
  assert.deepEqual(roomClimbs(options, "room0", held), []);
  assert.deepEqual(roomClimbs(options, "room3", held).map(o => o.action.courtier), [1]);
  assert.deepEqual(roomClimbs(options, "daimyo", held).map(o => o.action.steps), [2]);
  assert.deepEqual(roomClimbs(options, "room0", { kind: "courtier", index: null }), []);
  assert.deepEqual(roomClimbs(legalOptions(advance(s, climb)), "room0"), []);
});

test("C++ reveals a replacement only after the entire light reward, across bridge round trips", () => {
  let s = fixture();
  const old = s.players[0].card;
  s = advance(s, climb);
  assert.equal(s.rooms[0].card.id, "s8");
  assert.equal(s.players[0].card.id, "s8");
  assert.deepEqual(s.players[0].lanterns, [old.lantern]);
  assert.equal(s.decks[0].length, 2);
  assert.deepEqual(s.pending[1], { kind: "refillRoom", room: 0 });
  s = advance(s, { type: "choose", index: 0 });
  assert.equal(s.pending[0].kind, "group");
  s = advance(s, { type: "choose", index: 1 });
  assert.equal(s.pending[0].kind, "resource");
  assert.equal(s.rooms[0].card.id, "s8");
  s = advance(s, { type: "resource", resource: "food" });
  assert.equal(s.rooms[0].card.id, "s8");
  s = advance(s, { type: "choose", index: 0 });
  assert.equal(s.rooms[0].card.id, "s15");
  assert.deepEqual(
    s.decks[0].map((c) => c.id),
    ["s2"],
  );
  assert.equal(s.players[0].card.id, "s8");
});

test("light choices target exact printed rows of the original room, including opponent review", () => {
  const before = fixture();
  before.players[0].seal = 1;
  const s = advance(before, climb);
  const rows = roomRowActions(s, 0, legalOptions(s));
  assert.deepEqual(
    rows.map((r) => r.row),
    [0, 2],
  );
  assert.deepEqual(
    rows.map((r) => r.action),
    [
      { type: "choose", index: 0 },
      { type: "choose", index: 1 },
    ],
  );
  assert.deepEqual(roomRowActions(s, 1, legalOptions(s)), []);
  assert.deepEqual(reviewCardRows(s, rows[1].action), {
    room: 0,
    player: null,
    rows: [2],
  });
  const copy = core.advance(s, { type: "trade", resource: "coin" });
  // A legal exchange serializes the pending reward without resolving it.
  assert.equal(copy.pending[0].kind, "choice");
  assert.deepEqual(
    roomRowActions(copy, 0, legalOptions(copy)).map((r) => r.row),
    [0, 2],
  );
});

test("a light Lantern uses the just-retired Domain card before replacement", () => {
  let s = fixture();
  s.rooms[0].card = STEWARDS[3];
  s.players[0].lanterns = [G("food")];
  s = advance(s, climb);
  s = advance(s, { type: "choose", index: 1 });
  assert.equal(s.rooms[0].card.id, "s4");
  assert.equal(s.pending[0].kind, "group");
  let guard = 0;
  while (s.pending[0]?.kind !== "court" && s.phase === "resolve") {
    assert.ok(guard++ < 12);
    const a =
      core.rewardInteraction(s).automatic ??
      (s.pending[0]?.kind === "group"
        ? ({ type: "choose", index: 0 } as const)
        : null);
    assert.ok(a);
    s = advance(s, a);
  }
  assert.equal(s.players[0].food, 1);
  assert.equal(s.players[0].influence, 1);
  assert.equal(s.rooms[0].card.id, "s15");
});

test("empty deck retains the room and Domain cards; declining a light reward still refills", () => {
  const empty = fixture();
  empty.decks[0] = [];
  let s = advance(empty, climb);
  assert.equal(s.players[0].card.id, "start-courtier");
  assert.deepEqual(s.players[0].lanterns, []);
  assert.ok(!s.pending.some((t) => t.kind === "refillRoom"));
  s = advance(s, { type: "choose", index: 1 });
  assert.equal(s.rooms[0].card.id, "s8");
  let skip = advance(fixture(), climb);
  skip = advance(skip, { type: "stop" });
  assert.equal(skip.rooms[0].card.id, "s15");
});
