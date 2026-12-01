// Fixed policy learnability fixtures. TS only prepares openings and replays;
// C++ supplies every candidate, legality check, transition and terminal score.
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
import type { Sparse } from "./policy-selfplay.ts";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const key = (value: unknown) => JSON.stringify(value);
const labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"];
export const probeSampling = Object.freeze({ width: 128, count: 256, maxNodes: 1000000,
  totalMacroBudgetMs: 2000, temperature: 1, unitRandom: .5 });
type Split = "train" | "validation";
type Candidate = { boundary: 1; prefix: Action[]; actionFeatures: Sparse; score7: number[][];
  scoreTotals: number[]; margin: number };
type Source = { seed: number; replay: string; replaySha256: string; step: number };
type PublicPatch = { player: number; resource: "food" | "iron" | "pearl" | "coin" | "seal";
  before: number; after: number };
export type ProbeScenario = Source & { id: string; split: Split; actor: number;
  stateHash: number[]; stateFeatures: Sparse; candidates: Candidate[]; bestMargin: number;
  legalRootCount: number; representedRootCount: number; terminalCandidateRootCount: number;
  sourceCandidateCount: number; discarded: { partial: number; reveal: number; nonterminal: number };
  candidatePrefixSha256: string; statePatch?: PublicPatch };
type ContextPair = { id: string; split: Split; scenarioIds: [string, string];
  candidateIndices: [[number, number], [number, number]]; prefixes: [Action[], Action[]];
  margins: [[number, number], [number, number]]; preferenceDifferences: [number, number];
  singleField?: { player: number; resource: PublicPatch["resource"]; values: [number, number]; difference: number } };

export function samePublicChance(before: Game, after: Game) {
  return before.rng === after.rng && before.decks.every((deck, i) => deck.length === after.decks[i].length);
}
export function terminalCandidate(core: NativeCore, start: Game, prefix: Action[],
  cache?: Map<string, Game | undefined>): Candidate["score7"] | undefined {
  let state = start;
  let prefixKey = "";
  for (const action of prefix) {
    prefixKey += key(action) + "\n";
    if (cache?.has(prefixKey)) {
      const cached = cache.get(prefixKey);
      if (!cached) return undefined;
      state = cached; continue;
    }
    // C++ op1 itself checks legal(s) before advancing; rejected moves throw.
    // Cache shared prefixes only within this one immutable starting state.
    const next = core.advance(state, action);
    if (!samePublicChance(state, next)) { cache?.set(prefixKey, undefined); return undefined; }
    cache?.set(prefixKey, next);
    state = next;
  }
  if (state.phase !== "over") return undefined;
  const score7 = core.scores(state);
  assert.equal(score7.length, 2); score7.forEach((row) => assert.equal(row.length, 7));
  return score7;
}

export function makeProbeScenario(core: NativeCore, state: Game, source: Source,
  split: Split, id: string, statePatch?: PublicPatch): ProbeScenario | undefined {
  // A fixed clock makes this a reproducible fixed-work diagnostic, never a
  // change to the real-time control used for training or playing games.
  const reply = policyCandidates(core, state, { ...probeSampling, salt: state.config.seed });
  const candidates: Candidate[] = [], discarded = { partial: 0, reveal: 0, nonterminal: 0 };
  const terminalCache = new Map<string, Game | undefined>();
  for (const candidate of reply.candidates) {
    if (candidate.boundary === 0) { discarded.partial++; continue; }
    if (candidate.boundary === 2) { discarded.reveal++; continue; }
    const score7 = terminalCandidate(core, state, candidate.prefix, terminalCache);
    if (!score7) { discarded.nonterminal++; continue; }
    const scoreTotals = score7.map((row) => row.reduce((sum, value) => sum + value, 0));
    candidates.push({ boundary: 1, prefix: candidate.prefix, actionFeatures: candidate.actionFeatures,
      score7, scoreTotals, margin: scoreTotals[state.actor] - scoreTotals[1 - state.actor] });
  }
  if (new Set(candidates.map((candidate) => candidate.margin)).size < 2) return undefined;
  assert.equal(reply.legalRootCount, core.actions(state).length);
  assert.equal(reply.representedRootCount, reply.legalRootCount);
  return { ...source, id, split, actor: state.actor, stateHash: reply.stateHash, stateFeatures: reply.stateFeatures,
    candidates, bestMargin: Math.max(...candidates.map((candidate) => candidate.margin)),
    legalRootCount: reply.legalRootCount, representedRootCount: reply.representedRootCount,
    terminalCandidateRootCount: new Set(candidates.map((candidate) => key(candidate.prefix[0]))).size,
    sourceCandidateCount: reply.candidates.length, discarded,
    candidatePrefixSha256: sha256(key(candidates.map((candidate) => candidate.prefix))), ...(statePatch ? { statePatch } : {}) };
}

