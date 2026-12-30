import type { Action, Game, Save } from "./types.ts";
import { isGardenSettlement, replay } from "./storage.ts";
import { printedPayment } from "./tabletop.ts";
import { formatAction } from "./action-labels.ts";
import { describe } from "./data.ts";

const counters = ["food", "iron", "pearl", "coin", "seal", "point", "influence"] as const;

// Read the exact confirmation range, including any trades before placement.
// Use native state differences, so capped rewards show only what was received.
export function confirmationRows(save: Save, advance: (game: Game, action: Action) => Game) {
  const range = save.pendingConfirmation;
  if (!range) return [];
  let game = replay(save, range.start);
  const rows = [];
  for (const action of save.actions.slice(range.start, range.end)) {
    const before = game;
    game = advance(before, action);
    const actor = before.actor;
    const player = before.players[actor];
    const task = before.pending[0];
    const changes = counters.flatMap(resource => {
      const amount = game.players[actor][resource] - player[resource];
      return amount ? [{ resource, amount }] : [];
    });
    const { label } = formatAction(before, action);
    let title = label;
    switch (action.type) {
      case "place":
        title = (action.side === "left" ? "左端 " : "右端 ") + label;
        break;
      case "trade": title = "印章兑换"; break;
      case "next": title = "轮末庭园结算"; break;
      case "garden": title = "派园丁到" + before.gardens[action.index].name; break;
      case "warrior": title = "派武士到" + label; break;
      case "gate": title = "派家臣到城门"; break;
      case "resource": title = "自选资源"; break;
      case "pay":
        if (task?.kind === "pay") title = describe(task.effect) + "费用";
        if (task?.kind === "influence") title = "影响力前进";
        break;
      case "choose":
        if (!changes.length) title = "";
        else title = (task?.kind === "group" || task?.kind === "choice")
          ? task.label?.split(" · ")[0] ?? "领取奖励" : "领取奖励";
        break;
      case "castle": title = before.rooms[action.room].name + "牌面行动"; break;
      case "favor": title = "大名恩惠"; break;
    }
    const owner = range.kind === "round" && action.type !== "next" ? player.name : "";
    if (title) rows.push({ title, changes, owner });
    for (const event of game.log.slice(before.log.length)) {
      if (event === player.name + "点亮灯笼" || event.startsWith(player.name + "取得"))
        rows.push({ title: event.slice(player.name.length), changes: [], owner });
    }
  }
  return rows;
}

// The UI's confirmation boundary includes quick exchanges before a die is placed.
export function trackOperation(save: Save, game: Game, action: Action, automatic = false): Save {
  if (save.undoStart !== undefined || !game.players[game.actor].human || action.type === "next")
    return save;
  // Each player resolves their own gardens. Only a manual choice opens an
  // undo window, so it never crosses into the opponent's part of the round.
  if (isGardenSettlement(game))
    return automatic ? save : { ...save, undoStart: save.actions.length };
  const start = game.phase === "turn" && (action.type === "trade" || action.type === "place")
    ? save.actions.length
    : currentDiceStart(save, game);
  return start === null ? save : { ...save, undoStart: start };
}

export function undoOperation(
  save: Save,
  whole = true,
  automatic?: (game: Game) => Action | null,
): Save {
  const start = save.undoStart ?? save.pendingConfirmation?.start;
  if (start === undefined) return save;
  let end = whole ? start : Math.max(start, save.actions.length - 1);
  // Back up to a real decision, otherwise the UI immediately repeats the step.
  while (automatic && end > start) {
    const state = replay(save, end);
    if (!state.players[state.actor].human ||
        JSON.stringify(automatic(state)) !== JSON.stringify(save.actions[end])) break;
    end--;
  }
  // Selecting a printed paid action and paying it are one UI operation.
  if (!whole && end > start && save.actions[end].type === "pay") {
    const selection = save.actions[end - 1];
    if (selection.type === "choose" || selection.type === "castle") {
      const before = replay(save, end - 1);
      if (before.players[before.actor].human && printedPayment(before, selection))
        end--;
    }
  }
  // A picker submission is stored as individual C++ actions for replay.
  // Match their countdown, including a final stop when storage filled up.
  if (
    !whole &&
    end > start &&
    ["resource", "stop"].includes(save.actions[end].type)
  ) {
    let task = replay(save, end).pending[0];
    while (
      end > start &&
      task?.kind === "resource" &&
      save.actions[end - 1].type === "resource"
    ) {
      const previous = replay(save, end - 1).pending[0];
      if (previous?.kind !== "resource" || previous.n !== task.n + 1) break;
      task = previous;
      end--;
    }
  }
  const restored = {
    ...confirmDiceReview(save),
    actions: save.actions.slice(0, end),
  };
  return end > start ? { ...restored, undoStart: start } : restored;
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
  if (!before.players[before.actor].human || before.phase === "draft" || action.type === "next")
    return undefined;
  if (isGardenSettlement(before)) {
    if (save.undoStart === undefined ||
        (after.round === before.round && after.actor === before.actor))
      return undefined;
    return { start: save.undoStart, end: save.actions.length + 1, kind: "round" as const };
  }
  if (before.turn === after.turn) return undefined;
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
