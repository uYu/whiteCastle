// Independent endpoint audit: C++ supplies every legal move, transition and score.
// Endpoint equality below is full structured state equality, never hash equality.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { Codec, Reader, decodeAction, encodeAction, instantiateCore } from "../src/game/wasm/bridge.ts";
import type { NativeCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "../src/game/engine.ts";
import type { Action, Game, Save } from "../src/game/types.ts";
import { policyCandidates } from "./policy-selfplay.ts";
import type { PolicyReply } from "./policy-selfplay.ts";
import { probeSampling } from "./prepare-policy-learning-probe.ts";

const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const key = (value: unknown) => JSON.stringify(value);
function ordered(value: any): any {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((name) => [name, ordered(value[name])]));
  return value;
}
export function endpointStateKey(state: Game) {
  const { log: _log, steps: _steps, ...rules } = state;
  return key(ordered(rules));
}
const rootKey = (root: Action) => key(encodeAction(root));
const encodedPath = (path: Action[]) => path.map(encodeAction);
const decodedPath = (path: number[][]) => path.map((action) => decodeAction(new Reader(new Float64Array(action))));
type ReplayEndpoint = { state: Game; chance: boolean; firstReveal: number };
export function replayEndpoint(core: NativeCore, start: Game, path: Action[], cache = new Map<string, ReplayEndpoint>()): ReplayEndpoint {
  let state = start, chance = false, firstReveal = -1, prefix = "";
  for (const [step, action] of path.entries()) {
    prefix += key(action) + "\n";
    const found = cache.get(prefix);
    if (found) { ({ state, chance, firstReveal } = found); continue; }
    const next = core.advance(state, action); // C++ op1 independently rejects illegal moves.
    const reveal = next.rng !== state.rng || next.decks.some((deck, i) => deck.length !== state.decks[i].length);
    if (reveal && !chance) firstReveal = step;
    chance ||= reveal; state = next; cache.set(prefix, { state, chance, firstReveal });
  }
  return { state, chance, firstReveal };
}
export function verifyMergeWitness(core: NativeCore, start: Game, root: Action,
  retained: Action[], dropped: Action[], cache = new Map<string, ReplayEndpoint>()) {
  assert.ok(retained.length && dropped.length);
  assert.deepEqual(retained[0], root); assert.deepEqual(dropped[0], root);
  const a = replayEndpoint(core, start, retained, cache), b = replayEndpoint(core, start, dropped, cache);
  assert.equal(a.chance, false); assert.equal(b.chance, false);
  assert.equal(a.state.phase, "over"); assert.equal(b.state.phase, "over");
  assert.equal(endpointStateKey(a.state), endpointStateKey(b.state), "Mismerge: actual complete C++ endpoint fields differ");
  assert.deepEqual(core.scores(a.state), core.scores(b.state));
}

