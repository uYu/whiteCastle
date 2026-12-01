import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame, DEFAULT_CONFIG } from "../src/game/engine.ts";
import type { Action, Game } from "../src/game/types.ts";
import { endpointStateKey, replayEndpoint, verifyMergeWitness } from "../scripts/check-policy-endpoint-dedup.ts";

const core = await instantiateCore(readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url)), () => 0);
function fixture(): Game {
  const state = newGame({ ...DEFAULT_CONFIG, seed: 4500000 });
  state.phase = "resolve"; state.round = 3; state.turn = 5; state.actor = 0; state.draftOrder = [];
  state.pending = [{ kind: "choice", effects: [{ kind: "resource", n: 2 }, { kind: "gain", resource: "coin", n: 1 }] }, { kind: "endTurn" }];
  state.players.forEach((player) => { player.food = 0; player.iron = 0; player.pearl = 0; player.coin = 0; player.seal = 0; });
  return state;
}
const root: Action = { type: "choose", index: 0 };
const food: Action = { type: "resource", resource: "food" }, iron: Action = { type: "resource", resource: "iron" };

test("independent verifier accepts actual C++ commuting chains and ignores only log/steps metadata", () => {
  const state = fixture(), a = [root, food, iron], b = [root, iron, food];
  verifyMergeWitness(core, state, root, a, b);
  const endpoint = replayEndpoint(core, state, a).state;
  const metadata = structuredClone(endpoint); metadata.steps += 20; metadata.log.push("irrelevant display history");
  assert.equal(endpointStateKey(endpoint), endpointStateKey(metadata));
  const changedArrival = structuredClone(endpoint); changedArrival.players[0].arrival++;
  assert.deepEqual(core.scores(endpoint), core.scores(changedArrival));
  assert.notEqual(endpointStateKey(endpoint), endpointStateKey(changedArrival), "Unscored rule fields must remain part of endpoint identity");
});

test("independent verifier catches a false same-score merge using actual C++ endpoint fields", () => {
  const state = fixture(), a = [root, food, food], b = [root, food, iron];
  const first = replayEndpoint(core, state, a).state, second = replayEndpoint(core, state, b).state;
  assert.equal(first.phase, "over"); assert.equal(second.phase, "over");
  assert.deepEqual(core.scores(first), core.scores(second));
  assert.throws(() => verifyMergeWitness(core, state, root, a, b), /Mismerge/);
  assert.throws(() => verifyMergeWitness(core, state, { type: "choose", index: 1 }, a, b));
});

const reportPath = process.env.WC_POLICY_ENDPOINT_VERIFICATION;
test("persisted 110-position audit directly checks all observed native merges and eliminates duplicate terminal endpoints",
  { skip: !reportPath }, () => {
    const report = JSON.parse(readFileSync(reportPath!, "utf8"));
    assert.equal(report.passed, true); assert.equal(report.positions, 110);
    assert.equal(report.legacySwitchDisabledMatchesFrozenGen3, true);
    assert.equal(report.hiddenRngAndDeckPermutationChecks, 440);
    assert.equal(report.before.legalRoots, report.after.legalRoots);
    assert.ok(report.before.duplicateCompletePrefixes > 0); assert.equal(report.after.duplicateCompletePrefixes, 0);
    assert.equal(report.mergeWitnesses.available, true);
    assert.equal(report.mergeWitnesses.nativeFinalCandidatePathsMatchedWasm, true);
    assert.equal(report.mergeWitnesses.overflow, 0);
    assert.equal(report.mergeWitnesses.everyObservedMergeChecked, true);
    assert.ok(report.mergeWitnesses.checked > 0); assert.equal(report.mergeWitnesses.checked, report.mergeWitnesses.mergeCount);
    const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
    for (const snapshot of Object.values(report.cores) as any[]) {
      assert.ok(!snapshot.path.startsWith("/private/tmp/"));
      assert.equal(sha(snapshot.path), snapshot.sha256);
      if (snapshot.snapshotManifest) {
        assert.equal(sha(snapshot.snapshotManifest), snapshot.originalBuildManifestSha256);
        const manifest = JSON.parse(readFileSync(snapshot.snapshotManifest, "utf8"));
        assert.equal(sha(snapshot.policySourceSnapshot), manifest.sourceSha256);
        assert.equal(sha(snapshot.policyModelSnapshot), manifest.policyModelSha256);
      }
    }
    if (report.reproduce) assert.ok(!report.reproduce.command.includes("/private/tmp/"));
  });
