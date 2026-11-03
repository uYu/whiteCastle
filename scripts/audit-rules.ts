import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import {
  newGame,
  DEFAULT_CONFIG,
  advance,
  legalActions,
  score,
} from "../src/game/engine.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { replay } from "../src/game/storage.ts";
import type { Action, Game, Save } from "../src/game/types.ts";

const core = await instantiateCore(
  readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url)),
);
const output = new URL("../audits/", import.meta.url);
mkdirSync(output, { recursive: true });
const results = [];
const coverage: Record<string, number> = {};

// Independently restate the rulebook's seven final scoring categories.
function rulebookScore(s: Game, i: number) {
  const p = s.players[i];
  const inside = p.courtiers.filter((c) => c.floor > 0).length;
  return [
    p.point,
    Math.floor((p.coin + p.seal) / 5),
    [p.food, p.iron, p.pearl].reduce(
      (sum, n) => sum + (n === 7 ? 2 : n >= 3 ? 1 : 0),
      0,
    ),
    p.influence < 6
      ? 0
      : p.influence < 11
        ? 3
        : p.influence < 15
          ? 6
          : p.influence - 5,
    p.courtiers.reduce((sum, c) => sum + [1, 3, 6, 10][c.floor], 0),
    p.warriors.reduce((sum, y) => sum + s.yards[y].value * inside, 0),
    p.gardeners.reduce((sum, g) => sum + s.gardens[g].points, 0),
  ];
}

for (let seed = 1770; seed < 1780; seed++) {
  const config = { ...DEFAULT_CONFIG, seed, difficulty: "hard" as const };
  let s = newGame(config);
  const actions: Action[] = [];
  while (s.phase !== "over") {
    assert.ok(actions.length < 1500, `stuck: ${seed}`);
    assert.deepEqual(core.actions(s), legalActions(s));
    const a: Action =
      s.phase === "round" ? { type: "next" } : core.choose(s).action;
    coverage[a.type] = (coverage[a.type] ?? 0) + 1;
    const next = core.advance(s, a);
    assert.deepEqual(next, advance(s, a));
    actions.push(a);
    s = next;
    for (const p of s.players) {
      for (const r of ["food", "iron", "pearl"] as const)
        assert.ok(p[r] >= 0 && p[r] <= 7);
      assert.ok(p.seal >= 0 && p.seal <= 5 && p.coin >= 0);
      assert.ok(
        p.courtiers.length <= 5 &&
          p.gardeners.length <= 5 &&
          p.warriors.length <= 5,
      );
      assert.equal(new Set(p.gardeners).size, p.gardeners.length);
    }
  }
  assert.equal(s.round, 3);
  assert.equal(s.turn, 6);
  assert.deepEqual(
    s.players.map((p) => p.turns),
    [3, 3],
  );
  const save: Save = { version: 1, rulesVersion: 2, config, actions };
  assert.deepEqual(replay(save), s);
  const scores = core.scores(s);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(scores[i], rulebookScore(s, i));
    assert.deepEqual(scores[i], Object.values(score(s, i)));
  }
  writeFileSync(
    new URL(`game-${seed}.json`, output),
    JSON.stringify(save, null, 2) + "\n",
  );
  results.push({
    seed,
    steps: actions.length,
    score: scores.map((row) => row.reduce((a, b) => a + b, 0)),
    pieces: s.players.map((p) => ({
      courtiers: p.courtiers.length,
      gardeners: p.gardeners.length,
      warriors: p.warriors.length,
    })),
  });
}

// This fixture uses only legal actions. Its final automatic seal gain is the
// first opportunity to exchange two seals, but the engine has already ended.
const fixture: Save = JSON.parse(
  readFileSync(new URL("final-seal-exchange-repro.json", output), "utf8"),
);
const before = replay(fixture, fixture.actions.length - 1);
const after = replay(fixture);
assert.equal(before.players[0].seal, 1);
assert.equal(before.players[0].food, 2);
assert.equal(after.players[0].seal, 2);
assert.equal(after.phase, "over");
assert.deepEqual(core.actions(after), []);
const exchanged = structuredClone(after);
exchanged.players[0].seal -= 2;
exchanged.players[0].food++;
const sum = (s: Game) => rulebookScore(s, 0).reduce((a, b) => a + b, 0);
assert.equal(sum(exchanged), sum(after) + 1);
const report = {
  date: "2026-11-03",
  method:
    "10 complete C++/Wasm hard self-play games, per-action TS comparison, independent scoring and save replay; targeted legal replay for the finding",
  rules:
    "https://www.brdgmz.nl/wp-content/uploads/Spelregels-Het-Witte-Kasteel-van-Himeji-English.pdf",
  games: results,
  steps: results.reduce((n, r) => n + r.steps, 0),
  coverage,
  finding: {
    priority: "P2",
    title:
      "Final automatic seal gain has no exchange opportunity before scoring",
    rulebookPage: 12,
    seed: fixture.config.seed,
    replay: "final-seal-exchange-repro.json",
    before: { food: 2, seals: 1 },
    after: {
      food: 2,
      seals: 2,
      score: sum(after),
      phase: after.phase,
      legalActions: [],
    },
    permittedExchange: { spendSeals: 2, gainFood: 1, score: sum(exchanged) },
    recommendation:
      "Allow both players to finish seal exchanges before confirming final scoring.",
  },
};
writeFileSync(
  new URL("rule-audit-2026-11-03.json", output),
  JSON.stringify(report, null, 2) + "\n",
);
console.log(JSON.stringify(report, null, 2));
