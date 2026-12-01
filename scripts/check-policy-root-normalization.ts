// Fixed-position probability audit; C++ remains the only legal-move/score engine.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { encodeAction, instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "../src/game/engine.ts";
import type { Action, Save } from "../src/game/types.ts";
import { policyCandidates } from "./policy-selfplay.ts";
import type { PolicyCandidate } from "./policy-selfplay.ts";
import { probeSampling } from "./prepare-policy-learning-probe.ts";
import { replayEndpoint } from "./check-policy-endpoint-dedup.ts";

const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const key = (value: unknown) => JSON.stringify(value);
type Candidate = Pick<PolicyCandidate, "prefix" | "logit">;
export const rootIdentity = (candidate: Candidate) => key(encodeAction(candidate.prefix[0]));
export function independentProbabilities(candidates: Candidate[], temperature: number, rootMean: boolean) {
  assert.ok(candidates.length > 0 && temperature >= 0);
  const maximum = Math.max(...candidates.map((candidate) => candidate.logit));
  if (temperature === 0) return candidates.map((candidate, i) => i === candidates.findIndex((item) => item.logit === maximum) ? 1 : 0);
  const counts = new Map<string, number>();
  for (const candidate of candidates) counts.set(rootIdentity(candidate), (counts.get(rootIdentity(candidate)) ?? 0) + 1);
  const weights = candidates.map((candidate) => Math.exp((candidate.logit - maximum) / temperature) /
    (rootMean ? counts.get(rootIdentity(candidate))! : 1));
  const sum = weights.reduce((a, b) => a + b, 0); return weights.map((weight) => weight / sum);
}
export function rootMasses(candidates: Candidate[], probabilities: number[]) {
  const masses = new Map<string, number>();
  candidates.forEach((candidate, i) => masses.set(rootIdentity(candidate), (masses.get(rootIdentity(candidate)) ?? 0) + probabilities[i]));
  return masses;
}
const tv = (a: number[], b: number[]) => a.reduce((n, value, i) => n + Math.abs(value - b[i]), 0) / 2;
const entropy = (probabilities: number[]) => -probabilities.reduce((n, p) => n + (p > 0 ? p * Math.log(p) : 0), 0);
function checkProbabilities(actual: number[], expected: number[]) {
  assert.equal(actual.length, expected.length); let maximum = 0;
  actual.forEach((value, i) => { assert.ok(Number.isFinite(value) && value >= 0); maximum = Math.max(maximum, Math.abs(value - expected[i])); });
  assert.ok(maximum < 2e-12, `C++ probabilities differ from independent formula by ${maximum}`);
  return maximum;
}
const roots: Action[] = [{ type: "place", color: "coral", side: "left", space: "well" },
  { type: "place", color: "black", side: "left", space: "well" }, { type: "place", color: "white", side: "left", space: "well" }];
