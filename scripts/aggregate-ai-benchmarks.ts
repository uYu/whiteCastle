import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

type GameResult = {
  seed: number;
  seat: number;
  score: number;
  baselineScore: number;
  won: boolean;
  steps: number;
  breakdown?: Record<string, number>;
  baselineBreakdown?: Record<string, number>;
  replay?: string;
};
type Benchmark = {
  backend: string;
  difficulty: string;
  currentSha256: string;
  baselineSha256: string;
  games: GameResult[];
  nodes: number;
  decisions: number;
  cachedDecisions: number;
  maxDiceActionMs: number;
};

const paths = process.argv.slice(2);
assert.ok(paths.length > 0, "Supply the benchmark report paths to combine");
const reports = paths.map(
  (path) => JSON.parse(readFileSync(path, "utf8")) as Benchmark,
);
const currentSha256 = createHash("sha256")
  .update(
    readFileSync(
      new URL("../src/game/wasm/white-castle.wasm", import.meta.url),
    ),
  )
  .digest("hex");
const games: GameResult[] = [];
const seen = new Set<string>();
for (const report of reports) {
  assert.equal(
    report.currentSha256,
    currentSha256,
    "Report is for a different AI build",
  );
  assert.equal(report.baselineSha256, reports[0].baselineSha256);
  assert.equal(report.difficulty, reports[0].difficulty);
  assert.equal(report.backend, reports[0].backend);
  for (const game of report.games) {
    const key = `${game.seed}/${game.seat}`;
    assert.ok(!seen.has(key), `Repeated game ${key}`);
    seen.add(key);
    games.push(game);
  }
}
const belowFloor = games.filter((g) => g.score < 40);
const summary = {
  date: "2026-11-03",
  backend: reports[0].backend,
  difficulty: reports[0].difficulty,
  currentSha256,
  baselineSha256: reports[0].baselineSha256,
  sources: paths,
  games: games.length,
  target: 40,
  passed: belowFloor.length === 0,
  atLeast40: games.length - belowFloor.length,
  belowFloor,
  minimum: Math.min(...games.map((g) => g.score)),
  mean: games.reduce((sum, g) => sum + g.score, 0) / games.length,
  maximum: Math.max(...games.map((g) => g.score)),
  baselineMean:
    games.reduce((sum, g) => sum + g.baselineScore, 0) / games.length,
  wins: games.filter((g) => g.won).length,
  losses: games.filter((g) => !g.won).length,
  decisions: reports.reduce((sum, r) => sum + r.decisions, 0),
  cachedDecisions: reports.reduce((sum, r) => sum + r.cachedDecisions, 0),
  cachedDecisionsDefinition:
    "Requests with zero expanded nodes: cached plans or a single forced legal action.",
  maxDiceActionMs: Math.max(...reports.map((r) => r.maxDiceActionMs)),
  lowestGames: [...games].sort((a, b) => a.score - b.score).slice(0, 10),
  scoreDetails: games,
};
writeFileSync(
  new URL(
    `../audits/ai-score-floor-${summary.difficulty}.json`,
    import.meta.url,
  ),
  JSON.stringify(summary, null, 2) + "\n",
);
console.log(JSON.stringify(summary, null, 2));
if (!summary.passed) process.exitCode = 1;
