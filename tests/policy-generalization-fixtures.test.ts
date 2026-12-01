import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "../src/game/engine.ts";
import type { Game, Save } from "../src/game/types.ts";

// WC_POLICY_GENERALIZATION_FIXTURES=outputs/.../fixtures/fixtures.json node --experimental-strip-types --test tests/policy-generalization-fixtures.test.ts
const fixturePath = process.env.WC_POLICY_GENERALIZATION_FIXTURES;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const key = (value: unknown) => JSON.stringify(value);
function fixture() {
  const path = resolve(fixturePath!), root = dirname(path), data = JSON.parse(readFileSync(path, "utf8"));
  return { data, root };
}

test("expanded fixture preserves original seed roles and candidates and holds out all ten fresh games",
  { skip: !fixturePath }, () => {
    const { data, root } = fixture();
    assert.equal(data.selection.fixedBeforeLabels, true); assert.equal(data.selection.noCounterfactualStates, true);
    const counts = ["train", "validation", "ood"].map((split) => data.scenarios.filter((scenario: any) => scenario.split === split).length);
    assert.deepEqual(counts, [67, 33, 10]);
    assert.equal(new Set(data.scenarios.map((scenario: any) => scenario.seed)).size, 110);
    assert.deepEqual(data.scenarios.filter((scenario: any) => scenario.split === "ood").map((scenario: any) => scenario.seed),
      Array.from({ length: 10 }, (_, i) => 4600000 + i));
    const bytes = readFileSync(resolve(root, data.previousFixture.path));
    assert.equal(sha256(bytes), data.previousFixture.sha256);
    const previous = JSON.parse(bytes.toString());
    assert.equal(sha256(readFileSync(resolve(root, data.generatorCore.path))), previous.generatorCore.sha256);
    let matched = 0;
    for (const scenario of data.scenarios) {
      assert.equal(scenario.statePatch, undefined);
      if (scenario.sourceType === "historical") assert.equal(scenario.split, scenario.seed % 3 === 2 ? "validation" : "train");
      else assert.equal(scenario.split, "ood");
      if (!scenario.historicalBase) continue;
      const original = previous.scenarios.find((entry: any) => entry.seed === scenario.seed && !entry.statePatch);
      assert.ok(original);
      const { sourceType: _a, historicalBase: _b, labelAvailable: _c, distinctMargins: _d, rootCoverage: _e, ...compatible } = scenario;
      assert.deepEqual({ ...compatible, replay: original.replay }, original); matched++;
    }
    assert.equal(matched, 36);
    assert.equal(Object.keys(data.frozenRuntime).length, 15);
    for (const [file, hash] of Object.entries(data.frozenRuntime)) assert.equal(sha256(readFileSync(resolve(file))), hash);
    assert.equal(readFileSync(resolve(root, data.sourceScores.csv), "utf8").trim().split("\n").length, 221);
  });

test("all expanded sources and candidate prefixes are legal under C++ and terminal labels equal actual seven-component scores",
  { skip: !fixturePath }, async () => {
    const { data, root } = fixture();
    const bytes = readFileSync(resolve(root, data.refereeCore.path)); assert.equal(sha256(bytes), data.refereeCore.sha256);
    const core = await instantiateCore(bytes, () => 0), starts = new Map<number, Game>();
    const scenarioBySeed = new Map<number, any>(data.scenarios.map((scenario: any) => [scenario.seed, scenario]));
    for (const source of data.sources) {
      const replayBytes = readFileSync(resolve(root, source.replay)); assert.equal(sha256(replayBytes), source.replaySha256);
      assert.equal(sha256(readFileSync(resolve(root, source.record))), source.recordSha256);
      const save: Save = JSON.parse(replayBytes.toString()); let state = newGame(save.config);
      const scenario = scenarioBySeed.get(source.seed)!;
      for (const [step, action] of save.actions.entries()) {
        if (step === scenario.step) starts.set(source.seed, state);
        state = core.advance(state, action); // C++ op1 rejects every illegal move.
      }
      assert.equal(state.phase, "over"); assert.deepEqual(core.scores(state), source.components);
      assert.deepEqual(source.components.map((row: number[]) => row.reduce((sum, value) => sum + value, 0)), source.scores);
    }
    for (const scenario of data.scenarios) {
      const start = starts.get(scenario.seed)!; assert.ok(start);
      assert.equal(start.phase, "turn"); assert.equal(start.round, 3); assert.equal(start.turn, 5);
      const legal = new Set(core.actions(start).map(key));
      assert.deepEqual(new Set(scenario.rootCoverage.map((entry: any) => key(entry.root))), legal);
      assert.equal(scenario.legalRootCount, legal.size); assert.equal(scenario.representedRootCount, legal.size);
      const cached = new Map<string, { state: Game; chance: boolean }>();
      for (const rootEntry of scenario.rootCoverage) {
        assert.ok(rootEntry.generatedPrefixes.length > 0);
        for (const generated of rootEntry.generatedPrefixes) {
          assert.deepEqual(generated.prefix[0], rootEntry.root);
          let state = start, pathKey = "", chance = false;
          for (const action of generated.prefix) {
            pathKey += key(action) + "\n";
            const known = cached.get(pathKey);
            if (known) { state = known.state; chance = known.chance; continue; }
            const next = core.advance(state, action);
            chance ||= next.rng !== state.rng || next.decks.some((deck, i) => deck.length !== state.decks[i].length);
            state = next; cached.set(pathKey, { state, chance });
          }
          if (generated.boundary === 2) assert.equal(chance, true);
        }
        for (const index of rootEntry.terminalCandidateIndices) assert.deepEqual(scenario.candidates[index].prefix[0], rootEntry.root);
      }
      for (const candidate of scenario.candidates) {
        const pathKey = candidate.prefix.map((action: any) => key(action) + "\n").join("");
        const endpoint = cached.get(pathKey)!; assert.ok(endpoint);
        assert.equal(endpoint.chance, false); assert.equal(endpoint.state.phase, "over");
        assert.deepEqual(core.scores(endpoint.state), candidate.score7);
        const totals = candidate.score7.map((row: number[]) => row.reduce((sum, value) => sum + value, 0));
        assert.deepEqual(totals, candidate.scoreTotals);
        assert.equal(candidate.margin, totals[scenario.actor] - totals[1 - scenario.actor]);
      }
      assert.equal(scenario.labelAvailable, scenario.candidates.length > 0);
      if (scenario.labelAvailable) assert.equal(scenario.bestMargin, Math.max(...scenario.candidates.map((candidate: any) => candidate.margin)));
    }
  });
