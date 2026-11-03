import type { Action, Game, Save } from "./types.ts";
import { advance, newGame } from "./engine.ts";
let storageAdvance = advance;
export function setStorageEngine(engine: typeof advance) {
  storageAdvance = engine;
}
export const SAVE_KEY = "white-castle-save-v1";
export const RULES_VERSION = 2;
export const LEGACY_SAVE_MESSAGE =
  "此存档使用旧版起始卡规则，无法按修正后的规则继续。原存档已保留，可导出备份后重新开局。";
export function replay(save: Save, limit = save.actions.length): Game {
  if (save.rulesVersion !== RULES_VERSION) throw Error(LEGACY_SAVE_MESSAGE);
  let state = newGame(save.config);
  for (const action of save.actions.slice(0, limit))
    state = storageAdvance(state, action);
  return state;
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
  replay(v);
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
