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