export function syntheticCases() {
  const make = (logits: number[][]) => logits.flatMap((values, root) => values.map((logit) => ({ prefix: [roots[root]], logit })));
  const base = make([[.3, -1.2], [1.1, -.2, .8], [-.4]]);
  const copied = [...base, ...base.filter((candidate) => rootIdentity(candidate) === rootIdentity(base[0])),
    ...base.filter((candidate) => rootIdentity(candidate) === rootIdentity(base[0]))];
  return [{ id: "zero-unequal-root-counts", temperature: 1, candidates: make([[0, 0], [0, 0, 0, 0, 0], [0]]) },
    { id: "equal-root-counts", temperature: .7, candidates: make([[.2, -.7], [1, 2], [-2, .5]]) },
    { id: "nonzero-original", temperature: .7, candidates: base },
    { id: "whole-root-copied-three-times", temperature: .7, candidates: copied },
    { id: "stable-large-logits", temperature: .7, candidates: make([[1000, 999], [998], [997, 996, 995]]) }];
}
function compileNativeFormula(sourcePath: string, output: string) {
  const source = readFileSync(sourcePath, "utf8"), snapshot = resolve(output, "formula-policy-source.cpp"); writeFileSync(snapshot, source);
  const harness = String.raw`#define main whitecastle_cli_main
#include "formula-policy-source.cpp"
#undef main
int main(){std::cout<<std::setprecision(17);int count;double temperature;while(std::cin>>count>>temperature){vector<PolicyCandidate>candidates(count);vector<double>logits(count),weights;for(int i=0;i<count;++i){auto&a=candidates[i].root;std::cin>>a.t>>a.a>>a.b>>a.c>>a.d>>logits[i];}double sum=policyRootMeanExpWeights(candidates,logits,temperature,weights);std::cout<<'[';for(int i=0;i<count;++i){if(i)std::cout<<',';std::cout<<weights[i]/sum;}std::cout<<"]\n";}return 0;}
`;
  const harnessPath = resolve(output, "formula-harness.cpp"), target = resolve(output, "formula-native"); writeFileSync(harnessPath, harness);
  const flags = ["-std=c++20", "-O2", "-ffp-contract=off", "-Wall", "-Wextra", "-Wpedantic", "-Werror"];
  if (process.platform === "darwin") {
    const sdk = spawnSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }); assert.equal(sdk.status, 0);
    const headers = resolve(sdk.stdout.trim(), "usr/include/c++/v1"); if (existsSync(headers)) flags.push("-isystem", headers);
  }
  const build = spawnSync(process.env.CXX ?? "c++", [...flags, harnessPath, "-o", target], { encoding: "utf8" }); assert.equal(build.status, 0, build.stderr);
  const cases = syntheticCases(), input = cases.map((item) => [item.candidates.length, item.temperature,
    ...item.candidates.flatMap((candidate) => [...encodeAction(candidate.prefix[0]), candidate.logit])].join(" ")).join("\n") + "\n";
  const run = spawnSync(target, [], { input, encoding: "utf8" }); assert.equal(run.status, 0, run.stderr);
  const actual = run.stdout.trim().split("\n").map((line) => JSON.parse(line)); assert.equal(actual.length, cases.length);
  const rows = cases.map((item, i) => { const expected = independentProbabilities(item.candidates, item.temperature, true);
    return { ...item, probabilities: actual[i], maxError: checkProbabilities(actual[i], expected) }; });
  const mass = (item: typeof rows[number]) => [...rootMasses(item.candidates, item.probabilities).values()];
  checkProbabilities(mass(rows[0]), [1 / 3, 1 / 3, 1 / 3]);
  checkProbabilities(rows[1].probabilities, independentProbabilities(rows[1].candidates, rows[1].temperature, false));
  checkProbabilities(mass(rows[2]), mass(rows[3]));
  writeFileSync(resolve(output, "formula-cases.json"), JSON.stringify(rows, null, 2) + "\n");
  return { cases: rows.length, zeroUnequalRootMassEqual: true, equalCountsMatchesFlat: true, wholeRootReplicationInvariant: true,
    maximumError: Math.max(...rows.map((row) => row.maxError)), sourceSha256: sha(source), harnessSha256: sha(harness) };
}

