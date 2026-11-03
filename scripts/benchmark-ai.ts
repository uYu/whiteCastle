import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  newGame,
  DEFAULT_CONFIG,
  advance,
  ranking,
  score,
  total,
} from "../src/game/engine.ts";
import {
  Codec,
  Reader,
  decodeAction,
  instantiateCore,
} from "../src/game/wasm/bridge.ts";
import type { Action, Config } from "../src/game/types.ts";

const baselinePath = process.argv[2] ?? "/tmp/white-castle-ai-baseline.wasm";
const pairs = Number(process.argv[3] ?? "20");
const firstSeed = Number(process.argv[4] ?? "3300");
const difficulty = (process.argv[5] ?? "hard") as Config["difficulty"];
assert.ok(
  Number.isInteger(pairs) && pairs > 0,
  "pairs must be a positive integer",
);
assert.ok(Number.isSafeInteger(firstSeed), "firstSeed must be an integer");
assert.ok(
  ["easy", "normal", "hard"].includes(difficulty),
  "invalid difficulty",
);
const baselineBytes = readFileSync(baselinePath);
const currentBytes = readFileSync(
  new URL("../src/game/wasm/white-castle.wasm", import.meta.url),
);
const currentSha256 = createHash("sha256").update(currentBytes).digest("hex");
const replayDirectory = new URL(
  `../audits/replays/${currentSha256.slice(0, 12)}/`,
  import.meta.url,
);
mkdirSync(replayDirectory, { recursive: true });
const [baseline, current] = await Promise.all([
  instantiateCore(baselineBytes),
  instantiateCore(currentBytes),
]);
// Same C++ source, compiled natively, makes large score-floor suites faster.
// Browser timings must be measured without --native.
const native = process.argv.includes("--native")
  ? spawn(join(tmpdir(), "white-castle-native"), [], {
      stdio: ["pipe", "pipe", "inherit"],
    })
  : null;
const pending: Array<(line: string) => void> = [];
if (native)
  createInterface({ input: native.stdout }).on("line", (line) =>
    pending.shift()?.(line),
  );
async function chooseCurrent(s: Parameters<typeof current.choose>[0]) {
  if (!native) return current.choose(s);
  const values = new Codec(s).encode();
  const response = new Promise<string>((resolve) => pending.push(resolve));
  native.stdin.write(
    [
      3,
      values.length,
      ["easy", "normal", "hard"].indexOf(s.config.difficulty),
      ...values,
    ].join(" ") + "\n",
  );
  const [length, ...result] = (await response).split(" ").map(Number);
  assert.ok(length > 0, `native search failed: ${length}`);
  assert.equal(length, result.length);
  const reader = new Reader(new Float64Array(result));
  const action = decodeAction(reader),
    nodes = reader.n(),
    elapsedMs = reader.n();
  return { action, nodes, elapsedMs, backend: "C++ / native" };
}
const games = [];
const times: number[] = [];
const macroTimes: number[] = [];
let cachedDecisions = 0;
let nodes = 0;
for (let seed = firstSeed; seed < firstSeed + pairs; seed++) {
  // Identical setup, exchange player seats to counter draft and turn order bias.
  for (const seat of [0, 1]) {
    let s = newGame({ ...DEFAULT_CONFIG, seed, difficulty });
    let steps = 0;
    const actions: Action[] = [];
    const diceTimes = new Map<string, number>();
    while (s.phase !== "over") {
      assert.ok(steps++ < 1500, `stuck ${seed}/${seat}`);
      let action: Action;
      if (s.phase === "round") action = { type: "next" };
      else {
        const isCurrent = s.actor === seat;
        const decision = isCurrent
          ? await chooseCurrent(s)
          : baseline.choose(s);
        if (isCurrent) {
          times.push(decision.elapsedMs);
          nodes += decision.nodes;
          cachedDecisions += Number(decision.nodes === 0);
          if (s.phase !== "draft" && s.draftOrder.length === 0) {
            const key = `${s.round}/${s.turn}/${s.actor}`;
            diceTimes.set(key, (diceTimes.get(key) ?? 0) + decision.elapsedMs);
          }
        }
        action = decision.action;
      }
      // Play through the independent TS reference, so neither AI owns the referee.
      actions.push(action);
      s = advance(s, action);
    }
    const result = {
      seed,
      seat,
      score: total(s, seat),
      baselineScore: total(s, 1 - seat),
      won: ranking(s)[0] === seat,
      steps,
      breakdown: score(s, seat),
      baselineBreakdown: score(s, 1 - seat),
      replay: `audits/replays/${currentSha256.slice(0, 12)}/ai-${difficulty}-${seed}-${seat}.json`,
    };
    assert.equal(
      Object.values(result.breakdown).reduce((a, b) => a + b, 0),
      result.score,
    );
    writeFileSync(
      new URL(`ai-${difficulty}-${seed}-${seat}.json`, replayDirectory),
      JSON.stringify(
        { version: 1, rulesVersion: 2, config: s.config, actions },
        null,
        2,
      ) + "\n",
    );
    if (result.score < 40)
      writeFileSync(
        new URL(
          `../audits/ai-below40-${difficulty}-${seed}-${seat}.json`,
          import.meta.url,
        ),
        JSON.stringify(
          { version: 1, rulesVersion: 2, config: s.config, actions },
          null,
          2,
        ) + "\n",
      );
    games.push(result);
    macroTimes.push(...diceTimes.values());
    console.log(JSON.stringify(result));
  }
}
native?.stdin.end();
times.sort((a, b) => a - b);
const quantile = (q: number) =>
  Math.round(
    times[Math.min(times.length - 1, Math.floor(times.length * q))] * 10,
  ) / 10;
const wins = games.filter((g) => g.won).length;
const report = {
  backend: native ? "C++ / native" : "C++ / WebAssembly",
  difficulty,
  pairs,
  firstSeed,
  baselineSha256: createHash("sha256").update(baselineBytes).digest("hex"),
  currentSha256,
  games,
  wins,
  losses: games.length - wins,
  winRate: wins / games.length,
  meanScore: games.reduce((sum, g) => sum + g.score, 0) / games.length,
  meanBaselineScore:
    games.reduce((sum, g) => sum + g.baselineScore, 0) / games.length,
  scoreFloor: 40,
  minScore: Math.min(...games.map((g) => g.score)),
  belowFloor: games.filter((g) => g.score < 40),
  passRate: games.filter((g) => g.score >= 40).length / games.length,
  decisions: times.length,
  cachedDecisions,
  maxDiceActionMs: Math.round(Math.max(...macroTimes) * 10) / 10,
  nodes,
  latencyMs: { median: quantile(0.5), p95: quantile(0.95), max: quantile(1) },
};
writeFileSync(
  new URL(
    `../audits/ai-benchmark-${difficulty}-${firstSeed}.json`,
    import.meta.url,
  ),
  JSON.stringify(report, null, 2) + "\n",
);
console.log(JSON.stringify({ ...report, games: undefined }, null, 2));
if (process.argv.includes("--require40") && report.belowFloor.length)
  process.exitCode = 1;