function publicReply(reply: PolicyReply) {
  return { stateHash: reply.stateHash, stateFeatures: reply.stateFeatures, chosenIndex: reply.chosenIndex,
    legalRootCount: reply.legalRootCount, representedRootCount: reply.representedRootCount,
    candidates: reply.candidates.map(({ boundary, prefix, logit, probability, actionFeatures }) => ({ boundary, prefix, logit, probability, actionFeatures })) };
}
function inspectReply(core: NativeCore, start: Game, reply: PolicyReply) {
  const legal = new Set(core.actions(start).map(rootKey)), generated = new Set(reply.candidates.map((candidate) => rootKey(candidate.prefix[0])));
  assert.deepEqual(generated, legal); assert.equal(reply.legalRootCount, legal.size); assert.equal(reply.representedRootCount, legal.size);
  const cache = new Map<string, ReplayEndpoint>(), groups = new Map<string, any>();
  let complete = 0, chance = 0, partial = 0, terminalMass = 0, weightedMargin = 0;
  const candidates = reply.candidates.map((candidate, index) => {
    const endpoint = replayEndpoint(core, start, candidate.prefix, cache);
    if (candidate.boundary === 2) {
      chance++; assert.equal(endpoint.chance, true); assert.equal(endpoint.firstReveal, candidate.prefix.length - 1);
      return { index, boundary: 2, prefix: candidate.prefix, logit: candidate.logit, probability: candidate.probability };
    }
    if (candidate.boundary === 0) { partial++; return { index, boundary: 0, prefix: candidate.prefix, logit: candidate.logit, probability: candidate.probability }; }
    complete++; assert.equal(endpoint.chance, false); assert.equal(endpoint.state.phase, "over");
    const canonical = endpointStateKey(endpoint.state), root = rootKey(candidate.prefix[0]), combined = root + "\n" + canonical;
    const score7 = core.scores(endpoint.state), totals = score7.map((row) => row.reduce((sum, value) => sum + value, 0));
    const margin = totals[start.actor] - totals[1 - start.actor];
    const group = groups.get(combined) ?? { root, canonical, endpointSha256: sha(canonical), indices: [], prefixes: [], probability: 0, score7, margin };
    group.indices.push(index); group.prefixes.push(candidate.prefix); group.probability += candidate.probability; groups.set(combined, group);
    terminalMass += candidate.probability; weightedMargin += candidate.probability * margin;
    return { index, boundary: 1, prefix: candidate.prefix, logit: candidate.logit, probability: candidate.probability,
      endpointSha256: sha(canonical), score7, margin };
  });
  const scoreClasses = new Map<string, number>();
  for (const group of groups.values()) {
    const scoreClass = group.root + "\n" + key(group.score7);
    scoreClasses.set(scoreClass, (scoreClasses.get(scoreClass) ?? 0) + 1);
  }
  return { groups, candidates, summary: { candidates: reply.candidates.length, legalRoots: legal.size, complete, chance, partial,
    uniqueEndpointsWithinRoot: groups.size, duplicateCompletePrefixes: complete - groups.size,
    duplicateEndpointGroups: [...groups.values()].filter((group) => group.indices.length > 1).length,
    sameScoreDifferentEndpointGroups: [...scoreClasses.values()].filter((count) => count > 1).length,
    terminalMass, bestMargin: groups.size ? Math.max(...[...groups.values()].map((group) => group.margin)) : null,
    terminalConditionalExpectedMargin: terminalMass ? weightedMargin / terminalMass : null,
    terminalConditionalExpectedRegretOwnBest: terminalMass ? Math.max(...[...groups.values()].map((group) => group.margin)) - weightedMargin / terminalMass : null } };
}

function buildWitness(sourcePath: string, output: string) {
  let source = readFileSync(sourcePath, "utf8");
  const clock = `extern "C" double wc_now() {\n  return std::chrono::duration<double, std::milli>(\n             std::chrono::steady_clock::now().time_since_epoch())\n      .count();\n}`;
  assert.equal(source.split(clock).length, 2, "Unexpected frozen native clock definition");
  source = source.replace(clock, 'extern "C" double wc_now() { return 0; }');
  writeFileSync(resolve(output, "witness-policy-source.cpp"), source);
  const harness = String.raw`#define WC_POLICY_ENDPOINT_WITNESS
#define main whitecastle_cli_main
#include "witness-policy-source.cpp"
#undef main
void emitAction(const Action&a){std::cout<<'['<<a.t<<','<<a.a<<','<<a.b<<','<<a.c<<','<<a.d<<']';}
void emitPath(const vector<Action>&path){std::cout<<'[';bool first=true;for(const auto&a:path){if(!first)std::cout<<',';first=false;emitAction(a);}std::cout<<']';}
int main(){int length;while(std::cin>>length){if(length<0||length>CAP)return 2;for(int i=0;i<length;++i)std::cin>>input[i];reset_policy_core();int n=run(9,length,1);if(n<0)return 3;
std::cout<<"{\"paths\":[";int count=int(output[12]),at=15+2*int(output[14]);for(int c=0;c<count;++c){if(c)std::cout<<',';int boundary=int(output[at++]);at+=2;int len=int(output[at++]);std::cout<<'['<<boundary<<",[";for(int p=0;p<len;++p){if(p)std::cout<<',';std::cout<<'[';for(int f=0;f<5;++f){if(f)std::cout<<',';std::cout<<int(output[at++]);}std::cout<<']';}std::cout<<"]]";int nnz=int(output[at++]);at+=2*nnz;}std::cout<<"],\"mergeCount\":"<<policyEndpointMergeCount<<",\"overflow\":"<<policyEndpointMergeOverflowCount<<",\"witnesses\":[";
bool first=true;for(const auto&w:policyEndpointMergeWitnesses){if(!first)std::cout<<',';first=false;std::cout<<"{\"root\":";emitAction(w.root);std::cout<<",\"retained\":";emitPath(w.retained);std::cout<<",\"dropped\":";emitPath(w.dropped);std::cout<<",\"boundaries\":["<<w.retainedBoundary<<','<<w.droppedBoundary<<"]}";}std::cout<<"]}"<<'\n';}return 0;}
`;
  const harnessPath = resolve(output, "witness-harness.cpp"), target = resolve(output, "witness-native"); writeFileSync(harnessPath, harness);
  const flags = ["-std=c++20", "-O2", "-ffp-contract=off", "-Wall", "-Wextra", "-Wpedantic", "-Werror"];
  if (process.platform === "darwin") {
    const sdk = spawnSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }); assert.equal(sdk.status, 0);
    const headers = resolve(sdk.stdout.trim(), "usr/include/c++/v1"); if (existsSync(headers)) flags.push("-isystem", headers);
  }
  const compiled = spawnSync(process.env.CXX ?? "c++", [...flags, harnessPath, "-o", target], { encoding: "utf8" });
  assert.equal(compiled.status, 0, compiled.stderr); return target;
}

