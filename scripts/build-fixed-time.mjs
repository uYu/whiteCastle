// Isolated experiment: identical time controls applied to the initial and
// optimized sources. Never overwrite the production C++ source or Wasm.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const target = resolve(process.argv[2] ?? "audits/fixed-time-builds");
assert.ok(
  !existsSync(resolve(target, "manifest.json")),
  "Choose a fresh build directory to preserve the experiment",
);
mkdirSync(target, { recursive: true });
const commit = execFileSync("git", ["rev-list", "--max-parents=0", "HEAD"], {
  encoding: "utf8",
}).trim();
const before = execFileSync(
  "git",
  ["show", `${commit}:native/white_castle.cpp`],
  { encoding: "utf8" },
);
const after = readFileSync("native/white_castle.cpp", "utf8");
const compiler = process.env.EMXX ?? "em++";
const manifest = JSON.parse(readFileSync("native/wasm-build.json", "utf8"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const builds = [];
for (const [name, original] of [
  ["before", before],
  ["after", after],
]) {
  let source = original;
  const replace = (needle, replacement) => {
    assert.ok(source.includes(needle), `Missing patch anchor: ${needle}`);
    source = source.replace(needle, replacement);
  };
  replace(
    "  double spent = 0;",
    "  double spent = 0;\n  bool fixedDice = false;",
  );
  replace(
    "static CachedPlan cached;",
    "static CachedPlan cached;\nstatic int completedWorlds = 0;",
  );
  replace(
    "Action search(const State &s, int difficulty, int &nodes) {",
    "Action search(const State &s, int difficulty, int &nodes) {\n  completedWorlds = 0;",
  );
  replace(
    "  if (!sameMacro) {",
    "  if (s.phase == Turn && !cached.fixedDice) sameMacro = false;\n  if (!sameMacro) {",
  );
  replace(
    "  if (sameMacro && key == cached.lastKey",
    "  if (s.phase == Turn) cached.fixedDice = true;\n  if (sameMacro && key == cached.lastKey",
  );
  const allowanceStart = source.indexOf(
    "  double allowance = std::max(",
  );
  const allowanceEnd = source.indexOf(
    "  SearchBudget budget{nodes, limit, begin + allowance};",
    allowanceStart,
  );
  assert.ok(allowanceStart > 0 && allowanceEnd > allowanceStart);
  source =
    source.slice(0, allowanceStart) +
    `  // FIXED-TIME EXPERIMENT ONLY: dice actions get five seconds in total.
  // Setup and round-end choices retain their original stopping conditions.
${original.includes("  const bool diceSearch =") ? "  const bool diceSearch = cached.fixedDice && (primary || replanning);\n" : ""}  double allowance = cached.fixedDice
      ? std::max(0.0, 5000.0 - cached.spent)
      : std::max(5.0, totalBudget - cached.spent);
  if (!cached.fixedDice)
    allowance = primary ? std::max(5.0, allowance - 600) : std::min(allowance, 700.0);
  else if (!primary)
    allowance = std::min(allowance, 700.0);
  if (cached.fixedDice && allowance <= 0) {
    // No new search allowance for a revealed card or a small continuation.
    // Cached plans have already returned above; finish an unexpected branch
    // with the same bounded one-step fallback in both versions.
    auto sample = sampleHidden(s, 0);
    Action bestAction = actions[0]; double bestValue = -1e99;
    for (const auto &a : actions) {
      auto next = advance(sample, a); nodes++;
      double v = value(next, index);
      if (v > bestValue) { bestValue = v; bestAction = a; }
    }
    cached.spent += wc_now() - begin;
    return deliver(bestAction);
  }
  int limit = cached.fixedDice && primary ? 1000000000
      : primary ? (difficulty == 2 ? 12000000 : 8000000) : 160000;
` +
    source.slice(allowanceEnd);
  const trialCondition = source.includes("  if ((primary || replanning) && trials.size() > 1) {")
    ? "(primary || replanning)" : "primary";
  replace(
    `  if (${trialCondition} && trials.size() > 1) {`,
    `  if (${trialCondition} && (trials.size() > 1 || cached.fixedDice)) {`,
  );
  replace(
    source.includes("    int worlds = difficulty == 2 ? 64 : 48;")
      ? "    int worlds = difficulty == 2 ? 64 : 48;"
      : "    int worlds = difficulty == 2 ? 48 : 32;",
    `    int worlds = cached.fixedDice ? 1000000000 : (difficulty == 2 ? ${source.includes("    int worlds = difficulty == 2 ? 64 : 48;") ? "64 : 48" : "48 : 32"});`,
  );
  if (source.includes("      if (exactBatch) {"))
    replace("      if (exactBatch) {", "      if (exactBatch && !cached.fixedDice) {");
  replace(
    "      if (!complete)\n        break;",
    "      if (!complete)\n        break;\n      completedWorlds++;",
  );
  replace(
    "    put(wc_now() - start);",
    "    put(wc_now() - start);\n    put(completedWorlds);",
  );
  const sourcePath = resolve(target, `${name}.cpp`),
    wasmPath = resolve(target, `${name}.wasm`);
  writeFileSync(sourcePath, source);
  const result = spawnSync(
    compiler,
    [sourcePath, ...manifest.flags, "-o", wasmPath],
    {
      env: {
        ...process.env,
        EM_CACHE:
          process.env.EM_CACHE ??
          join(realpathSync(tmpdir()), "whitecastle-emscripten-cache"),
      },
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
  builds.push({
    name,
    sourceSha256: hash(original),
    experimentalSourceSha256: hash(source),
    wasmSha256: hash(readFileSync(wasmPath)),
  });
}
writeFileSync(
  resolve(target, "manifest.json"),
  JSON.stringify(
    {
      initialCommit: commit,
      productionWasmSha256: manifest.wasmSha256,
      diceBudgetMs: 5000,
      builds,
      changesAppliedEqually: [
        "Dice macro gets a fresh five seconds, excluding preceding draft",
        "No top-level scenario or node early cap on dice searches",
        "No 600ms reserve deducted from the primary search",
        "Continuations reuse the remaining macro budget, with no renewed time grant",
        "Unexpected continuation after expiry uses bounded one-step fallback",
        "Forced sole-legal actions return immediately",
        "Setup, round-end choices, rollout policy, candidate widths and local planning limits retained",
        "Append completed scenario-batch count to diagnostics",
      ],
    },
    null,
    2,
  ) + "\n",
);
console.log(target);
