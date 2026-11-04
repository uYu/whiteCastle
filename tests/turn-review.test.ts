import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONFIG,
  advance,
  legalActions,
  newGame,
} from "../scripts/native-runtime.ts";
import { append, parseSave, replay } from "../src/game/storage.ts";
import {
  completedDiceReview,
  confirmDiceReview,
  undoDiceReview,
  currentDiceStart,
} from "../src/game/turn-review.ts";
import type { Action, Save } from "../src/game/types.ts";

function fixture() {
  const config = {
    ...DEFAULT_CONFIG,
    seed: 1761,
    difficulty: "easy" as const,
    confirmRewardsAfterStep: 0,
  };
  let game = newGame(config);
  let save: Save = { version: 1, rulesVersion: 2, config, actions: [] };
  while (game.phase !== "turn") {
    const options = legalActions(game);
    const action =
      options.find((a) => a.type === "choose") ??
      options.find((a) => a.type === "resource") ??
      options[0];
    const next = advance(game, action);
    assert.equal(completedDiceReview(save, game, next, action), undefined);
    save = append(save, action);
    game = next;
  }
  return { game, save };
}
function finishedTurn() {
  let { game, save } = fixture();
  const before = game;
  const original = save;
  const perform = (action: Action) => {
    const next = advance(game, action);
    const pendingConfirmation = completedDiceReview(save, game, next, action);
    save = {
      ...append(save, action),
      ...(pendingConfirmation ? { pendingConfirmation } : {}),
    };
    game = next;
  };
  perform({ type: "place", color: "coral", side: "right", space: "well" });
  assert.equal(currentDiceStart(save, game), original.actions.length);
  while (game.phase === "resolve") {
    assert.equal(
      save.pendingConfirmation,
      undefined,
      "do not confirm during a chain",
    );
    perform({ type: "choose", index: 0 });
  }
  return { before, original, game, save };
}

test("only a completed human dice action creates a confirmation boundary", () => {
  const { original, game, save } = finishedTurn();
  assert.equal(game.actor, 1);
  assert.deepEqual(save.pendingConfirmation, {
    start: original.actions.length,
    end: save.actions.length,
  });
  const action = legalActions(game)[0];
  assert.equal(
    completedDiceReview(save, game, advance(game, action), action),
    undefined,
  );
});

test("confirm preserves all actions and results and removes the gate", () => {
  const { game, save } = finishedTurn();
  const confirmed = confirmDiceReview(save);
  assert.equal(confirmed.pendingConfirmation, undefined);
  assert.deepEqual(confirmed.actions, save.actions);
  assert.deepEqual(replay(confirmed), game);
});

test("undo restores the complete dice action including resources and chains", () => {
  const { before, original, save } = finishedTurn();
  const undone = undoDiceReview(save);
  assert.deepEqual(undone, original);
  assert.deepEqual(replay(undone), before);
  assert.deepEqual(
    undoDiceReview(undone),
    undone,
    "cannot rewind earlier actions again",
  );
});

test("pending confirmation survives save/reload and remains reversible", () => {
  const { save, before } = finishedTurn();
  const loaded = parseSave(JSON.stringify(save));
  assert.deepEqual(loaded.pendingConfirmation, save.pendingConfirmation);
  assert.deepEqual(replay(undoDiceReview(loaded)), before);
});

test("import rejects confirmation ranges outside the latest completed dice action", () => {
  const { save } = finishedTurn();
  for (const pendingConfirmation of [
    { start: -1, end: save.actions.length },
    { start: save.pendingConfirmation!.start, end: 1 },
    { start: 0, end: save.actions.length },
  ])
    assert.throws(
      () => parseSave(JSON.stringify({ ...save, pendingConfirmation })),
      /行动确认/,
    );
});