export async function checkPolicyRootNormalization(args = process.argv.slice(2)) {
  const [fixtureText, flatText, normalizedText, outputText] = args;
  assert.ok(fixtureText && flatText && normalizedText && outputText,
    "Usage: check-policy-root-normalization.ts FIXTURES.json FLAT.wasm ROOTNORM.wasm OUTPUT --zero-flat=CORE --zero-rootnorm=CORE");
  const fixturePath = resolve(fixtureText), fixtureRoot = dirname(fixturePath), fixture = read(fixturePath), output = resolve(outputText);
  mkdirSync(output, { recursive: true }); mkdirSync(resolve(output, "states"), { recursive: true });
  assert.ok(!existsSync(resolve(output, "report.json")), "Refuse to overwrite completed normalization verification");
  const option = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  assert.ok(option("zero-flat") && option("zero-rootnorm"));
  const paths = { flat: resolve(flatText), normalized: resolve(normalizedText), zeroFlat: resolve(option("zero-flat")!), zeroNormalized: resolve(option("zero-rootnorm")!) };
  const snapshots: Record<string, any> = {}, cores: Record<string, Awaited<ReturnType<typeof instantiateCore>>> = {};
  for (const [name, path] of Object.entries(paths)) {
    const bytes = readFileSync(path), folder = resolve(output, "frozen-cores", name); mkdirSync(folder, { recursive: true });
    const buildPath = resolve(dirname(path), "wasm-build.json"), build = read(buildPath);
    for (const file of ["after.wasm", "wasm-build.json", "policy-model.json", "policy-source.cpp"]) copyFileSync(resolve(dirname(path), file), resolve(folder, file));
    snapshots[name] = { path: resolve(folder, "after.wasm"), sha256: sha(bytes), modelSha256: build.policyModelSha256,
      build: resolve(folder, "wasm-build.json"), buildSha256: sha(readFileSync(buildPath)), source: resolve(folder, "policy-source.cpp"), sourceSha256: build.sourceSha256 };
    assert.equal(sha(readFileSync(snapshots[name].source)), build.sourceSha256); cores[name] = await instantiateCore(bytes, () => 0);
  }
  assert.equal(snapshots.flat.modelSha256, snapshots.normalized.modelSha256);
  const refereeBytes = readFileSync(resolve(fixtureRoot, fixture.refereeCore.path)); assert.equal(sha(refereeBytes), fixture.refereeCore.sha256);
  const referee = await instantiateCore(refereeBytes, () => 0), rows: any[] = []; let maximumProbabilityError = 0, allEqualCountStates = 0;
  for (const scenario of fixture.scenarios) {
    const replayBytes = readFileSync(resolve(fixtureRoot, scenario.replay)); assert.equal(sha(replayBytes), scenario.replaySha256);
    const save: Save = JSON.parse(replayBytes.toString()); let state = newGame(save.config);
    for (const action of save.actions.slice(0, scenario.step)) state = referee.advance(state, action);
    let base: any;
    for (const temperature of [1, .7, 0]) {
      const sampling = { ...probeSampling, salt: scenario.seed, temperature };
      const flat = policyCandidates(cores.flat, state, sampling), normalized = policyCandidates(cores.normalized, state, sampling);
      const stable = (reply: typeof flat) => ({ stateFeatures: reply.stateFeatures, legalRootCount: reply.legalRootCount,
        representedRootCount: reply.representedRootCount, candidates: reply.candidates.map(({ prefix, boundary, logit, actionFeatures }) => ({ prefix, boundary, logit, actionFeatures })) });
      assert.deepEqual(stable(flat), stable(normalized), "Probability normalization changed candidates/features/raw logits");
      assert.equal(flat.legalRootCount, referee.actions(state).length); assert.equal(flat.representedRootCount, flat.legalRootCount);
      const flatProbabilities = flat.candidates.map((candidate) => candidate.probability), normalizedProbabilities = normalized.candidates.map((candidate) => candidate.probability);
      maximumProbabilityError = Math.max(maximumProbabilityError,
        checkProbabilities(flatProbabilities, independentProbabilities(flat.candidates, temperature, false)),
        checkProbabilities(normalizedProbabilities, independentProbabilities(normalized.candidates, temperature, true)));
      for (const reply of [flat, normalized]) {
        const expected = reply.candidates.findIndex((_, index) => reply.candidates.slice(0, index + 1).reduce((n, candidate) => n + candidate.probability, 0) > probeSampling.unitRandom);
        assert.equal(reply.chosenIndex, expected);
      }
      if (temperature === 0) assert.deepEqual(flatProbabilities, normalizedProbabilities);
      if (temperature === 1) base = { flat, normalized, flatProbabilities, normalizedProbabilities };
    }
    const { flat, normalized, flatProbabilities, normalizedProbabilities } = base;
    const roots = [...rootMasses(flat.candidates, flatProbabilities).keys()], flatMass = [...rootMasses(flat.candidates, flatProbabilities).values()], normalizedMass = [...rootMasses(normalized.candidates, normalizedProbabilities).values()];
    const counts = roots.map((root) => flat.candidates.filter((candidate: PolicyCandidate) => rootIdentity(candidate) === root).length);
    if (new Set(counts).size === 1) { allEqualCountStates++; checkProbabilities(flatProbabilities, normalizedProbabilities); }
    const sampling = { ...probeSampling, salt: scenario.seed, temperature: 1 };
    const zeroFlat = policyCandidates(cores.zeroFlat, state, sampling), zeroNormalized = policyCandidates(cores.zeroNormalized, state, sampling);
    assert.ok(zeroFlat.candidates.every((candidate) => candidate.logit === 0) && zeroNormalized.candidates.every((candidate) => candidate.logit === 0));
    assert.deepEqual(zeroFlat.candidates.map(({ prefix, boundary }) => ({ prefix, boundary })), flat.candidates.map(({ prefix, boundary }: PolicyCandidate) => ({ prefix, boundary })));
    assert.deepEqual(zeroNormalized.candidates.map(({ prefix, boundary }) => ({ prefix, boundary })), zeroFlat.candidates.map(({ prefix, boundary }) => ({ prefix, boundary })));
    maximumProbabilityError = Math.max(maximumProbabilityError,
      checkProbabilities(zeroFlat.candidates.map((candidate) => candidate.probability), independentProbabilities(zeroFlat.candidates, 1, false)),
      checkProbabilities(zeroNormalized.candidates.map((candidate) => candidate.probability), independentProbabilities(zeroNormalized.candidates, 1, true)));
    checkProbabilities([...rootMasses(zeroNormalized.candidates, zeroNormalized.candidates.map((candidate) => candidate.probability)).values()], roots.map(() => 1 / roots.length));
    const cache = new Map(), labelled = flat.candidates.map((candidate: PolicyCandidate) => {
      if (candidate.boundary !== 1) return null;
      const endpoint = replayEndpoint(referee, state, candidate.prefix, cache); assert.equal(endpoint.chance, false); assert.equal(endpoint.state.phase, "over");
      const score7 = referee.scores(endpoint.state), totals = score7.map((row) => row.reduce((n, value) => n + value, 0));
      return { score7, margin: totals[state.actor] - totals[1 - state.actor] };
    });
    const conditional = (probabilities: number[]) => {
      const mass = probabilities.reduce((n, p, i) => n + (labelled[i] ? p : 0), 0), best = Math.max(...labelled.filter(Boolean).map((label: any) => label.margin));
      const expected = mass ? probabilities.reduce((n, p, i) => n + (labelled[i] ? p * labelled[i].margin : 0), 0) / mass : null;
      return { terminalMass: mass, bestMargin: best, conditionalExpectedMargin: expected, conditionalExpectedRegret: expected === null ? null : best - expected };
    };
    const uniform = roots.map(() => 1 / roots.length), zeroFlatMass = counts.map((n: number) => n / flat.candidates.length);
    const row = { seed: scenario.seed, split: scenario.split, candidates: flat.candidates.length, legalRoots: roots.length, unequalRootCounts: new Set(counts).size > 1,
      rootCounts: counts, roots, flatRootMass: flatMass, normalizedRootMass: normalizedMass,
      zeroLogitCountPriorTVFlat: tv(zeroFlatMass, uniform), zeroLogitCountPriorTVNormalized: 0,
      actualRootUniformTVFlat: tv(flatMass, uniform), actualRootUniformTVNormalized: tv(normalizedMass, uniform), rootMassTV: tv(flatMass, normalizedMass),
      flatRootEntropy: entropy(flatMass), normalizedRootEntropy: entropy(normalizedMass),
      flatCandidateEntropy: entropy(flatProbabilities), normalizedCandidateEntropy: entropy(normalizedProbabilities),
      candidateProbabilityTV: tv(flatProbabilities, normalizedProbabilities), flatConditional: conditional(flatProbabilities), normalizedConditional: conditional(normalizedProbabilities) };
    writeFileSync(resolve(output, "states", `state-${scenario.seed}.json.gz`), gzipSync(JSON.stringify({ ...row,
      candidates: flat.candidates.map((candidate: PolicyCandidate, i: number) => ({ prefix: candidate.prefix, boundary: candidate.boundary, rawLogit: candidate.logit,
        flatProbability: flatProbabilities[i], normalizedProbability: normalizedProbabilities[i], label: labelled[i] })) }), { level: 1 }));
    rows.push(row); console.log(JSON.stringify({ seed: scenario.seed, done: rows.length, roots: roots.length, countPriorTV: row.zeroLogitCountPriorTVFlat, rootMassTV: row.rootMassTV }));
  }
  const nativeFormula = compileNativeFormula(snapshots.normalized.source, output), mean = (field: string) => rows.reduce((n, row) => n + row[field], 0) / rows.length;
  const report = { passed: true, scope: "Fixed-position root probability normalization mechanism audit, not playing-strength evaluation", positions: rows.length,
    fixture: { path: fixturePath, sha256: sha(readFileSync(fixturePath)) }, snapshots, candidatePolicy: "root-deterministic-endpoint-v1",
    formula: "T>0: P(i)=[exp((rawlogit_i-max)/T)/n_root(i)] / sum_j[exp((rawlogit_j-max)/T)/n_root(j)]. T=0: first maximum raw-logit candidate gets mass 1.",
    candidatesFeaturesRawLogitsUnchanged: true, rootCoverageUnchanged: true, temperaturesChecked: [1, .7, 0], allEqualCountStates,
    zeroLogitCppPositionsChecked: rows.length, zeroLogitUnequalCountPositions: rows.filter((row) => row.unequalRootCounts).length, maximumProbabilityError, nativeFormula,
    means: Object.fromEntries(["zeroLogitCountPriorTVFlat", "zeroLogitCountPriorTVNormalized", "actualRootUniformTVFlat", "actualRootUniformTVNormalized", "rootMassTV", "flatRootEntropy", "normalizedRootEntropy", "flatCandidateEntropy", "normalizedCandidateEntropy", "candidateProbabilityTV"].map((field) => [field, mean(field)])),
    conditionalDiagnostics: Object.fromEntries(["flatConditional", "normalizedConditional"].map((side) => [side, Object.fromEntries(["terminalMass", "conditionalExpectedMargin", "conditionalExpectedRegret"].map((field) => [field, rows.reduce((n, row) => n + row[side][field], 0) / rows.length]))])),
    sourceScores: { report: resolve(fixtureRoot, fixture.sourceScores.report), csv: resolve(fixtureRoot, fixture.sourceScores.csv) },
    limitations: "Conditional terminal diagnostics exclude chance/partial candidates, never assign them zero, and are not complete actor quality. More uniform root prior or conditional-score improvement does not prove game strength.", rows };
  writeFileSync(resolve(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  writeFileSync(resolve(output, "index.html"), '<!doctype html><meta charset="utf-8"><title>Root概率归一化机制核验</title><style>body{font:16px/1.7 system-ui;max-width:1050px;margin:35px auto}</style><h1>Root概率归一化机制核验</h1><p>相同110自然局面、gen3参数、候选、特征、raw logits和工作量，只比较概率公式。所有正温度候选概率与独立公式一致；零logits下每个首动作总概率相等，T=0保留旧greedy定义。</p><p><a href="report.json">完整逐局面结果及冻结构建</a> · <a href="'+relative(output, report.sourceScores.report)+'">全部110源对局七项计分和重放</a></p><p>这里只验证概率分配机制，条件终局诊断不代表完整对局棋力。</p>');
  console.log(JSON.stringify({ positions: rows.length, maximumProbabilityError, means: report.means, conditionalDiagnostics: report.conditionalDiagnostics, nativeFormula })); return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await checkPolicyRootNormalization();
