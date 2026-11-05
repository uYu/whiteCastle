import assert from "node:assert/strict";

// Experimental cores expose a real-clock action budget. Cached continuations
// keep using the same remaining allowance inside the C++ search.
export function withSearchBudgetControl(source) {
  function replace(before, after) {
    assert.equal(source.split(before).length, 2, "Unexpected search-budget source anchor");
    source = source.replace(before, after);
  }
  replace("Action search(const State &s, int difficulty, int &nodes) {", `
static int configuredActionBudgetMs = 0;
extern "C" int set_search_budget_ms(int milliseconds) {
  if (milliseconds != 0 && (milliseconds < 100 || milliseconds > 10000)) return -1;
  if (configuredActionBudgetMs != milliseconds) cached = CachedPlan{};
  configuredActionBudgetMs = milliseconds;
  return 0;
}
Action search(const State &s, int difficulty, int &nodes) {`);
  replace("  const double totalBudget = difficulty == 2 ? 8000 : 5000;", `
  const double defaultBudget = difficulty == 2 ? 8000 : 5000;
  const double totalBudget = configuredActionBudgetMs ? configuredActionBudgetMs : defaultBudget;
  const double reserveScale = totalBudget / defaultBudget;`);
  replace("allowance - 600", "allowance - 600 * reserveScale");
  replace("std::min(100.0, allowance * .1)", "std::min(100.0 * reserveScale, allowance * .1)");
  return source;
}

export function withSearchBudgetExport(flags) {
  return flags.map(flag => {
    const prefix = "-sEXPORTED_FUNCTIONS=";
    if (!flag.startsWith(prefix)) return flag;
    const names = JSON.parse(flag.slice(prefix.length));
    if (!names.includes("_set_search_budget_ms")) names.push("_set_search_budget_ms");
    return prefix + JSON.stringify(names);
  });
}
