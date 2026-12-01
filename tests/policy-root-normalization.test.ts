import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { independentProbabilities, rootMasses, syntheticCases } from "../scripts/check-policy-root-normalization.ts";

const close = (a: number[], b: number[]) => { assert.equal(a.length, b.length); a.forEach((p, i) => assert.ok(Math.abs(p - b[i]) < 2e-12)); };
test("root mean-exp removes zero-logit root-count prior and preserves equal-count softmax", () => {
  const [zero, equal] = syntheticCases();
  const weights = independentProbabilities(zero.candidates, zero.temperature, true);
  close([...rootMasses(zero.candidates, weights).values()], [1 / 3, 1 / 3, 1 / 3]);
  assert.notDeepEqual(independentProbabilities(zero.candidates, 1, false), weights);
  close(independentProbabilities(equal.candidates, equal.temperature, true), independentProbabilities(equal.candidates, equal.temperature, false));
});
test("copying a whole root preserves its mass and the masses of other roots", () => {
  const [, , original, replicated] = syntheticCases();
  const first = rootMasses(original.candidates, independentProbabilities(original.candidates, .7, true));
  const second = rootMasses(replicated.candidates, independentProbabilities(replicated.candidates, .7, true));
  close([...first.values()], [...second.values()]);
  assert.notDeepEqual([...rootMasses(original.candidates, independentProbabilities(original.candidates, .7, false)).values()],
    [...rootMasses(replicated.candidates, independentProbabilities(replicated.candidates, .7, false)).values()]);
});
test("temperature zero preserves first maximum raw-logit greedy even for unequal root sizes", () => {
  const [item] = syntheticCases();
  const expected = item.candidates.map((_, i) => i === 0 ? 1 : 0);
  close(independentProbabilities(item.candidates, 0, true), expected);
  close(independentProbabilities(item.candidates, 0, false), expected);
});

const reportPath = process.env.WC_POLICY_ROOT_NORMALIZATION;
test("persisted 110-position C++ audit matches independent probabilities and includes immutable snapshots",
  { skip: !reportPath }, () => {
    const report = JSON.parse(readFileSync(reportPath!, "utf8")), root = dirname(resolve(reportPath!));
    assert.equal(report.passed, true); assert.equal(report.positions, 110);
    assert.equal(report.candidatesFeaturesRawLogitsUnchanged, true); assert.equal(report.rootCoverageUnchanged, true);
    assert.deepEqual(report.temperaturesChecked, [1, .7, 0]);
    assert.equal(report.zeroLogitCppPositionsChecked, 110); assert.ok(report.zeroLogitUnequalCountPositions > 0);
    assert.ok(report.maximumProbabilityError < 2e-12);
    assert.equal(report.nativeFormula.wholeRootReplicationInvariant, true);
    const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
    for (const snapshot of Object.values(report.snapshots) as any[]) {
      assert.ok(!snapshot.path.startsWith("/private/tmp/")); assert.equal(sha(snapshot.path), snapshot.sha256);
      assert.equal(sha(snapshot.build), snapshot.buildSha256); assert.equal(sha(snapshot.source), snapshot.sourceSha256);
    }
    const cases = JSON.parse(readFileSync(resolve(root, "formula-cases.json"), "utf8"));
    for (const item of cases) close(item.probabilities, independentProbabilities(item.candidates, item.temperature, true));
    const cpp = JSON.parse(readFileSync(resolve(root, "cpp-python-probe.json"), "utf8"));
    assert.equal(cpp.records.length, 30);
    for (const row of cpp.records) close(row.candidates.map((candidate: any) => candidate.probability),
      independentProbabilities(row.candidates.map((candidate: any) => ({ prefix: candidate.prefix, logit: candidate.rawlogit })), row.temperature, row.policy === "root-mean-exp-v1"));
  });
