// Verify an explicitly stopped experiment before archival; never resumes training.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "./native-runtime.ts";
const root = resolve(process.argv[2]);
const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const status = read(resolve(root, "status.json"));
assert.equal(status.status, "stopped");
assert.ok(existsSync(resolve(root, "STOP")));
const reference = await instantiateCore(
  readFileSync(resolve(root, "before.wasm")),
);
const labels = [
  "家族分",
  "钱币与印章",
  "剩余资源",
  "岁时影响力",
  "家臣",
  "武士",
  "园丁",
];
let transitions = 0,
  trainingGames = 0,
  evaluationGames = 0,
  partialGames = 0,
  featureRows = 0;
function replay(file: string, other?: typeof reference, partial = false) {
  const save = read(file);
  if (!partial) assert.equal(save.rulesVersion, 2);
  let s = newGame(save.config);
  for (const a of save.actions) {
    const next = reference.advance(s, a);
    if (other) assert.deepEqual(other.advance(s, a), next);
    s = next;
    transitions++;
  }
  return { save, s };
}
for (const generation of readdirSync(resolve(root, "selfplay")).sort()) {
  const dir = resolve(root, "selfplay", generation);
  const bytes = readFileSync(resolve(dir, "input-model.wasm"));
  const other = await instantiateCore(bytes);
  const sha = createHash("sha256").update(bytes).digest("hex");
  for (const name of readdirSync(resolve(dir, "games")).filter((n) =>
    n.endsWith(".json"),
  )) {
    const game = read(resolve(dir, "games", name));
    assert.equal(game.modelSha256, sha);
    const replayFile = resolve(dir, "replays", name);
    const { save, s } = replay(replayFile, other);
    assert.equal(s.phase, "over");
    const scores = reference.scores(s);
    assert.deepEqual(other.scores(s), scores);
    assert.deepEqual(
      scores.map((v) => v.reduce((a, b) => a + b, 0)),
      game.scores,
    );
    assert.deepEqual(
      scores.map((v) => Object.fromEntries(labels.map((l, i) => [l, v[i]]))),
      game.breakdown,
    );
    assert.equal(
      save.actions.filter((a: { type: string }) => a.type === "place").length,
      18,
    );
    const data = JSON.parse(
      gunzipSync(readFileSync(resolve(dir, "data", name + ".gz"))).toString(),
    );
    assert.equal(
      data.sha256,
      createHash("sha256").update(readFileSync(replayFile)).digest("hex"),
    );
    assert.equal(
      data.states.filter((s: { boundary: boolean }) => s.boundary).length,
      18,
    );
    featureRows += data.states.length;
    trainingGames++;
  }
  for (const name of readdirSync(dir).filter((n) =>
    /^partial-.*\.json$/.test(n),
  )) {
    replay(resolve(dir, name), undefined, true);
    partialGames++;
  }
}
for (const hour of readdirSync(resolve(root, "evaluations")).sort()) {
  const dir = resolve(root, "evaluations", hour),
    summary = read(resolve(dir, "summary.json"));
  assert.equal(summary.completed, 20);
  assert.equal(summary.samples.length, 10);
  const other = await instantiateCore(readFileSync(resolve(dir, "after.wasm")));
  for (const g of summary.games) {
    const { s } = replay(resolve(dir, g.replay), other);
    assert.equal(s.phase, "over");
    const scores = reference.scores(s);
    assert.deepEqual(other.scores(s), scores);
    assert.deepEqual(
      scores.map((v) => Object.fromEntries(labels.map((l, i) => [l, v[i]]))),
      g.breakdown,
    );
    evaluationGames++;
  }
}
const checkpoints = readdirSync(resolve(root, "checkpoints")).filter((g) =>
  existsSync(resolve(root, "checkpoints", g, "model.json")),
);
for (const generation of checkpoints) {
  const dir = resolve(root, "checkpoints", generation);
  assert.equal(read(resolve(dir, "validation.json")).passed, true);
  const manifest = read(resolve(dir, "wasm-build.json"));
  assert.equal(
    createHash("sha256")
      .update(readFileSync(resolve(dir, "after.wasm")))
      .digest("hex"),
    manifest.wasmSha256,
  );
  assert.equal(
    createHash("sha256")
      .update(readFileSync(resolve(dir, "candidate-source.cpp")))
      .digest("hex"),
    manifest.sourceSha256,
  );
}
const baselineBuild = read(resolve(root, "baseline-build.json"));
assert.equal(createHash("sha256").update(readFileSync(new URL("../native/white_castle.cpp", import.meta.url))).digest("hex"), baselineBuild.sourceSha256);
assert.equal(createHash("sha256").update(readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url))).digest("hex"), baselineBuild.wasmSha256);
const result = {
  passed: true,
  sealedAt: new Date().toISOString(),
  stopReason: "Explicit user request; experiment not adopted",
  startedAt: status.startedAt,
  stoppedAt: status.updatedAt,
  trainingGames,
  evaluationGames,
  partialGames,
  modelCheckpoints: checkpoints.length,
  checkpointedTrainingGames: status.trainingGames,
  featureRows,
  replayedCppTransitions: transitions,
  defaultCoreUnchanged: true,
  knownLimitations: [
    "Systematic pre-bucket encoder aliases; see diagnosis-20261105.html",
    "Neural evaluator reduces search throughput under equal time",
    "No stable playing-strength improvement demonstrated",
  ],
  notCompleted:
    "The user stopped this run before the scheduled 20-hour endpoint; later checkpoints/evaluations do not exist.",
};
writeFileSync(
  resolve(root, "archive-validation.json"),
  JSON.stringify(result, null, 2) + "\n",
);
console.log(JSON.stringify(result));
