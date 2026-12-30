import type { Config, Game } from "./types.ts";

export const SEARCH_ENGINES = {
  baseline: {
    name: "默认搜索",
    note: "默认搜索会比较完整行动链，模拟多种牌序和骰子。",
  },
  hybrid: {
    name: "混合搜索 2.0",
    note: "推演双方应对，在结果可以确定时穷举求解。",
  },
  hybrid21: {
    name: "混合搜索 2.1",
    note: "分层比较首动作与连锁选择，逐步扩展对手的应手。",
  },
  hybrid22: {
    name: "混合搜索 2.2",
    note: "用模型安排搜索顺序，在残局中枚举可能翻出的房间牌。",
  },
} as const;
export type SearchEngine = keyof typeof SEARCH_ENGINES;

const speed10 = {
  name: "提速版 · 10 秒",
  note: "联动选牌与起始奖励共用 5 秒。每次落骰及连锁选择共用 10 秒。",
};

function usesSpeed10(config: Config) {
  return (
    config.difficulty === "hard" &&
    (config.aiEngine ?? "baseline") === "baseline"
  );
}

export function engineOptions(difficulty: Config["difficulty"]) {
  return difficulty === "hard"
    ? { ...SEARCH_ENGINES, baseline: speed10 }
    : SEARCH_ENGINES;
}

export function engineInfo(config: Config) {
  const id = config.aiEngine ?? "baseline";
  if (usesSpeed10(config)) return speed10;
  const engine = SEARCH_ENGINES[id];
  const name =
    config.difficulty === "easy" || id === "baseline" ? "" : engine.name;
  const note =
    engine.note +
    `每次落骰及连锁选择共用 ${config.difficulty === "hard" ? 8 : 5} 秒。`;
  return { name, note };
}

function isOpening(game: Game) {
  return game.phase === "draft" ||
    (game.phase === "resolve" && game.round === 1 && game.turn === 0 &&
      Object.keys(game.occupied).length === 0);
}

// Display only. The worker controls the actual search deadline.
export function thinkingBudget(game: Game) {
  const opening = isOpening(game);
  const { difficulty, seed } = game.config;
  const key = [seed, game.round, game.turn, game.actor, opening].join("/");
  const totalMs = difficulty === "easy" ? 0
    : usesSpeed10(game.config) ? (opening ? 5000 : 10000)
    : difficulty === "hard" ? 8000 : 5000;
  return { key, totalMs };
}

export function searchRequest(game: Game) {
  const { difficulty, aiEngine } = game.config;
  const engine = difficulty === "easy" ? "baseline" : (aiEngine ?? "baseline");
  if (!usesSpeed10(game.config)) {
    return { engine, game };
  }
  // Match the frozen pair's search widths. Only the search input changes,
  // never the saved difficulty or the state used by the referee.
  return {
    engine: isOpening(game) ? ("speed10Draft" as const) : ("speed10" as const),
    game: {
      ...game,
      config: { ...game.config, difficulty: "normal" as const },
    },
  };
}
