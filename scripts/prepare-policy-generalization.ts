// Expand the exact-terminal diagnostic without changing any frozen training runtime.
// TS prepares openings and files; C++ alone supplies moves, transitions and scores.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import type { NativeCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "../src/game/engine.ts";
import type { Action, Game, Save } from "../src/game/types.ts";
import { policyCandidates } from "./policy-selfplay.ts";
import { probeSampling, terminalCandidate } from "./prepare-policy-learning-probe.ts";
import type { ProbeScenario } from "./prepare-policy-learning-probe.ts";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const key = (value: unknown) => JSON.stringify(value);
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const scoreLabels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"];
type Split = "train" | "validation" | "ood";
type Source = { seed: number; sourceType: "historical" | "new-policy-ood"; archive: string;
  replay: string; replaySha256: string; record: string; recordSha256: string; originalRecord: string;
  scores: number[]; components: number[][]; inputCoreSha256: string; inputPolicyModelSha256: string };
type Scenario = Omit<ProbeScenario, "split"> & { split: Split; sourceType: Source["sourceType"];
  historicalBase: boolean; labelAvailable: boolean; distinctMargins: number;
  rootCoverage: { root: Action; generatedPrefixes: { prefix: Action[]; boundary: number }[];
    terminalCandidateIndices: number[] }[] };

function filesBySeed(archive: string, onlySeeds?: Set<number>): Source[] {
  const result: Source[] = [];
  for (const generation of readdirSync(resolve(archive, "selfplay")).filter((name) => /^generation-\d+$/.test(name)).sort()) {
    const folder = resolve(archive, "selfplay", generation), games = resolve(folder, "games");
    for (const name of readdirSync(games).filter((entry) => /^game-\d+\.json$/.test(entry))) {
      const gamePath = resolve(games, name), gameBytes = readFileSync(gamePath), game = JSON.parse(gameBytes.toString());
      if (onlySeeds && !onlySeeds.has(game.seed)) continue;
      const replayPath = resolve(folder, "replays", name), replayBytes = readFileSync(replayPath);
      assert.equal(sha256(replayBytes), game.replaySha256);
      const save: Save = JSON.parse(replayBytes.toString());
      assert.equal(save.config.seed, game.seed); assert.equal(save.rulesVersion, 2);
      result.push({ seed: game.seed, sourceType: onlySeeds ? "new-policy-ood" : "historical", archive,
        replay: replayPath, replaySha256: game.replaySha256, record: gamePath, recordSha256: sha256(gameBytes),
        originalRecord: gamePath, scores: game.scores, components: game.componentScores,
        inputCoreSha256: game.coreSha256, inputPolicyModelSha256: game.policyModelSha256 });
    }
  }
  return result.sort((a, b) => a.seed - b.seed);
}

