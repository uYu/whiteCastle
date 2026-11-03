import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  advance,
  getDie,
  newGame,
  ranking,
  score,
  total,
} from "../src/game/engine.ts";
import type { Game, Save } from "../src/game/types.ts";

const directory = resolve(process.argv[2]);
const read = (file: string) =>
  JSON.parse(readFileSync(resolve(directory, file), "utf8"));
const write = (file: string, value: unknown) =>
  writeFileSync(
    resolve(directory, file),
    JSON.stringify(value, null, 2) + "\n",
  );
const selection = read("selection.json");
const batch = read(`batch-${selection.firstSeed}.json`);
assert.equal(batch.completed, selection.count);
assert.equal(
  createHash("sha256")
    .update(readFileSync(resolve(directory, "core.wasm")))
    .digest("hex"),
  selection.currentSha256,
);
type Row = Record<string, string | number | boolean | null>;
const tables: Record<string, Row[]> = {
  Games: [],
  Players: [],
  Turns: [],
  Decisions: [],
};
const scoreNames = {
  score_family: "家族分",
  score_coin_seal: "钱币与印章",
  score_resources: "剩余资源",
  score_influence: "岁时影响力",
  score_courtiers: "家臣",
  score_warriors: "武士",
  score_gardeners: "园丁",
};
function snapshot(s: Game, player: number) {
  const p = s.players[player];
  return {
    coin: p.coin,
    seal: p.seal,
    food: p.food,
    iron: p.iron,
    pearl: p.pearl,
    family_points: p.point,
    influence: p.influence,
    courtiers: p.courtiers.length,
    inside_courtiers: p.courtiers.filter((c) => c.floor > 0).length,
    warriors: p.warriors.length,
    gardeners: p.gardeners.length,
    lanterns: p.lanterns.length,
    projected_final_score: total(s, player),
  };
}
const prefixed = (prefix: string, values: Record<string, number>) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [prefix + k, v]));
mkdirSync(resolve(directory, "data"), { recursive: true });
for (let seed = selection.firstSeed; seed <= selection.lastSeed; seed++) {
  const g = read(`games/game-${seed}.json`);
  const save: Save = read(`replays/game-${seed}.json`);
  assert.equal(g.currentSha256, selection.currentSha256);
  assert.equal(save.config.seed, seed);
  const id = `game-${seed}`;
  const timing = new Map<number, any>(
    g.decisionTimings.map((d: any) => [d.step, d]),
  );
  const macros = new Map<string, Row>();
  let s = newGame(save.config);
  save.actions.forEach((action, step) => {
    const d = timing.get(step);
    let macro: Row | undefined;
    const eligible =
      s.phase === "turn" ||
      (s.phase === "resolve" &&
        s.turn < 6 &&
        Object.keys(s.occupied).length > 0);
    const key = `${s.round}/${s.turn}/${s.actor}`;
    if (eligible) {
      if (!macros.has(key)) {
        assert.equal(s.phase, "turn");
        macros.set(key, {
          game_id: id,
          game_number: g.number,
          seed,
          macro_id: `${id}/${key}`,
          round: s.round,
          turn_index: s.turn,
          player: s.actor,
          initial_first: s.actor === (g.humanFirst ? 0 : 1),
          first_step: step,
          last_step: step,
          placement_step: -1,
          die_color: "",
          die_side: "",
          die_value: 0,
          space: "",
          decision_count: 0,
          zero_node_decisions: 0,
          nodes: 0,
          core_ms: 0,
          wall_ms: 0,
          process_cpu_ms: 0,
          ...prefixed("before_", snapshot(s, s.actor)),
        });
      }
      macro = macros.get(key)!;
      macro.last_step = step;
      assert.ok(d);
      for (const [target, source] of [
        ["core_ms", "elapsedMs"],
        ["wall_ms", "wallMs"],
        ["process_cpu_ms", "cpuMs"],
        ["nodes", "nodes"],
      ])
        macro[target] = Number(macro[target]) + d[source];
      macro.decision_count = Number(macro.decision_count) + 1;
      macro.zero_node_decisions =
        Number(macro.zero_node_decisions) + Number(d.nodes === 0);
      if (action.type === "place") {
        assert.equal(macro.placement_step, -1);
        const die = getDie(s, action.color, action.side)!;
        assert.ok(die);
        Object.assign(macro, {
          placement_step: step,
          die_color: action.color,
          die_side: action.side,
          die_value: die.value,
          space: action.space,
        });
      }
    }
    if (d) {
      assert.deepEqual(d.action, action);
      assert.equal(d.actor, s.actor);
      assert.equal(d.phase, s.phase);
      tables.Decisions.push({
        game_id: id,
        game_number: g.number,
        seed,
        step,
        player: d.actor,
        round: d.round,
        turn_index: d.turn,
        phase: d.phase,
        macro_id: macro?.macro_id ?? "",
        action_type: action.type,
        action_json: JSON.stringify(action),
        legal_action_count: d.legalActionCount,
        nodes: d.nodes,
        core_ms: d.elapsedMs,
        wall_ms: d.wallMs,
        process_cpu_ms: d.cpuMs,
        zero_node: d.nodes === 0,
      });
    } else assert.equal(action.type, "next");
    s = advance(s, action);
    if (macro)
      Object.assign(
        macro,
        prefixed("after_", snapshot(s, Number(macro.player))),
      );
  });
  assert.equal(s.phase, "over");
  assert.equal(macros.size, 18);
  for (const [key, macro] of macros) {
    assert.ok(Number(macro.placement_step) >= 0);
    assert.ok(Math.abs(Number(macro.core_ms) - g.macroTimesMs[key]) < 0.00001);
    tables.Turns.push(macro);
  }
  assert.deepEqual(
    s.players.map((_, p) => score(s, p)),
    g.breakdown,
  );
  assert.deepEqual(
    s.players.map((_, p) => total(s, p)),
    g.scores,
  );
  assert.equal(ranking(s)[0], g.winner);
  const initialFirst = g.humanFirst ? 0 : 1;
  const tied = g.scores[0] === g.scores[1];
  tables.Games.push({
    game_id: id,
    game_number: g.number,
    seed,
    difficulty: g.difficulty,
    initial_first_player: initialFirst,
    score_p0: g.scores[0],
    score_p1: g.scores[1],
    score_difference_p0_minus_p1: g.scores[0] - g.scores[1],
    total_points: g.scores[0] + g.scores[1],
    score_tied: tied,
    winner_player: g.winner,
    initial_first_won: g.winner === initialFirst,
    final_order_json: JSON.stringify(s.order),
    action_count: save.actions.length,
    decision_count: g.decisionTimings.length,
    dice_action_count: macros.size,
    search_nodes: g.nodes[0] + g.nodes[1],
    max_dice_core_ms: g.maxDiceActionMs,
    game_wall_ms: g.elapsedMs,
    replay: `replays/${id}.json`,
    policy: g.policy,
    wasm_sha256: g.currentSha256,
  });
  s.players.forEach((p, player) => {
    const pts = score(s, player);
    const row: Row = {
      game_id: id,
      game_number: g.number,
      seed,
      player,
      initial_first: player === initialFirst,
      won: g.winner === player,
      score_tied: tied,
      total_score: g.scores[player],
      ...Object.fromEntries(
        Object.entries(scoreNames).map(([en, zh]) => [en, pts[zh]]),
      ),
      ...snapshot(s, player),
      courtier_floor0: p.courtiers.filter((c) => c.floor === 0).length,
      courtier_floor1: p.courtiers.filter((c) => c.floor === 1).length,
      courtier_floor2: p.courtiers.filter((c) => c.floor === 2).length,
      courtier_floor3: p.courtiers.filter((c) => c.floor === 3).length,
      courtiers_json: JSON.stringify(p.courtiers),
      gardeners_json: JSON.stringify(p.gardeners),
      warriors_json: JSON.stringify(p.warriors),
      starting_card: p.start,
      final_domain_card: p.card.id,
      decisions: g.decisions[player],
      nodes: g.nodes[player],
      zero_node_decisions: g.zeroSearch[player],
    };
    delete row.projected_final_score;
    tables.Players.push(row);
  });
}
assert.equal(tables.Games.length, selection.count);
assert.equal(tables.Players.length, selection.count * 2);
assert.equal(tables.Turns.length, selection.count * 18);
const stat = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b),
    n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  return {
    n,
    mean,
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    min: sorted[0],
    max: sorted[n - 1],
    sample_stddev: Math.sqrt(
      values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1),
    ),
  };
};
const summary = {
  games: tables.Games.length,
  player_records: tables.Players.length,
  dice_actions: tables.Turns.length,
  decisions: tables.Decisions.length,
  scores: stat(tables.Players.map((r) => Number(r.total_score))),
  game_total_points: stat(tables.Games.map((r) => Number(r.total_points))),
  dice_core_ms: stat(tables.Turns.map((r) => Number(r.core_ms))),
  dice_wall_ms: stat(tables.Turns.map((r) => Number(r.wall_ms))),
  wins_player0: tables.Games.filter((r) => r.winner_player === 0).length,
  wins_player1: tables.Games.filter((r) => r.winner_player === 1).length,
  initial_first_wins: tables.Games.filter((r) => r.initial_first_won).length,
  tied_score_games: tables.Games.filter((r) => r.score_tied).length,
  total_nodes: tables.Decisions.reduce((a, r) => a + Number(r.nodes), 0),
  unit_counts: Object.fromEntries(
    [
      "courtiers",
      "inside_courtiers",
      "courtier_floor0",
      "courtier_floor1",
      "courtier_floor2",
      "courtier_floor3",
      "warriors",
      "gardeners",
    ].map((k) => [k, stat(tables.Players.map((r) => Number(r[k])))]),
  ),
  score_components: Object.fromEntries(
    Object.entries(scoreNames).map(([en, zh]) => [
      zh,
      stat(tables.Players.map((r) => Number(r[en]))),
    ]),
  ),
};
const metadata = {
  mode: "optimized-default-self-play",
  difficulty: selection.difficulty,
  first_seed: selection.firstSeed,
  last_seed: selection.lastSeed,
  wasm_sha256: selection.currentSha256,
  time_control: selection.timeControl,
  dice_budget_ms: selection.diceBudgetMs,
  initial_first_allocation:
    "Alternates player 0 / player 1 with seed parity; ten games each",
  selection: selection.samples,
  selection_method: selection.selectionMethod,
  units: {
    score: "points",
    core_ms: "ms",
    wall_ms: "ms",
    process_cpu_ms: "ms",
    nodes: "native searched nodes",
  },
  table_grains: {
    Games: "1 row / game",
    Players: "1 row / game / player",
    Turns: "1 row / complete dice action, includes all linked choices",
    Decisions:
      "1 row / AI choose call, including draft and round-end choices; automatic next excluded",
  },
  notes: [
    "20 games are the sampling units. The 40 player records are paired within games; do not treat them as 40 independent games.",
    "Normal production budget is an upper limit with normal early stopping, not a forced five-second search. Follow-up choices share the dice-action plan and allowance.",
    "score_tied means equal numeric scores. winner_player still follows engine ranking: equal scores are resolved by final turn order.",
    "step, player and turn_index are zero-based; round and game_number are one-based. macro_id links Decisions to Turns; empty macro_id denotes setup or round-end decisions.",
    "before_/after_ fields are replay-derived snapshots for the acting player. projected_final_score applies the endgame formula to the current position, not immediate points earned in that action.",
    "wall_ms measures only choose() calls, excluding TS/native state validation and replay checks. process_cpu_ms is process-wide user+system time, not isolated search CPU time. core_ms is the core's internal reported elapsed time.",
    "All games used identical archived production Wasm bytes on both sides, in independent core instances. Real-clock limits can affect repeatability; the chosen action replay is deterministic.",
    "No score threshold is used as an acceptance criterion. Legacy below40 fields are preserved only in raw results.",
  ],
  score_columns: scoreNames,
};
write("data/data.json", { metadata, summary, tables });
write("data/summary.json", summary);
write("data/schema.json", {
  ...metadata,
  columns: Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [
      name,
      Object.fromEntries(
        Object.entries(rows[0]).map(([k, v]) => [k, typeof v]),
      ),
    ]),
  ),
});
console.log(JSON.stringify(summary, null, 2));
