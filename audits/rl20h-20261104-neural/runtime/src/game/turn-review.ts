import type { Action, Game, Save } from "./types.ts";
import { replay } from "./storage.ts";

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
  if (
    !before.players[before.actor].human ||
    before.phase === "draft" ||
    before.turn === after.turn
  )
    return undefined;
  const start =
    action.type === "place"
      ? save.actions.length
      : currentDiceStart(save, before);
  return start === null ? undefined : { start, end: save.actions.length + 1 };
}

export function confirmDiceReview(save: Save): Save {
  const { pendingConfirmation: _, ...confirmed } = save;
  return confirmed;
}

export function undoDiceReview(save: Save): Save {
  const start = save.pendingConfirmation?.start;
  if (start === undefined) return save;
  return { ...confirmDiceReview(save), actions: save.actions.slice(0, start) };
}
