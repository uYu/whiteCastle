import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withDraft } from "./compose-opening-pick.mjs";

// Pin both stages of the 2026-12-30 adaptive-speed 10s match. The evaluation
// baseline itself stays frozen at 5s. No files from outputs/ are needed.
const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(join(root, file), "utf8");
const sha = (data) => createHash("sha256").update(data).digest("hex");
const base = "native/baselines/opening-pick-adaptive-v1/";
const flags = JSON.parse(read(base + "compile.json"));
const frozen = read(base + "die.cpp");
const current = read("native/white_castle.cpp");
function beam(source) {
  const start = source.indexOf(
    "  vector<Node> beam, finished;",
    source.indexOf("vector<Node> planTurn("),
  );
  const end = source.indexOf("  rankNodes(finished);", start);
  assert(start >= 0 && end > start);
  return source.slice(start, end);
}
// Use the fast single-plan implementation with the adaptive engine's root
// identity and contrast candidates preserved.
const fastBeam = beam(current)
  .replace(
    "seen.insert(positionHash(next))",
    "seen.insert(chainKey(next, node.root))",
  )
  .replace(
    "count == 1 && !scoring && !finished.empty()",
    "count == 1 && !scoring && !contrast && !finished.empty()",
  );
const fast = frozen.replace(beam(frozen), () => fastBeam);
const stages = [
  {
    name: "speed10",
    flags: flags.die,
    code: fast.replace(
      "const double totalBudget = difficulty == 2 ? 8000 : 5000;",
      "const double totalBudget = cached.diceStarted ? 10000 : (difficulty == 2 ? 8000 : 5000);",
    ),
    source: "25cb0037ad1baa207ab43fea90c50048bec8fa885f18e55764f93c753a8c118d",
    wasm: "e200925b97681e40e35c69d34d24009cf0148758cc97d4049b6cdfba4e07c3c8",
  },
  {
    name: "speed10-draft",
    flags: flags.draft,
    code: withDraft(fast, read("scripts/linked-opening-pick.hpp")),
    source: "4ee076f681772d157d1350dc124c8fc35c1c3c6bebea7bf1ee83ebc3a3f637b8",
    wasm: "b471246ccb30bc375069de1192b5187595bb1fa4c78e8017e5a0e8f7ed2dc910",
  },
];
const build = process.argv.includes("--build")
  ? mkdtempSync(join(tmpdir(), "castle-speed10-"))
  : null;
for (const stage of stages) {
  assert.equal(
    sha(stage.code),
    stage.source,
    stage.name + " C++ source mismatch",
  );
  const target = join(root, "src/game/wasm", stage.name + ".wasm");
  if (build) {
    const unit = join(build, stage.name + ".cpp");
    const output = join(build, stage.name + ".wasm");
    writeFileSync(unit, stage.code);
    execFileSync(
      process.env.EMXX || "em++",
      [unit, ...stage.flags, "-o", output],
      { stdio: "inherit" },
    );
    const bytes = readFileSync(output);
    assert.equal(
      sha(bytes),
      stage.wasm,
      "Use the match compiler, Emscripten 6.0.12",
    );
    writeFileSync(target, bytes);
  }
  assert.equal(
    sha(readFileSync(target)),
    stage.wasm,
    "Run node scripts/speed10.mjs --build",
  );
}
