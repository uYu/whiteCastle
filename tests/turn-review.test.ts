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
  currentRoundStart,
  trackOperation,
  undoOperation,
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

function roundFixture() {
  let { game, save } = fixture();
  for (let step = 0; game.phase !== "round"; step++) {
    assert.ok(step < 150);
    const options = legalActions(game);
    const action =
      options.find((a) => a.type === "place" && a.space === "outside0") ??
      options.find((a) => a.type === "place") ??
      options.find((a) => a.type === "garden") ??
      options.find((a) => a.type === "resource" && a.resource === "food") ??
      options.find((a) => a.type === "choose") ??
      options.find((a) => a.type === "stop") ??
      options[0];
    game = advance(game, action);
    save = append(save, action);
  }
  return { game, save };
}

test("the whole round-end garden chain can be found after reload and undone together", () => {
  const original = roundFixture();
  let { game, save } = original;
  const start = save.actions.length;
  const next: Action = { type: "next" };
  game = advance(game, next);
  save = append(save, next);
  assert.equal(game.phase, "resolve");
  const loaded = parseSave(JSON.stringify(save));
  assert.equal(currentRoundStart(loaded, replay(loaded)), start);
  assert.deepEqual(
    replay({ ...loaded, actions: loaded.actions.slice(0, start) }),
    original.game,
  );
  for (let steps = 0; game.phase === "resolve"; steps++) {
    assert.ok(steps < 30);
    const options = legalActions(game);
    const action =
      options.find((a) => a.type === "choose") ??
      options.find((a) => a.type === "resource") ??
      options.find((a) => a.type === "stop") ??
      options[0];
    const after = advance(game, action);
    const pendingConfirmation = completedDiceReview(save, game, after, action);
    save = {
      ...append(save, action),
      ...(pendingConfirmation ? { pendingConfirmation } : {}),
    };
    game = after;
  }
  assert.equal(game.round, original.game.round + 1);
  assert.deepEqual(save.pendingConfirmation, {
    start,
    end: save.actions.length,
    kind: "round",
  });
  const confirmed = confirmDiceReview(save);
  assert.deepEqual(replay(confirmed), game);
  const restored = undoDiceReview(parseSave(JSON.stringify(save)));
  assert.deepEqual(restored, original.save);
  assert.deepEqual(replay(restored), original.game);
  assert.equal(currentRoundStart(confirmed, game), null);
  assert.throws(
    () =>
      parseSave(
        JSON.stringify({
          ...save,
          pendingConfirmation: { ...save.pendingConfirmation, kind: undefined },
        }),
      ),
    /行动确认/,
  );
});

test("a round with no garden choices still receives a reversible completion boundary", () => {
  const { game, save } = roundFixture();
  // A legal next action may normalize all the way into the new round.
  const withoutGardens = structuredClone(game);
  withoutGardens.players.forEach((p) => (p.gardeners = []));
  const after = advance(withoutGardens, { type: "next" });
  assert.equal(after.phase, "turn");
  assert.deepEqual(
    completedDiceReview(save, withoutGardens, after, { type: "next" }),
    { start: save.actions.length, end: save.actions.length + 1, kind: "round" },
  );
});

test("quick seal exchanges can be undone repeatedly before placing a die, including after reload", () => {
  let { game, save } = fixture();
  const original = { game, save };
  const snapshots = [original];
  for (let i = 0; i < 2; i++) {
    const action: Action = { type: "trade", resource: "coin" };
    assert.ok(
      legalActions(game).some(
        (a) => JSON.stringify(a) === JSON.stringify(action),
      ),
    );
    save = append(trackOperation(save, game, action), action);
    game = advance(game, action);
    snapshots.push({ game, save });
  }
  assert.equal(save.undoStart, original.save.actions.length);
  save = parseSave(JSON.stringify(save));
  const once = undoOperation(save, false);
  assert.deepEqual(replay(once), snapshots[1].game);
  assert.equal(once.undoStart, original.save.actions.length);
  const twice = undoOperation(once, false);
  assert.deepEqual(twice, original.save);
  assert.deepEqual(replay(twice), original.game);
  assert.deepEqual(undoOperation(save), original.save);
});

test("confirmation locks exchanges and the die chain together; full undo restores the state before all exchanges", () => {
  let { game, save } = fixture();
  const original = { game, save };
  const perform = (action: Action) => {
    const operation = trackOperation(save, game, action);
    const next = advance(game, action);
    const pendingConfirmation = completedDiceReview(
      operation,
      game,
      next,
      action,
    );
    save = {
      ...append(operation, action),
      ...(pendingConfirmation ? { pendingConfirmation } : {}),
    };
    game = next;
  };
  perform({ type: "trade", resource: "coin" });
  perform({ type: "trade", resource: "coin" });
  perform({ type: "place", color: "coral", side: "right", space: "well" });
  while (game.phase === "resolve") perform({ type: "choose", index: 0 });
  assert.equal(save.pendingConfirmation?.start, original.save.actions.length);
  assert.equal(save.actions[save.pendingConfirmation!.start].type, "trade");
  const loaded = parseSave(JSON.stringify(save));
  assert.deepEqual(replay(undoOperation(loaded)), original.game);
  assert.deepEqual(undoDiceReview(loaded), original.save);
  const step = undoOperation(loaded, false);
  assert.equal(step.pendingConfirmation, undefined);
  assert.equal(
    replay(parseSave(JSON.stringify(step))).actor,
    original.game.actor,
  );
  const confirmed = confirmDiceReview(loaded);
  assert.equal(confirmed.undoStart, undefined);
  assert.deepEqual(undoOperation(confirmed), confirmed);
  assert.deepEqual(replay(confirmed), game);
  for (const undoStart of [-1, 0, save.actions.length])
    assert.throws(
      () => parseSave(JSON.stringify({ ...save, undoStart })),
      /行动撤回/,
    );
});