export async function checkPolicyEndpointDedup(args = process.argv.slice(2)) {
  const [fixtureText, oldText, newText, outputText] = args;
  assert.ok(fixtureText && oldText && newText && outputText,
    "Usage: check-policy-endpoint-dedup.ts FIXTURES.json PREFIX_CORE.wasm ENDPOINT_CORE.wasm OUTPUT_DIR [--legacy=GEN3.wasm] [--witness-source=policy-source.cpp]");
  const fixturePath = resolve(fixtureText), fixtureRoot = dirname(fixturePath), fixture = read(fixturePath), output = resolve(outputText);
  mkdirSync(output, { recursive: true }); mkdirSync(resolve(output, "states"), { recursive: true });
  assert.ok(!existsSync(resolve(output, "report.json")), "Refuse to overwrite completed endpoint verification");
  const option = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const oldBytes = readFileSync(resolve(oldText)), newBytes = readFileSync(resolve(newText));
  const oldBuild = read(resolve(dirname(resolve(oldText)), "wasm-build.json")), newBuild = read(resolve(dirname(resolve(newText)), "wasm-build.json"));
  assert.equal(oldBuild.policyModelSha256, newBuild.policyModelSha256);
  const legacyPath = resolve(option("legacy") ?? "outputs/policy-interaction-20261105/checkpoints/generation-0003/after.wasm");
  const legacyBytes = readFileSync(legacyPath), legacyBuild = read(resolve(dirname(legacyPath), "wasm-build.json"));
  assert.equal(oldBuild.policyModelSha256, legacyBuild.policyModelSha256);
  const oldCore = await instantiateCore(oldBytes, () => 0), newCore = await instantiateCore(newBytes, () => 0), legacyCore = await instantiateCore(legacyBytes, () => 0);
  const refereeBytes = readFileSync(resolve(fixtureRoot, fixture.refereeCore.path)); assert.equal(sha(refereeBytes), fixture.refereeCore.sha256);
  const referee = await instantiateCore(refereeBytes, () => 0);
  const starts: { scenario: any; state: Game; oldPaths: any; newPaths: any }[] = [], rows: any[] = [];
  let commonEndpointCount = 0, lostEndpointCount = 0, addedEndpointCount = 0;
  for (const scenario of fixture.scenarios) {
    const replayBytes = readFileSync(resolve(fixtureRoot, scenario.replay)); assert.equal(sha(replayBytes), scenario.replaySha256);
    const save: Save = JSON.parse(replayBytes.toString()); let state = newGame(save.config);
    for (const action of save.actions.slice(0, scenario.step)) state = referee.advance(state, action);
    const sampling = { ...probeSampling, salt: scenario.seed };
    const oldReply = policyCandidates(oldCore, state, sampling), newReply = policyCandidates(newCore, state, sampling);
    const legacyReply = policyCandidates(legacyCore, state, sampling);
    assert.deepEqual(publicReply(oldReply), publicReply(legacyReply), "Disabled candidate-policy switch changed frozen legacy output");
    assert.deepEqual(oldReply.stateFeatures, newReply.stateFeatures);
    for (const mutation of ["rng", "deck-order"] as const) {
      const shadow = structuredClone(state);
      if (mutation === "rng") shadow.rng = ((state.rng ^ 0x65a4b39d) >>> 0) || 1;
      else shadow.decks = shadow.decks.map((deck) => [...deck].reverse());
      assert.deepEqual(publicReply(policyCandidates(oldCore, shadow, sampling)), publicReply(oldReply), `prefix-v1 leaked real ${mutation}`);
      assert.deepEqual(publicReply(policyCandidates(newCore, shadow, sampling)), publicReply(newReply), `endpoint policy leaked real ${mutation}`);
    }
    const before = inspectReply(referee, state, oldReply), after = inspectReply(referee, state, newReply);
    const commonBestMargin = Math.max(before.summary.bestMargin ?? -Infinity, after.summary.bestMargin ?? -Infinity);
    const common = [...before.groups.keys()].filter((endpoint) => after.groups.has(endpoint));
    const lost = [...before.groups.keys()].filter((endpoint) => !after.groups.has(endpoint));
    const added = [...after.groups.keys()].filter((endpoint) => !before.groups.has(endpoint));
    commonEndpointCount += common.length; lostEndpointCount += lost.length; addedEndpointCount += added.length;
    if (!(state.config.confirmRewardsAfterStep !== undefined && state.config.confirmRewardsAfterStep >= 0)) {
      assert.equal(after.summary.duplicateCompletePrefixes, 0, "New policy retained duplicate actual endpoint within a root");
    }
    const record = { seed: scenario.seed, split: scenario.split, replay: scenario.replay, replaySha256: scenario.replaySha256, step: scenario.step,
      before: { ...before.summary, terminalConditionalExpectedRegretCommonBest: before.summary.terminalMass ? commonBestMargin - before.summary.terminalConditionalExpectedMargin! : null },
      after: { ...after.summary, terminalConditionalExpectedRegretCommonBest: after.summary.terminalMass ? commonBestMargin - after.summary.terminalConditionalExpectedMargin! : null },
      commonBestMargin: Number.isFinite(commonBestMargin) ? commonBestMargin : null,
      endpointSets: { common: common.length, lost: lost.length, added: added.length },
      lostWitnesses: lost.map((endpoint) => { const group = before.groups.get(endpoint); return { root: group.root, prefix: group.prefixes[0], endpointSha256: group.endpointSha256, score7: group.score7 }; }),
      addedWitnesses: added.map((endpoint) => { const group = after.groups.get(endpoint); return { root: group.root, prefix: group.prefixes[0], endpointSha256: group.endpointSha256, score7: group.score7 }; }) };
    writeFileSync(resolve(output, "states", `state-${scenario.seed}.json.gz`), gzipSync(JSON.stringify({ ...record,
      stateFeatures: oldReply.stateFeatures, oldCandidates: before.candidates, newCandidates: after.candidates }), { level: 1 }));
    rows.push(record); starts.push({ scenario, state,
      oldPaths: oldReply.candidates.map((candidate) => [candidate.boundary, encodedPath(candidate.prefix)]),
      newPaths: newReply.candidates.map((candidate) => [candidate.boundary, encodedPath(candidate.prefix)]) });
    console.log(JSON.stringify({ seed: scenario.seed, done: rows.length, oldDuplicates: before.summary.duplicateCompletePrefixes,
      newDuplicates: after.summary.duplicateCompletePrefixes, common: common.length, lost: lost.length, added: added.length }));
  }
  let witnessResult: any = { available: false, limitation: "Output endpoint sets alone cannot distinguish incorrect merges from capacity replacements." };
  if (option("witness-source")) {
    const sourcePath = resolve(option("witness-source")!); assert.equal(sha(readFileSync(sourcePath)), newBuild.sourceSha256);
    const binary = buildWitness(sourcePath, output), lines = starts.map(({ state, scenario }) => {
      const input = new Codec(state).encode(); input.push(probeSampling.width, probeSampling.count, probeSampling.maxNodes,
        probeSampling.totalMacroBudgetMs, scenario.seed, probeSampling.temperature, probeSampling.unitRandom);
      return input.length + " " + input.join(" ");
    });
    writeFileSync(resolve(output, "witness-inputs.txt"), lines.join("\n") + "\n");
    const nativeOutputPath = resolve(output, "merge-witnesses.jsonl"), descriptor = openSync(nativeOutputPath, "w");
    const run = spawnSync(binary, [], { input: lines.join("\n") + "\n", encoding: "utf8", stdio: ["pipe", descriptor, "pipe"], maxBuffer: 8 * 1024 * 1024 }); closeSync(descriptor);
    assert.equal(run.status, 0, run.stderr);
    const nativeRows = readFileSync(nativeOutputPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(nativeRows.length, starts.length); let checked = 0, mergeCount = 0, overflow = 0;
    for (const [i, native] of nativeRows.entries()) {
      const { state, newPaths, scenario } = starts[i];
      assert.ok(key(native.paths) === key(newPaths), `Native witness candidate paths differ from actual Wasm at seed ${scenario.seed}`);
      const cache = new Map<string, ReplayEndpoint>();
      for (const witness of native.witnesses) {
        assert.deepEqual(witness.boundaries, [1, 1]);
        verifyMergeWitness(referee, state, decodedPath([witness.root])[0], decodedPath(witness.retained), decodedPath(witness.dropped), cache); checked++;
      }
      rows[i].mergeWitnesses = native.witnesses.length;
      assert.equal(native.mergeCount, native.witnesses.length + native.overflow);
      mergeCount += native.mergeCount; overflow += native.overflow;
      console.log(JSON.stringify({ witnessSeed: scenario.seed, checked: native.witnesses.length }));
    }
    witnessResult = { available: true, nativeFinalCandidatePathsMatchedWasm: true, checked, mergeCount, overflow,
      everyObservedMergeChecked: overflow === 0, exactStructuredEndpointEquality: true,
      sourceSha256: newBuild.sourceSha256, testInstrumentation: "WC_POLICY_ENDPOINT_WITNESS only; native clock returns zero; production op9 ABI unchanged" };
  }
  const sum = (name: "before" | "after", field: string) => rows.reduce((n, row) => n + (row[name][field] ?? 0), 0);
  const conditionalFields = ["terminalMass", "terminalConditionalExpectedMargin", "terminalConditionalExpectedRegretOwnBest", "terminalConditionalExpectedRegretCommonBest"];
  const conditionalMean = (side: "before" | "after", field: string) => {
    const values = rows.map((row) => row[side][field]).filter((value) => typeof value === "number");
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  };
  const coreSnapshots = resolve(output, "cores"); mkdirSync(coreSnapshots, { recursive: true });
  const oldSnapshot = resolve(coreSnapshots, "prefix-v1.wasm"), newSnapshot = resolve(coreSnapshots, "root-deterministic-endpoint-v1.wasm"), legacySnapshot = resolve(coreSnapshots, "frozen-generation-0003.wasm");
  writeFileSync(oldSnapshot, oldBytes); writeFileSync(newSnapshot, newBytes); writeFileSync(legacySnapshot, legacyBytes);
  writeFileSync(resolve(coreSnapshots, "prefix-build.json"), JSON.stringify(oldBuild, null, 2) + "\n");
  writeFileSync(resolve(coreSnapshots, "endpoint-build.json"), JSON.stringify(newBuild, null, 2) + "\n");
  const report = { passed: true, scope: "Fixed-position candidate mechanism audit; no playing-strength comparison",
    fixtureSha256: sha(readFileSync(fixturePath)), frozenPolicyModelSha256: oldBuild.policyModelSha256,
    cores: { old: { path: oldSnapshot, originalPath: resolve(oldText), sha256: sha(oldBytes), manifest: oldBuild }, new: { path: newSnapshot, originalPath: resolve(newText), sha256: sha(newBytes), manifest: newBuild }, legacy: { path: legacySnapshot, originalPath: legacyPath, sha256: sha(legacyBytes) } },
    sampling: { ...probeSampling, salt: "seed", clock: "constant zero" }, positions: rows.length,
    legacySwitchDisabledMatchesFrozenGen3: true, hiddenRngAndDeckPermutationChecks: rows.length * 4,
    equality: "Exact sorted structured Game equality after removing only log/steps; no hash used for equivalence; root actions compared by all five ABI fields",
    before: { candidates: sum("before", "candidates"), complete: sum("before", "complete"), uniqueEndpointsWithinRoot: sum("before", "uniqueEndpointsWithinRoot"), duplicateCompletePrefixes: sum("before", "duplicateCompletePrefixes"), legalRoots: sum("before", "legalRoots"), sameScoreDifferentEndpointGroups: sum("before", "sameScoreDifferentEndpointGroups") },
    after: { candidates: sum("after", "candidates"), complete: sum("after", "complete"), uniqueEndpointsWithinRoot: sum("after", "uniqueEndpointsWithinRoot"), duplicateCompletePrefixes: sum("after", "duplicateCompletePrefixes"), legalRoots: sum("after", "legalRoots"), sameScoreDifferentEndpointGroups: sum("after", "sameScoreDifferentEndpointGroups") },
    endpointSets: { common: commonEndpointCount, lost: lostEndpointCount, added: addedEndpointCount,
      caveat: "Fixed per-root/global caps and ties can replace old unique endpoints; differences alone are not playing strength or proof of mismerge." },
    conditionalTerminalDiagnostics: { aggregation: "Equal-position means, conditioned separately within each position on exact-terminal candidate probability mass",
      before: Object.fromEntries(conditionalFields.map((field) => [field, conditionalMean("before", field)])),
      after: Object.fromEntries(conditionalFields.map((field) => [field, conditionalMean("after", field)])),
      caveat: "Unlabelled chance/partial candidates are excluded from the condition, never assigned zero; common best is the actual best margin in the union of both labelled candidate sets." },
    mergeWitnesses: witnessResult, sourceScores: { report: resolve(fixtureRoot, fixture.sourceScores.report), csv: resolve(fixtureRoot, fixture.sourceScores.csv) },
    terminalScoresUse: "Diagnostic only, evaluated after candidate generation; never used by this checker to select a merge representative. Expected margins/regrets are conditional on probability mass of actual Over, chance-free candidates; no missing-label chance/partial candidate is assigned zero. Common best is best actual margin in the union of both candidate sets.", rows };
  writeFileSync(resolve(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  writeFileSync(resolve(output, "index.html"), '<!doctype html><meta charset="utf-8"><title>Endpoint 去重机制核验</title><style>body{font:16px/1.7 system-ui;max-width:1050px;margin:35px auto}table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #ddd}</style><h1>Endpoint 去重机制核验</h1><p>相同gen3权重、固定110局面与生成工作量。通过实际C++重放比较完整状态字段，不依赖hash相等。分差仅诊断，候选变化不代表棋力变化。</p><p><a href="report.json">全部机制结果、构建与逐局面记录</a></p><table><tr><th>策略</th><th>完整前缀</th><th>根内不同终点</th><th>重复前缀</th></tr><tr><td>prefix-v1</td><td>'+report.before.complete+'</td><td>'+report.before.uniqueEndpointsWithinRoot+'</td><td>'+report.before.duplicateCompletePrefixes+'</td></tr><tr><td>root-deterministic-endpoint-v1</td><td>'+report.after.complete+'</td><td>'+report.after.uniqueEndpointsWithinRoot+'</td><td>'+report.after.duplicateCompletePrefixes+'</td></tr></table>');
  console.log(JSON.stringify({ output, positions: rows.length, before: report.before, after: report.after, endpointSets: report.endpointSets, mergeWitnesses: witnessResult })); return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await checkPolicyEndpointDedup();