function contextField(a: ProbeScenario, b: ProbeScenario): ContextPair["singleField"] | undefined {
  if (a.seed !== b.seed || a.replaySha256 !== b.replaySha256 || a.step !== b.step) return undefined;
  const x = a.statePatch, y = b.statePatch, field = x ?? y;
  if (!field || (x && y && (x.player !== y.player || x.resource !== y.resource))) return undefined;
  const values: [number, number] = [x?.after ?? field.before, y?.after ?? field.before];
  const difference = Math.abs(values[1] - values[0]);
  if (difference < 1 || difference > 2) return undefined;
  return { player: field.player, resource: field.resource, values, difference };
}

export function findContextReversal(a: ProbeScenario, b: ProbeScenario, singleFieldOnly = false): ContextPair | undefined {
  const field = singleFieldOnly ? contextField(a, b) : undefined;
  if (singleFieldOnly && !field) return undefined;
  const lookup = new Map(b.candidates.map((candidate, i) => [key(candidate.prefix), i]));
  const shared = a.candidates.flatMap((candidate, i) => {
    const j = lookup.get(key(candidate.prefix)); return j === undefined ? [] : [[i, j] as const];
  });
  for (let x = 0; x < shared.length; x++) for (let y = x + 1; y < shared.length; y++) {
    const [ax, bx] = shared[x], [ay, by] = shared[y];
    const da = a.candidates[ax].margin - a.candidates[ay].margin;
    const db = b.candidates[bx].margin - b.candidates[by].margin;
    if (da * db >= 0) continue;
    assert.deepEqual(a.candidates[ax].actionFeatures, b.candidates[bx].actionFeatures);
    assert.deepEqual(a.candidates[ay].actionFeatures, b.candidates[by].actionFeatures);
    return { id: `context-${a.id}-${b.id}`, split: a.split, scenarioIds: [a.id, b.id],
      candidateIndices: [[ax, ay], [bx, by]], prefixes: [a.candidates[ax].prefix, a.candidates[ay].prefix],
      margins: [[a.candidates[ax].margin, a.candidates[ay].margin], [b.candidates[bx].margin, b.candidates[by].margin]],
      preferenceDifferences: [da, db], ...(field ? { singleField: field } : {}) };
  }
  return undefined;
}

function resourcePatches(state: Game): PublicPatch[] {
  const resources = ["food", "iron", "pearl", "coin", "seal"] as const;
  const result: PublicPatch[] = [];
  for (const player of [state.actor, 1 - state.actor]) for (const resource of resources) {
    const before = state.players[player][resource];
    const cap = resource === "seal" ? 5 : resource === "coin" ? 20 : 7;
    for (const delta of [-1, 1, -2, 2]) {
      const after = before + delta;
      if (after >= 0 && after <= cap) result.push({ player, resource, before, after });
    }
  }
  return result;
}

