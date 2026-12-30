import type { Action, Game, Save } from "./types.ts";
import { newGame } from "./engine.ts";
type Advance = (state: Game, action: Action) => Game;
let storageAdvance: Advance | undefined;
export function setStorageEngine(engine: Advance) {
  storageAdvance = engine;
}
export const SAVE_KEY = "white-castle-save-v1";
export const RULES_VERSION = 2;
export const LEGACY_SAVE_MESSAGE =
  "此存档使用旧版起始卡规则，无法按修正后的规则继续。原存档已保留，可导出备份后重新开局。";
export function replay(save: Save, limit = save.actions.length): Game {
  if (save.rulesVersion !== RULES_VERSION) throw Error(LEGACY_SAVE_MESSAGE);
  if (!storageAdvance) throw Error("请先初始化 C++ 游戏核心");
  let state = newGame(save.config);
  for (const action of save.actions.slice(0, limit))
    state = storageAdvance(state, action);
  return state;
}
export function isGardenSettlement(game: Game) {
  return game.phase === "resolve" && game.turn === 6;
}
export function parseSave(raw: string): Save {
  if (raw.length > 5_000_000) throw Error("存档文件过大");
  const v = JSON.parse(raw);
  if (
    v?.version !== 1 ||
    !v.config ||
    !Array.isArray(v.actions) ||
    v.actions.length > 10000
  )
    throw Error("不是有效的姬路城存档");
  const pending = v.pendingConfirmation;
  if (
    pending !== undefined &&
    (!Number.isInteger(pending?.start) ||
      !Number.isInteger(pending?.end) ||
      pending.start < 0 ||
      pending.start >= v.actions.length ||
      pending.end !== v.actions.length ||
      (pending.kind !== undefined && pending.kind !== "round") ||
      (pending.kind !== "round" && !["place", "trade"].includes(v.actions[pending.start]?.type)))
  )
    throw Error("行动确认记录无效");
  const state = replay(v);
  if (v.undoStart !== undefined) {
    if (
      !Number.isInteger(v.undoStart) ||
      v.undoStart < 0 ||
      v.undoStart >= v.actions.length
    )
      throw Error("行动撤回记录无效");
    const before = replay(v, v.undoStart);
    const first = v.actions[v.undoStart];
    const validStart =
      first.type === "next"
        ? before.phase === "round"
        : before.players[before.actor].human &&
          (isGardenSettlement(before) ||
            (before.phase === "turn" && ["trade", "place"].includes(first.type)));
    const validEnd = pending
      ? pending.start === v.undoStart
      : before.round === state.round &&
        before.turn === state.turn &&
        (first.type === "next"
          ? state.phase === "resolve"
          : before.actor === state.actor && (!isGardenSettlement(before) || isGardenSettlement(state)));
    if (!validStart || !validEnd) throw Error("行动撤回范围无效");
  }
  if (pending) {
    const before = replay(v, pending.start);
    const last = replay(v, v.actions.length - 1);
    const diceActions = v.actions.slice(pending.start) as Action[];
    const placeIndex = diceActions.findIndex(
      (action) => action.type === "place",
    );
    const advancedRound =
      state.phase === "turn" &&
      state.round === before.round + 1 &&
      state.turn === 0 &&
      last.round === before.round;
    const oldRound = before.phase === "round" && diceActions[0].type === "next";
    const validRound =
      (oldRound
        ? advancedRound
        : isGardenSettlement(before) && before.players[before.actor].human &&
          before.actor === last.actor && last.round === before.round &&
          (advancedRound || (isGardenSettlement(state) && state.round === before.round &&
            state.actor !== before.actor))) &&
      !v.actions
        .slice(pending.start + 1)
        .some(
          (action: Action) => action.type === "place" || action.type === "next",
        );
    if (
      pending.kind === "round"
        ? !validRound
        : !before.players[before.actor].human ||
          before.phase !== "turn" ||
          before.actor !== last.actor ||
          state.round !== before.round ||
          state.turn !== before.turn + 1 ||
          placeIndex < 0 ||
          diceActions.filter((action) => action.type === "place").length !==
            1 ||
          diceActions
            .slice(0, placeIndex)
            .some((action) => action.type !== "trade")
    )
      throw Error("行动确认范围无效");
  }
  // Older saves tracked both players from "next". Keep all settled actions
  // but retire that shared confirmation and undo window on reload.
  const start = pending?.start ?? v.undoStart;
  if (v.actions[start]?.type === "next") {
    delete v.pendingConfirmation;
    delete v.undoStart;
  }
  return v as Save;
}
export function append(save: Save, action: Action): Save {
  return { ...save, actions: [...save.actions, action] };
}
export function downloadSave(save: Save) {
  const blob = new Blob([JSON.stringify(save, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `姬路城-${save.config.seed}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
