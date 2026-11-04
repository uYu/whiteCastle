import test from "node:test";
import assert from "node:assert/strict";
import {
  newGame,
  DEFAULT_CONFIG,
  advance,
  legalActions,
} from "../scripts/native-runtime.ts";
import {
  BLUE_YARD_FACES,
  YELLOW_YARD_FACES,
  yardFaceFor,
} from "../src/game/yards.ts";
import { replay } from "../src/game/storage.ts";
import type { Action, Config } from "../src/game/types.ts";

test("seeded Yard setup varies, uses two blue and two yellow base-game faces, and renders its actual effects", () => {
  const layouts = new Set<string>();
  for (let seed = 0; seed < 32; seed++) {
    const config = { ...DEFAULT_CONFIG, seed };
    const game = newGame(config);
    assert.deepEqual(game, newGame(config));
    assert.deepEqual(
      game.yards.map((y) => [y.cost, y.value, y.effects.length]),
      [
        [1, 1, 1],
        [3, 1, 1],
        [5, 2, 2],
      ],
    );
    const blue = [game.yards[2].effects[0], game.yards[1].effects[0]].map(
      (e) => yardFaceFor(e)?.id,
    );
    const yellow = [game.yards[2].effects[1], game.yards[0].effects[0]].map(
      (e) => yardFaceFor(e)?.id,
    );
    assert.equal(new Set(blue).size, 2);
    assert.equal(new Set(yellow).size, 2);
    assert.ok(blue.every((id) => BLUE_YARD_FACES.some((f) => f.id === id)));
    assert.ok(yellow.every((id) => YELLOW_YARD_FACES.some((f) => f.id === id)));
    layouts.add(JSON.stringify(game.yards));
  }
  assert.ok(layouts.size > 24);
  assert.equal(BLUE_YARD_FACES.length, 8);
  assert.equal(YELLOW_YARD_FACES.length, 8);
  assert.equal(
    yardFaceFor({ kind: "castle", color: "black", light: false })?.id,
    "yard-blue-black",
  );
});
test("untagged saved games retain the introductory Yard layout and original RNG sequence", () => {
  const { yardSetup: _mode, ...config } = DEFAULT_CONFIG;
  const game = newGame(config);
  assert.deepEqual(
    game.yards.map((y) => y.effects),
    [
      [{ kind: "gain", resource: "point", n: 2 }],
      [{ kind: "castle", color: "white" }],
      [
        { kind: "castle", color: "black" },
        { kind: "influence", n: 2 },
      ],
    ],
  );
  assert.equal(game.rng, 3080086314);
  assert.deepEqual(
    game.starts.map((s) => [s.id, s.action]),
    [
      ["pearl2", "courtier"],
      ["food2", "warrior"],
      ["food1", "warrior"],
    ],
  );
  assert.deepEqual(
    Object.values(game.bridges).map((d) => d.map((v) => v.value)),
    [
      [1, 2, 6],
      [1, 3, 4],
      [1, 4, 4],
    ],
  );
});
test("both setup modes survive action-log save replay without changing a live game layout", () => {
  for (const mode of [undefined, "random"] as const) {
    const config: Config = {
      seed: 1761,
      difficulty: "normal",
      humanFirst: true,
      ...(mode ? { yardSetup: mode } : {}),
    };
    let game = newGame(config);
    const actions: Action[] = [];
    for (let i = 0; i < 24; i++) {
      const action =
        legalActions(game).find((a) => a.type === "stop") ??
        legalActions(game)[0];
      actions.push(action);
      game = advance(game, action);
    }
    assert.deepEqual(
      replay({ version: 1, rulesVersion: 2, config, actions }),
      game,
    );
  }
});
