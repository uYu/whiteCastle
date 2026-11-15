import type { Action, Game, Save } from "./types.ts";
import { replay } from "./storage.ts";

// The UI's confirmation boundary includes quick exchanges before a die is placed.
export function trackOperation(save: Save, game: Game, action: Action): Save {
  if (save.undoStart !== undefined) return save;
  const start =
    action.type === "next" ||
    (game.phase === "turn" &&
      game.players[game.actor].human &&
      (action.type === "trade" || action.type === "place"))
      ? save.actions.length
      : (currentRoundStart(save, game) ?? currentDiceStart(save, game));
  return start === null ? save : { ...save, undoStart: start };
}

export function undoOperation(save: Save, whole = true): Save {
  const start = save.undoStart ?? save.pendingConfirmation?.start;
  if (start === undefined) return save;
  const end = whole ? start : Math.max(start, save.actions.length - 1);
  const restored = {
    ...confirmDiceReview(save),
    actions: save.actions.slice(0, end),
  };
  return end > start ? { ...restored, undoStart: start } : restored;
}

export function currentRoundStart(save: Save, game: Game): number | null {
  for (let i = save.actions.length - 1; i >= 0; i--) {
    if (save.actions[i].type === "place") return null;
    if (save.actions[i].type !== "next") continue;
    const before = replay(save, i);
    return before.phase === "round" &&
      before.round === game.round &&
      game.phase === "resolve"
      ? i
      : null;
  }
  return null;
}

export function currentDiceStart(save: Save, game: Game): number | null {
  for (let i = save.actions.length - 1; i >= 0; i--) {
    if (save.actions[i].type !== "place") continue;
    const before = replay(save, i);
    return before.players[before.actor].human &&
      before.actor === game.actor &&
      before.round === game.round &&
      before.turn === game.turn
      ? i
      : null;
  }
  return null;
}

export function completedDiceReview(
  save: Save,
  before: Game,
  after: Game,
  action: Action,
) {
  const roundStart =
    action.type === "next"
      ? save.actions.length
      : currentRoundStart(save, before);
  if (roundStart !== null) {
    return after.round !== before.round
      ? {
          start: roundStart,
          end: save.actions.length + 1,
          kind: "round" as const,
        }
      : undefined;
  }
  if (
    !before.players[before.actor].human ||
    before.phase === "draft" ||
    before.turn === after.turn
  )
    return undefined;
  const start =
    save.undoStart ??
    (action.type === "place"
      ? save.actions.length
      : currentDiceStart(save, before));
  return start === null ? undefined : { start, end: save.actions.length + 1 };
}

export function confirmDiceReview(save: Save): Save {
  const { pendingConfirmation: _, undoStart: _start, ...confirmed } = save;
  return confirmed;
}

export function undoDiceReview(save: Save): Save {
  const start = save.pendingConfirmation?.start;
  if (start === undefined) return save;
  return { ...confirmDiceReview(save), actions: save.actions.slice(0, start) };
}
