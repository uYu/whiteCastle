import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "../src/game/engine.ts";
import type { Save } from "../src/game/types.ts";
import type { ProbeScenario } from "../scripts/prepare-policy-learning-probe.ts";
import { findContextReversal } from "../scripts/prepare-policy-learning-probe.ts";

// Recheck the persisted diagnostic through the production C++ referee. This
// checks archive round trips and true terminal labels, not predicted outcomes.
// WC_POLICY_LEARNING_FIXTURES=outputs/.../probe-fixtures.json node --experimental-strip-types --test tests/policy-learning-probe.test.ts
const fixturePath = process.env.WC_POLICY_LEARNING_FIXTURES;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const key = (value: unknown) => JSON.stringify(value);
async function readFixture() {
  const path = resolve(fixturePath!), root = dirname(path);
  const fixture = JSON.parse(readFileSync(path, "utf8"));
  const bytes = readFileSync(resolve(root, fixture.refereeCore.path));
  assert.equal(sha256(bytes), fixture.refereeCore.sha256);
  return { fixture, root, core: await instantiateCore(bytes, () => 0) };
}

test("persisted probe has independent source seeds and labels every retained chain with actual C++ terminal scores",
  { skip: !fixturePath }, async () => {
    const { fixture, root, core } = await readFixture();
    assert.equal(fixture.rulesOwner, "C++");
    const splits = fixture.selection.selectedSeeds;
    assert.equal(new Set([...splits.train, ...splits.validation]).size, splits.train.length + splits.validation.length);
    assert.equal(splits.train.length, fixture.selection.requestedBaseScenarios.train);
    assert.equal(splits.validation.length, fixture.selection.requestedBaseScenarios.validation);
    const checked = new Set<string>();
    for (const scenario of fixture.scenarios as ProbeScenario[]) {
      assert.equal(scenario.split, scenario.seed % 3 === 2 ? "validation" : "train");
      const bytes = readFileSync(resolve(root, scenario.replay));
      assert.equal(sha256(bytes), scenario.replaySha256);
      const save: Save = JSON.parse(bytes.toString());
      let start = newGame(save.config);
      for (const action of save.actions.slice(0, scenario.step)) start = core.advance(start, action);
      if (scenario.statePatch) {
        const patch = scenario.statePatch;
        assert.equal(start.players[patch.player][patch.resource], patch.before);
        assert.ok(Math.abs(patch.after - patch.before) <= 2);
        start.players[patch.player][patch.resource] = patch.after;
      }
      assert.equal(start.phase, "turn"); assert.equal(start.round, 3); assert.equal(start.turn, 5);
      assert.equal(scenario.legalRootCount, core.actions(start).length);
      assert.equal(scenario.representedRootCount, scenario.legalRootCount);
      assert.ok(new Set(scenario.candidates.map((candidate) => candidate.margin)).size > 1);
      for (const candidate of scenario.candidates) {
        let state = start;
        for (const action of candidate.prefix) {
          assert.ok(core.actions(state).some((legal) => key(legal) === key(action)), `${scenario.id}: illegal prefix`);
          const next = core.advance(state, action);
          assert.equal(next.rng, state.rng, "Terminal label saw a random reveal");
          assert.deepEqual(next.decks.map((deck) => deck.length), state.decks.map((deck) => deck.length));
          state = next;
        }
        assert.equal(state.phase, "over", `${scenario.id}: expected a true terminal state`);
        assert.deepEqual(core.scores(state), candidate.score7);
        const totals = candidate.score7.map((row) => row.reduce((sum, value) => sum + value, 0));
        assert.deepEqual(totals, candidate.scoreTotals);
        assert.equal(candidate.margin, totals[scenario.actor] - totals[1 - scenario.actor]);
      }
      assert.equal(scenario.bestMargin, Math.max(...scenario.candidates.map((candidate) => candidate.margin)));
      checked.add(scenario.id);
    }
    assert.equal(checked.size, fixture.scenarios.length);
  });

test("C++ labelled context pairs require opposite rankings of the same two legal action chains",
  { skip: !fixturePath }, async () => {
    const { fixture } = await readFixture();
    assert.equal(fixture.contextPairs.length, fixture.selection.contextPairCount);
    if (fixture.contextPairs.length === 0) {
      assert.ok(fixture.selection.singleFieldContext);
      assert.equal(fixture.selection.contextPairShortfall.train + fixture.selection.contextPairShortfall.validation,
        fixture.selection.contextPairRequest, "No reversals must be reported as an explicit shortfall");
    }
    const scenarios = new Map<string, ProbeScenario>(fixture.scenarios.map((scenario: ProbeScenario) => [scenario.id, scenario]));
    for (const pair of fixture.contextPairs) {
      const a = scenarios.get(pair.scenarioIds[0])!, b = scenarios.get(pair.scenarioIds[1])!;
      assert.equal(a.seed, b.seed); assert.equal(a.step, b.step); assert.equal(a.split, b.split);
      if (a.statePatch && b.statePatch && (a.statePatch.player !== b.statePatch.player || a.statePatch.resource !== b.statePatch.resource)) {
        assert.equal(findContextReversal(a, b, true), undefined,
          "Strict generator must reject a real reversal that changes two resource fields");
      }
      const differences: number[] = [];
      for (const [side, scenario] of [a, b].entries()) {
        const [x, y] = pair.candidateIndices[side].map((index: number) => scenario.candidates[index]);
        assert.deepEqual(x.prefix, pair.prefixes[0]); assert.deepEqual(y.prefix, pair.prefixes[1]);
        assert.deepEqual([x.margin, y.margin], pair.margins[side]);
        differences.push(x.margin - y.margin);
      }
      assert.ok(differences[0] * differences[1] < 0);
      assert.deepEqual(differences, pair.preferenceDifferences);
      for (let action = 0; action < 2; action++) assert.deepEqual(
        a.candidates[pair.candidateIndices[0][action]].actionFeatures,
        b.candidates[pair.candidateIndices[1][action]].actionFeatures);
    }
  });

test("strict context pair states differ in exactly one public resource field by at most two points",
  { skip: !fixturePath }, async (t) => {
    const { fixture, root, core } = await readFixture();
    if (!fixture.selection.singleFieldContext) { t.skip("Historical fixture permits two-field comparisons"); return; }
    const scenarios = new Map<string, ProbeScenario>(fixture.scenarios.map((scenario: ProbeScenario) => [scenario.id, scenario]));
    for (const pair of fixture.contextPairs) {
      const field = pair.singleField;
      assert.ok(field && field.difference >= 1 && field.difference <= 2);
      const states = pair.scenarioIds.map((id: string) => {
        const scenario = scenarios.get(id)!;
        const save: Save = JSON.parse(readFileSync(resolve(root, scenario.replay), "utf8"));
        let state = newGame(save.config);
        for (const action of save.actions.slice(0, scenario.step)) state = core.advance(state, action);
        const patch = scenario.statePatch;
        if (patch) {
          assert.equal(patch.player, field.player); assert.equal(patch.resource, field.resource);
          state.players[patch.player][patch.resource] = patch.after;
        }
        return state;
      });
      const values = states.map((state: ReturnType<typeof newGame>) => state.players[field.player][field.resource as "food"]);
      assert.deepEqual(values, field.values);
      assert.equal(Math.abs(values[1] - values[0]), field.difference);
      const firstWithSecondValue = structuredClone(states[0]);
      firstWithSecondValue.players[field.player][field.resource] = values[1];
      assert.deepEqual(firstWithSecondValue, states[1], "More than the declared public resource field changed");
    }
  });