function scenarioFromCpp(core: NativeCore, referee: NativeCore, state: Game, source: Source,
  output: string, split: Split, historicalBase: boolean): Scenario {
  const reply = policyCandidates(core, state, { ...probeSampling, salt: source.seed });
  const roots = core.actions(state), rootKeys = new Set(roots.map(key));
  const generatedKeys = new Set(reply.candidates.map((candidate) => key(candidate.prefix[0])));
  assert.deepEqual(generatedKeys, rootKeys, "C++ candidate generator dropped a legal first-action class");
  assert.equal(reply.legalRootCount, roots.length); assert.equal(reply.representedRootCount, roots.length);
  const candidates: ProbeScenario["candidates"] = [], discarded = { partial: 0, reveal: 0, nonterminal: 0 };
  const generatedCache = new Map<string, Game | undefined>(), refereeCache = new Map<string, Game | undefined>();
  for (const candidate of reply.candidates) {
    if (candidate.boundary === 0) { discarded.partial++; continue; }
    if (candidate.boundary === 2) { discarded.reveal++; continue; }
    const score7 = terminalCandidate(core, state, candidate.prefix, generatedCache);
    if (!score7) { discarded.nonterminal++; continue; }
    assert.deepEqual(terminalCandidate(referee, state, candidate.prefix, refereeCache), score7,
      "Terminal candidate differs from unchanged production C++ rules");
    const scoreTotals = score7.map((row) => row.reduce((sum, value) => sum + value, 0));
    candidates.push({ boundary: 1, prefix: candidate.prefix, actionFeatures: candidate.actionFeatures,
      score7, scoreTotals, margin: scoreTotals[state.actor] - scoreTotals[1 - state.actor] });
  }
  // Keep every preassigned source position, including ties or no available exact
  // label, so labels cannot select train/validation/OOD membership.
  return { id: `${split}-${source.seed}`, seed: source.seed, split, actor: state.actor,
    sourceType: source.sourceType, historicalBase, replay: relative(output, source.replay),
    replaySha256: source.replaySha256, step: state.steps, stateHash: reply.stateHash,
    stateFeatures: reply.stateFeatures, candidates, bestMargin: candidates.length ? Math.max(...candidates.map((candidate) => candidate.margin)) : 0,
    legalRootCount: roots.length, representedRootCount: roots.length,
    terminalCandidateRootCount: new Set(candidates.map((candidate) => key(candidate.prefix[0]))).size,
    sourceCandidateCount: reply.candidates.length, discarded,
    candidatePrefixSha256: sha256(key(candidates.map((candidate) => candidate.prefix))),
    labelAvailable: candidates.length > 0, distinctMargins: new Set(candidates.map((candidate) => candidate.margin)).size,
    rootCoverage: roots.map((root) => ({ root,
      generatedPrefixes: reply.candidates.filter((candidate) => key(candidate.prefix[0]) === key(root))
        .map((candidate) => ({ prefix: candidate.prefix, boundary: candidate.boundary })),
      terminalCandidateIndices: candidates.flatMap((candidate, i) => key(candidate.prefix[0]) === key(root) ? [i] : []),
    })),
  };
}

