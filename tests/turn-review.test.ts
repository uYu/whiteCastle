import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONFIG,
  core,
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
  confirmationRows,
  trackOperation,
  undoOperation,
} from "../src/game/turn-review.ts";
import type { Action, Save } from "../src/game/types.ts";
import { displayedProgress, roundLabel } from "../src/game/action-labels.ts";

test("review and garden rewards keep the finished turn's number", () => {
  const review = { start: 0, end: 1 };
  assert.deepEqual(displayedProgress({ round: 1, turn: 2, phase: "turn" }, review),
    { heading: "第一大轮 · 第一小轮", counter: "01" });
  const garden = { heading: "第一大轮 · 轮末结算", counter: "03" };
  assert.deepEqual(displayedProgress({ round: 1, turn: 6, phase: "resolve" }), garden);
  assert.deepEqual(displayedProgress({ round: 2, turn: 0, phase: "turn" },
    { ...review, kind: "round" }), garden);
  assert.equal(displayedProgress({ round: 2, turn: 0, phase: "turn" }).counter, "04");
});

test("header groups each pair of completed dice actions into one small round", () => {
  assert.equal(roundLabel(newGame(DEFAULT_CONFIG)), "开局选牌");
  for (const phase of ["turn", "resolve"] as const) {
    const labels = Array.from({ length: 6 }, (_, turn) =>
      roundLabel({ round: 3, turn, phase }),
    );
    assert.deepEqual(labels, [
      "第三大轮 · 第一小轮", "第三大轮 · 第一小轮",
      "第三大轮 · 第二小轮", "第三大轮 · 第二小轮",
      "第三大轮 · 第三小轮", "第三大轮 · 第三小轮",
    ]);
  }
  for (const phase of ["round", "resolve"] as const) {
    assert.equal(roundLabel({ round: 2, turn: 6, phase }), "第二大轮 · 轮末结算");
  }
  assert.equal(roundLabel({ round: 3, turn: 6, phase: "over" }), "第三大轮 · 终局");
});

function fixture(seed = 1761, humanFirst = true) {
  const config = {
    ...DEFAULT_CONFIG,
    seed, humanFirst,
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

function roundFixture(seed: number, humanFirst = true) {
  let { game, save } = fixture(seed, humanFirst);
  for (let step = 0; game.phase !== "round"; step++) {
    assert.ok(step < 150);
    const options = legalActions(game);
    const action =
      options.find((a) => a.type === "place" && a.space === "outside0") ??
      options.find((a) => a.type === "place" && a.space.startsWith("domain")) ??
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

function settleGardens(seed: number, humanFirst = true) {
  let { game, save } = roundFixture(seed, humanFirst);
  const start = save.actions.length;
  const reviews: Save[] = [];
  for (let step = 0; game.round === 1; step++) {
    assert.ok(step < 30);
    const automatic = core.rewardInteraction(game).automatic;
    const action = automatic ?? legalActions(game).find(a => a.type === "resource") ?? legalActions(game)[0];
    const operation = trackOperation(save, game, action, !!automatic);
    const after = advance(game, action);
    const review = completedDiceReview(operation, game, after, action);
    save = append(operation, action);
    if (review) {
      assert.ok(game.players[game.actor].human);
      const loaded = parseSave(JSON.stringify({ ...save, pendingConfirmation: review }));
      reviews.push(loaded);
      save = confirmDiceReview(loaded);
    }
    save = parseSave(JSON.stringify(save));
    game = after;
  }
  assert.equal(save.undoStart, undefined);
  assert.deepEqual(replay(save), game);
  return { reviews, start, save };
}

for (const humanFirst of [true, false]) {
  test(`garden review ends with the human's choices, human first = ${humanFirst}`, () => {
    const { reviews, save } = settleGardens(17, humanFirst);
    assert.equal(reviews.length, 1);
    const review = reviews[0];
    const end = replay(review);
    assert.equal(end.phase, humanFirst ? "resolve" : "turn");
    assert.equal(displayedProgress(end, review.pendingConfirmation).heading, "第一大轮 · 轮末结算");
    assert.equal(review.pendingConfirmation?.kind, "round");
    const rows = confirmationRows(review, advance);
    assert.deepEqual(rows.map(row => row.owner), ["青岚家", "青岚家"]);
    const restored = undoDiceReview(review);
    const before = replay(restored);
    assert.equal(before.actor, 0);
    assert.equal(before.pending[0].kind, "resource");
    assert.equal(restored.actions.filter(a => a.type === "resource").length,
      save.actions.filter(a => a.type === "resource").length - (humanFirst ? 4 : 2));
    assert.throws(() => parseSave(JSON.stringify({
      ...review, pendingConfirmation: { ...review.pendingConfirmation, kind: undefined },
    })), /行动确认/);
  });
}

test("no garden, automatic rewards and AI-only choices need no review", () => {
  for (const seed of [1, 10, 8]) assert.deepEqual(settleGardens(seed).reviews, []);
});

test("reloading an old shared garden review keeps rewards without asking to approve the AI", () => {
  const { save, start } = settleGardens(17);
  const legacy = { ...save, undoStart: start,
    pendingConfirmation: { start, end: save.actions.length, kind: "round" } };
  assert.deepEqual(parseSave(JSON.stringify(legacy)), save);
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