export async function preparePolicyLearningProbe(args = process.argv.slice(2)) {
  const [archiveText, coreText, outputText] = args;
  assert.ok(archiveText && coreText && outputText,
    "Usage: prepare-policy-learning-probe.ts ARCHIVE POLICY_CORE.wasm OUTPUT.json [--train=24] [--validation=12] [--context-pairs=6] [--single-field-context]");
  const archive = resolve(archiveText), corePath = resolve(coreText), output = resolve(outputText);
  const option = (name: string, fallback: number) => Number(args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
  const target = { train: option("train", 24), validation: option("validation", 12) };
  const requestedPairs = option("context-pairs", 6);
  const singleFieldContext = args.includes("--single-field-context");
  Object.values(target).forEach((count) => assert.ok(Number.isInteger(count) && count >= 1));
  assert.ok(Number.isInteger(requestedPairs) && requestedPairs >= 0);
  const coreBytes = readFileSync(corePath), core = await instantiateCore(coreBytes, () => 0);
  const refereePath = resolve(dirname(new URL(import.meta.url).pathname), "../src/game/wasm/white-castle.wasm");
  const refereeBytes = readFileSync(refereePath), referee = await instantiateCore(refereeBytes, () => 0);
  const archiveValidation = JSON.parse(readFileSync(resolve(archive, "archive-validation.json"), "utf8"));
  assert.equal(archiveValidation.passed, true);
  const sources: { seed: number; replay: string; replaySha256: string; scores: number[]; components: number[][] }[] = [];
  for (const generation of readdirSync(resolve(archive, "selfplay")).filter((name) => /^generation-\d+$/.test(name)).sort()) {
    const folder = resolve(archive, "selfplay", generation, "replays");
    for (const file of readdirSync(folder).filter((name) => /^game-\d+\.json$/.test(name))) {
      const bytes = readFileSync(resolve(folder, file)), save: Save = JSON.parse(bytes.toString());
      const archived = archiveValidation.scores.find((entry: any) => entry.seed === save.config.seed);
      assert.ok(archived); assert.equal(archived.replaySha256, sha256(bytes));
      sources.push({ seed: save.config.seed, replay: relative(dirname(output), resolve(folder, file)),
        replaySha256: sha256(bytes), scores: archived.scores, components: archived.components });
    }
  }
  sources.sort((a, b) => a.seed - b.seed);
  const counts = { train: 0, validation: 0 }, selected: ProbeScenario[] = [], contextPairs: ContextPair[] = [];
  const selectedSeeds = { train: [] as number[], validation: [] as number[] };
  const excluded: { seed: number; reason: string }[] = [];
  let checkedTransitions = 0, attemptedContextVariants = 0;
  const selectedIds = new Set<string>();
  const addScenario = (scenario: ProbeScenario) => {
    if (!selectedIds.has(scenario.id)) { selected.push(scenario); selectedIds.add(scenario.id); }
  };
  const pairTarget = { train: Math.ceil(requestedPairs * 2 / 3), validation: Math.floor(requestedPairs / 3) };
  const pairCount = (split: Split) => contextPairs.filter((pair) => pair.split === split).length;
  for (const source of sources) {
    if (counts.train >= target.train && counts.validation >= target.validation &&
      (!singleFieldContext || (pairCount("train") >= pairTarget.train && pairCount("validation") >= pairTarget.validation))) break;
    // Assign seeds before inspecting candidate labels. No score-based split or
    // routing of an awkward position from validation back into training.
    const split: Split = source.seed % 3 === 2 ? "validation" : "train";
    const needBase = counts[split] < target[split];
    const needContext = pairCount(split) < pairTarget[split];
    if (!needBase && (!singleFieldContext || !needContext)) continue;
    const save: Save = JSON.parse(readFileSync(resolve(dirname(output), source.replay), "utf8"));
    assert.equal(save.rulesVersion, 2);
    let state = newGame(save.config), lastTurn: { state: Game; step: number } | undefined;
    for (const [step, action] of save.actions.entries()) {
      if (state.phase === "turn" && state.round === 3 && state.turn === 5) lastTurn = { state, step };
      assert.ok(referee.actions(state).some((legal) => key(legal) === key(action)), "Source replay is illegal under C++ referee");
      const next = referee.advance(state, action);
      assert.deepEqual(core.advance(state, action), next, "Policy fixture core changed a source rule transition");
      state = next; checkedTransitions++;
    }
    assert.equal(state.phase, "over"); assert.deepEqual(referee.scores(state), source.components);
    assert.ok(lastTurn, "Source replay has no last dice turn");
    const origin = { seed: source.seed, replay: source.replay, replaySha256: source.replaySha256, step: lastTurn.step };
    const id = `${split}-${source.seed}`;
    const scenario = makeProbeScenario(core, lastTurn.state, origin, split, id);
    if (!scenario) { excluded.push({ seed: source.seed, reason: "Fewer than two distinct chance-free actual terminal candidate margins" }); continue; }
    for (const candidate of scenario.candidates) {
      assert.deepEqual(terminalCandidate(referee, lastTurn.state, candidate.prefix), candidate.score7,
        "Candidate terminal score differs from production C++ referee");
    }
    if (needBase) { addScenario(scenario); counts[split]++; selectedSeeds[split].push(source.seed); }
    // Search public resource perturbations in a fixed, resource-agnostic order.
    // These are counterfactual diagnostic states, not claimed replay positions.
    const comparedVariants = [scenario];
    let chosenContext: { previous: ProbeScenario; variant: ProbeScenario; pair: ContextPair } | undefined;
    if (needContext) for (const patch of resourcePatches(lastTurn.state)) {
      attemptedContextVariants++;
      const variantState = structuredClone(lastTurn.state);
      variantState.players[patch.player][patch.resource] = patch.after;
      const variant = makeProbeScenario(core, variantState, origin, split,
        `${id}-${patch.player}-${patch.resource}-${patch.after}`, patch);
      if (!variant) continue;
      const possible = comparedVariants.flatMap((previous) => {
        const pair = findContextReversal(previous, variant, singleFieldContext);
        return pair ? [{ previous, variant, pair }] : [];
      }).sort((a, b) => (a.pair.singleField?.difference ?? 0) - (b.pair.singleField?.difference ?? 0));
      comparedVariants.push(variant);
      const found = possible[0];
      if (!found) continue;
      if (!chosenContext || (found.pair.singleField?.difference ?? 0) < (chosenContext.pair.singleField?.difference ?? 0)) chosenContext = found;
      // Prefer a one-point comparison across all enumerated resource fields.
      // A two-point reversal is retained only if no adjacent-value case exists.
      if (!singleFieldContext || found.pair.singleField?.difference === 1) break;
    }
    if (chosenContext) {
      for (const contextScenario of [chosenContext.previous, chosenContext.variant]) {
        const contextState: Game = structuredClone(lastTurn.state), patch = contextScenario.statePatch;
        if (patch) contextState.players[patch.player][patch.resource] = patch.after;
        for (const candidate of contextScenario.candidates) assert.deepEqual(terminalCandidate(referee, contextState, candidate.prefix), candidate.score7);
        addScenario(contextScenario);
      }
      contextPairs.push(chosenContext.pair);
    }
    console.log(JSON.stringify({ seed: source.seed, split, baseScenarios: counts, candidates: scenario.candidates.length,
      distinctMargins: new Set(scenario.candidates.map((candidate) => candidate.margin)).size, contextPairs: contextPairs.length }));
  }
  assert.deepEqual(counts, target, "Not enough distinct-terminal-margin source seeds");
  assert.equal(new Set([...selectedSeeds.train, ...selectedSeeds.validation]).size, counts.train + counts.validation);
  mkdirSync(dirname(output), { recursive: true });
  const generatorSnapshot = resolve(dirname(output), "probe-generator.wasm");
  const refereeSnapshot = resolve(dirname(output), "probe-referee.wasm");
  writeFileSync(generatorSnapshot, coreBytes); writeFileSync(refereeSnapshot, refereeBytes);
  const result = { schemaVersion: 1, purpose: "Fixed terminal-label policy learnability diagnostic; not playing-strength evaluation",
    rulesOwner: "C++", terminalLabel: "Actual C++ Over score: actor total minus opponent total; no rollout or value-network labels",
    generatorCore: { path: relative(dirname(output), generatorSnapshot), sha256: sha256(coreBytes) },
    refereeCore: { path: relative(dirname(output), refereeSnapshot), sha256: sha256(refereeBytes) },
    generatorScriptSha256: sha256(readFileSync(new URL(import.meta.url))),
    sourceArchive: relative(dirname(output), archive), sourceArchiveValidationSha256: sha256(readFileSync(resolve(archive, "archive-validation.json"))),
    sourceScores: { report: relative(dirname(output), resolve(archive, "index.html")),
      csv: relative(dirname(output), resolve(archive, "all-game-scores.csv")), games: archiveValidation.games,
      note: "Original complete games and all seven score components remain linked; no additional full games were played." },
    scoreLabels: labels, sampling: { ...probeSampling, salt: "source seed", clock: "constant zero (fixed-work diagnostic)" },
    selection: { order: "seed ascending; last dice turn; all retained complete chance-free candidates",
      splitRule: "seed % 3 === 2 -> validation; otherwise train, assigned before labels", requestedBaseScenarios: target,
      baseScenarioCounts: counts, selectedSeeds, excluded, contextPairRequest: requestedPairs,
      attemptedContextVariants, contextPairCount: contextPairs.length, contextPairTarget: pairTarget,
      contextPairShortfall: { train: Math.max(0, pairTarget.train - pairCount("train")), validation: Math.max(0, pairTarget.validation - pairCount("validation")) },
      singleFieldContext,
      counterfactualRule: singleFieldContext
        ? "Between the two pair states exactly one identical player/resource field differs; adjacent values preferred, difference at most 2; no other state changes. Search all source seeds if needed; report any shortfall."
        : "Each derived state changes one public resource from its source, but a pair may differ in two resource fields. Both shared action chains rechecked by C++." },
    checkedSourceTransitions: checkedTransitions, sources, scenarios: selected, contextPairs };
  writeFileSync(output, JSON.stringify(result) + "\n");
  console.log(JSON.stringify({ output, baseScenarioCounts: counts, scenarios: selected.length,
    contextPairs: contextPairs.length, checkedSourceTransitions: checkedTransitions, fixtureSha256: sha256(readFileSync(output)) }));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await preparePolicyLearningProbe();