export async function preparePolicyGeneralization(args = process.argv.slice(2)) {
  const [historicalText, freshText, previousText, outputText] = args;
  assert.ok(historicalText && freshText && previousText && outputText,
    "Usage: prepare-policy-generalization.ts HISTORICAL_RUN FRESH_RUN PREVIOUS_FIXTURES.json OUTPUT_DIRECTORY");
  const historical = resolve(historicalText), fresh = resolve(freshText), previousPath = resolve(previousText), output = resolve(outputText);
  mkdirSync(output, { recursive: true }); mkdirSync(resolve(output, "replays"), { recursive: true });
  mkdirSync(resolve(output, "source-records"), { recursive: true });
  assert.ok(!readdirSync(output).includes("fixtures.json"), "Refuse to overwrite a completed diagnostic fixture");
  const priorBytes = readFileSync(previousPath), prior = JSON.parse(priorBytes.toString());
  const previousBase: ProbeScenario[] = prior.scenarios.filter((scenario: ProbeScenario) => !scenario.statePatch);
  const oldTrain = previousBase.filter((scenario) => scenario.split === "train").map((scenario) => scenario.seed);
  const oldValidation = previousBase.filter((scenario) => scenario.split === "validation").map((scenario) => scenario.seed);
  assert.equal(oldTrain.length, 24); assert.equal(oldValidation.length, 12);
  const priorBySeed = new Map<number, ProbeScenario>(previousBase.map((scenario) => [scenario.seed, scenario]));
  const generatorPath = resolve(dirname(previousPath), prior.generatorCore.path), generatorBytes = readFileSync(generatorPath);
  assert.equal(sha256(generatorBytes), prior.generatorCore.sha256);
  const refereePath = resolve(dirname(previousPath), prior.refereeCore.path), refereeBytes = readFileSync(refereePath);
  assert.equal(sha256(refereeBytes), prior.refereeCore.sha256);
  const core = await instantiateCore(generatorBytes, () => 0), referee = await instantiateCore(refereeBytes, () => 0);
  const freshConfig = readJson(resolve(fresh, "config.json"));
  const frozenRuntime = freshConfig.runtime.files as Record<string, string>;
  for (const [file, hash] of Object.entries(frozenRuntime)) assert.equal(sha256(readFileSync(resolve(file))), hash,
    `Frozen training runtime differs before diagnostic: ${file}`);
  const freshSeeds = new Set(Array.from({ length: 10 }, (_, i) => 4600000 + i));
  const historicalSources = filesBySeed(historical), freshSources = filesBySeed(fresh, freshSeeds);
  assert.equal(historicalSources.length, 100); assert.equal(freshSources.length, 10);
  assert.deepEqual(freshSources.map((source) => source.seed), [...freshSeeds]);
  const sourcePlan = [...historicalSources, ...freshSources].map((source) => ({ ...source,
    split: (source.sourceType === "new-policy-ood" ? "ood" : source.seed % 3 === 2 ? "validation" : "train") as Split,
    historicalBase: priorBySeed.has(source.seed),
  }));
  const scenarios: Scenario[] = [], sourceRecords: any[] = [];
  let transitions = 0, historicalBaseMatched = 0;
  const scoreRows = [["来源", "种子", "分组", "席位", ...scoreLabels, "总分", "重放"].join(",")];
  for (const source of sourcePlan) {
    const replayBytes = readFileSync(source.replay), save: Save = JSON.parse(replayBytes.toString());
    let state = newGame(save.config), lastTurn: { state: Game; step: number } | undefined;
    for (const [step, action] of save.actions.entries()) {
      if (state.phase === "turn" && state.round === 3 && state.turn === 5) lastTurn = { state, step };
      const next = referee.advance(state, action);
      assert.deepEqual(core.advance(state, action), next, "Fixed generator core changed a source C++ rule transition");
      state = next; transitions++;
    }
    assert.equal(state.phase, "over"); assert.deepEqual(referee.scores(state), source.components);
    assert.deepEqual(source.components.map((row) => row.reduce((sum, value) => sum + value, 0)), source.scores);
    assert.ok(lastTurn);
    const savedReplay = resolve(output, "replays", `${source.sourceType}-${source.seed}.json`);
    const savedRecord = resolve(output, "source-records", `${source.sourceType}-${source.seed}.json`);
    writeFileSync(savedReplay, replayBytes); writeFileSync(savedRecord, readFileSync(source.record));
    const scenario = scenarioFromCpp(core, referee, lastTurn.state, { ...source, replay: savedReplay }, output, source.split, source.historicalBase);
    scenario.step = lastTurn.step;
    if (source.historicalBase) {
      const previous = priorBySeed.get(source.seed)!;
      const { sourceType: _a, historicalBase: _b, labelAvailable: _c, distinctMargins: _d, rootCoverage: _e, ...compatible } = scenario;
      assert.deepEqual({ ...compatible, replay: previous.replay }, previous,
        "An original train/validation fixture changed despite the fixed generator");
      historicalBaseMatched++;
    }
    scenarios.push(scenario);
    sourceRecords.push({ ...source, archive: relative(output, source.archive),
      replay: relative(output, savedReplay), record: relative(output, savedRecord),
      originalRecord: relative(output, source.originalRecord), actions: save.actions.length,
      lastTurnStep: lastTurn.step, sourceGameOverChecked: true });
    for (let player = 0; player < 2; player++) scoreRows.push([source.sourceType, source.seed, source.split, player,
      ...source.components[player], source.scores[player], relative(output, savedReplay)].join(","));
    console.log(JSON.stringify({ seed: source.seed, split: source.split, historicalBase: source.historicalBase,
      terminalCandidates: scenario.candidates.length, legalRoots: scenario.legalRootCount,
      terminalLabelRoots: scenario.terminalCandidateRootCount, progress: scenarios.length, total: sourcePlan.length }));
  }
  assert.equal(historicalBaseMatched, 36);
  const splitSeeds = Object.fromEntries((["train", "validation", "ood"] as const)
    .map((split) => [split, scenarios.filter((scenario) => scenario.split === split).map((scenario) => scenario.seed)]));
  assert.equal(new Set(Object.values(splitSeeds).flat()).size, scenarios.length);
  assert.deepEqual([splitSeeds.train.length, splitSeeds.validation.length, splitSeeds.ood.length], [67, 33, 10]);
  for (const [file, hash] of Object.entries(frozenRuntime)) assert.equal(sha256(readFileSync(resolve(file))), hash,
    `Frozen training runtime changed during diagnostic: ${file}`);
  writeFileSync(resolve(output, "generator.wasm"), generatorBytes); writeFileSync(resolve(output, "referee.wasm"), refereeBytes);
  const result = { schemaVersion: 1, purpose: "Expanded fixed exact-terminal policy generalization diagnostic; no playing-strength claim",
    rulesOwner: "C++", terminalLabel: "Actual C++ Over score: actor total minus opponent total; no rollout/value labels",
    generatorCore: { path: "generator.wasm", sha256: sha256(generatorBytes) },
    refereeCore: { path: "referee.wasm", sha256: sha256(refereeBytes) }, generatorScriptSha256: sha256(readFileSync(new URL(import.meta.url))),
    previousFixture: { path: relative(output, previousPath), sha256: sha256(priorBytes), baseScenariosMatchedExactly: historicalBaseMatched },
    frozenRuntime, frozenRuntimeUnchanged: true, scoreLabels,
    sampling: { ...probeSampling, salt: "source seed", clock: "constant zero (fixed-work diagnostic)" },
    selection: { fixedBeforeLabels: true, noCounterfactualStates: true, sourcePosition: "Last dice turn in each source replay, round 3 turn 5",
      splitRule: "Historical seed % 3 === 2 -> validation; otherwise train. Fresh 4600000–4600009 -> OOD, never training or epoch selection.",
      splitSeeds, originalTrainingSeeds: oldTrain, originalValidationSeeds: oldValidation,
      expandedHistoricalSeeds: historicalSources.filter((source) => !priorBySeed.has(source.seed)).map((source) => source.seed),
      oodUse: "Final held-out generalization reporting only; no parameter, epoch or model selection",
      candidateLabelFilter: "Keep every preassigned source state; label only chance-free complete chains reaching actual Over. Ties are retained.",
      legalRootCoverage: "All legal first actions have at least one generated prefix; exact terminal-labelled root coverage is reported separately, since reveals/partial paths cannot receive exact labels." },
    sourceScores: { csv: "all-game-scores.csv", report: "index.html", games: sourceRecords.length },
    checkedSourceTransitions: transitions, sources: sourceRecords, scenarios, contextPairs: [] };
  const outputPath = resolve(output, "fixtures.json");
  writeFileSync(outputPath, JSON.stringify(result) + "\n"); writeFileSync(resolve(output, "all-game-scores.csv"), scoreRows.join("\n") + "\n");
  const rows = sourceRecords.map((source) => `<tr><td>${source.sourceType}</td><td>${source.seed}</td><td>${source.split}</td>` +
    source.components.map((scores: number[], player: number) => `<td>${scores.join(" / ")}</td><td>${source.scores[player]}</td>`).join("") +
    `<td><a href="${source.replay}">重放</a></td></tr>`).join("");
  writeFileSync(resolve(output, "index.html"), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>固定终局候选扩展</title><style>body{font:15px/1.7 system-ui;max-width:1450px;margin:30px auto;padding:20px}table{border-collapse:collapse;width:100%}th,td{padding:7px;border-bottom:1px solid #ddd;text-align:right}td:first-child{text-align:left}</style><h1>固定终局候选扩展</h1><p>原100局末手按预先种子规则分为67训练、33验证；新策略首10局仅作独立OOD报告，不参与训练或选择轮数。未增加反事实资源状态。所有保留标签来自C++无随机揭示完整链的实际终局；生成首动作全覆盖与终局标签覆盖分开记录。</p><p><a href="fixtures.json">固定候选与来源</a> · <a href="all-game-scores.csv">全部110局双方七项计分CSV</a></p><p>每个计分单元顺序：' + scoreLabels.join(" / ") + '</p><table><tr><th>来源</th><th>种子</th><th>分组</th><th>P0七项计分</th><th>P0总分</th><th>P1七项计分</th><th>P1总分</th><th>重放</th></tr>' + rows + '</table></html>');
  const summary = { fixtureSha256: sha256(readFileSync(outputPath)), sourceGames: sourceRecords.length,
    scenarioCounts: Object.fromEntries(Object.entries(splitSeeds).map(([split, seeds]) => [split, seeds.length])),
    terminalCandidateCounts: Object.fromEntries((["train", "validation", "ood"] as const).map((split) => [split,
      scenarios.filter((scenario) => scenario.split === split).reduce((n, scenario) => n + scenario.candidates.length, 0)])),
    labelUnavailable: scenarios.filter((scenario) => !scenario.labelAvailable).map((scenario) => scenario.id),
    allLegalRootsGenerated: true, historicalBaseMatched, checkedSourceTransitions: transitions, frozenRuntimeUnchanged: true };
  writeFileSync(resolve(output, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify({ output: outputPath, ...summary })); return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await preparePolicyGeneralization();
