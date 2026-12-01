import test from "node:test";
import assert from "node:assert/strict";
import { NativeCore, encodeAction } from "../src/game/wasm/bridge.ts";
import { DEFAULT_CONFIG, newGame } from "../src/game/engine.ts";
import type { Action, Game } from "../src/game/types.ts";
import { initialPolicyRandom, nextPolicyRandom, playPolicyGame, policyCandidates, validatePolicyData } from "../scripts/policy-selfplay.ts";

const initial = () => ({ config: { seed: 123 }, phase: "turn", round: 1, turn: 0, actor: 0,
  rng: 17, decks: [[], []], steps: 0 }) as unknown as Game;
const key = (action: Action) => JSON.stringify(action);
function fakeKernel(onPropose?: () => void) {
  let clock = 0, cachedKey = "", coreSpent = 0;
  const calls: any[] = [];
  const moves: Action[] = [];
  const actions = (state: Game): Action[] => state.phase === "turn" ? [
    { type: "place", color: "coral", side: "left", space: "well" },
    { type: "place", color: "black", side: "right", space: "outside0" },
  ] : state.phase === "resolve" ? [{ type: "resource", resource: "food" }, { type: "resource", resource: "iron" }]
    : state.phase === "round" ? [{ type: "next" }] : [];
  return { calls, moves, now: () => clock,
    kernel: {
      actions,
      advance(state: Game, action: Action) {
        assert.ok(actions(state).some((legal) => key(legal) === key(action)), "fake C++ rejected illegal action");
        moves.push(action); clock += 20;
        const next = structuredClone(state); next.steps++;
        if (action.type === "place") { next.phase = "resolve"; next.rng++; }
        else if (action.type === "resource") {
          next.turn++; next.actor = 1 - next.actor;
          next.phase = next.turn === 6 ? next.round === 3 ? "over" : "round" : "turn";
        } else if (action.type === "next") { next.round++; next.turn = 0; next.phase = "turn"; next.rng++; }
        return next;
      },
      scores() { return [[1, 2, 3, 4, 5, 6, 7], [7, 6, 5, 4, 3, 2, 1]]; },
      propose(state: Game, options: any) {
        const macroKey = `${state.round}/${state.turn}`;
        if (cachedKey !== macroKey) { cachedKey = macroKey; coreSpent = 0; }
        const before = Math.max(0, options.totalMacroBudgetMs - coreSpent);
        const elapsedMs = Math.min(before, state.phase === "turn" ? 1200 : 100);
        clock += elapsedMs; coreSpent += elapsedMs;
        calls.push({ state: structuredClone(state), options, before, after: Math.max(0, before - elapsedMs) });
        const candidates = actions(state).map((action, i) => ({
          // Include a deliberately unsafe hypothetical continuation after a
          // reveal; the sampler must discard it and obtain a fresh C++ proposal.
          prefix: state.phase === "turn" ? [action, { type: "stop" } as Action] : [action],
          boundary: state.phase === "turn" ? 2 : 1, logit: 0, probability: .5,
          actionFeatures: [[i, 1] as [number, number]],
        }));
        onPropose?.();
        return { stateFeatures: [[state.actor, 1] as [number, number]], candidates,
          chosenIndex: options.unitRandom < .5 ? 0 : 1, stateHash: [17, 18], nodes: 50,
          elapsedMs, remainingBeforeMs: before, remainingAfterMs: Math.max(0, before - elapsedMs),
          legalRootCount: 2, representedRootCount: 2 };
      },
    },
  };
}
const identity = { policyModelSha256: "policy-json-sha", coreSha256: "policy-wasm-sha", batchPlanSha256: "plan-sha" };

test("policy C++ ABI preserves actor features, logits, C++ probabilities and chosen index", () => {
  const memory = new WebAssembly.Memory({ initial: 32 });
  let observed: number[] = [];
  const output = [1, 4096, 512, 16, 100, 200, 44, 12.5, 2000, 1987.5, 2, 2, 2, 1,
    2, 0, 1, 10, .25,
    2, 0, .25, 1, ...encodeAction({ type: "draft", index: 0 }), 1, 0, 1,
    1, 1, .75, 1, ...encodeAction({ type: "draft", index: 1 }), 1, 1, 1];
  const core = new NativeCore({ memory, abi_version: () => 1, input_ptr: () => 0, output_ptr: () => 1048576,
    run(op: number, length: number) {
      assert.equal(op, 9);
      observed = Array.from(new Float64Array(memory.buffer, 0, length)).slice(-7);
      new Float64Array(memory.buffer, 1048576, output.length).set(output); return output.length;
    } });
  const reply = policyCandidates(core, newGame(DEFAULT_CONFIG), { width: 64, count: 128,
    maxNodes: 1000, totalMacroBudgetMs: 2000, salt: 999, temperature: 1, unitRandom: .8 });
  assert.deepEqual(observed, [64, 128, 1000, 2000, 999, 1, .8]);
  assert.equal(reply.chosenIndex, 1); assert.equal(reply.candidates[1].probability, .75);
  assert.deepEqual(reply.candidates[1].actionFeatures, [[1, 1]]);
  assert.deepEqual(reply.stateFeatures, [[0, 1], [10, .25]]);
  assert.deepEqual(reply.candidates[0].prefix, [{ type: "draft", index: 0 }]);
});

test("one full dice action shares its original budget through reveal replanning and executes C++ legal moves", async () => {
  const fake = fakeKernel();
  const result = await playPolicyGame({ initialState: initial(), kernel: fake.kernel, now: fake.now, ...identity });
  assert.equal(result.complete, true);
  assert.equal(result.checkpoint.actions.filter((action) => action.type === "place").length, 18);
  assert.equal(result.checkpoint.actions.filter((action) => action.type === "stop").length, 0);
  const macros = result.checkpoint.macros.filter((macro) => macro.kind === "dice");
  assert.equal(macros.length, 18);
  assert.ok(macros.every((macro) => macro.calls === 2 && macro.coreMs === 1300 && macro.wallMs === 1340));
  const records = result.checkpoint.records;
  for (let i = 0; i < records.length; i += 2) {
    const first = records[i], continuation = records[i + 1];
    assert.equal(first.macroId, continuation.macroId);
    assert.equal(first.actor, continuation.actor);
    assert.equal(first.executedActions, 1); assert.equal(first.revealed, true);
    assert.equal(first.remainingBudgetMs, 2000);
    assert.equal(continuation.remainingBudgetMs, 780);
    assert.equal(continuation.totalMacroBudgetMs, 1980);
    assert.equal(continuation.remainingBeforeMs, 780);
    assert.equal(continuation.inputModelSha256, identity.policyModelSha256);
    assert.equal(continuation.policyRngBefore, first.policyRngAfter);
  }
});

test("STOP during a macro persists only after the complete dice chain and resumes the same policy RNG stream", async () => {
  let stop = false;
  const interrupted = fakeKernel(() => { stop = true; });
  const first = await playPolicyGame({ initialState: initial(), kernel: interrupted.kernel, now: interrupted.now,
    ...identity, stopRequested: () => stop });
  assert.equal(first.complete, false);
  assert.equal(first.state.phase, "turn"); assert.equal(first.state.turn, 1);
  assert.equal(first.checkpoint.actions.length, 2);
  assert.equal(first.checkpoint.macros.length, 1);
  assert.equal(first.checkpoint.records.length, 2);
  const resumedFake = fakeKernel();
  const resumed = await playPolicyGame({ initialState: initial(), kernel: resumedFake.kernel, now: resumedFake.now,
    ...identity, checkpoint: first.checkpoint });
  const fullFake = fakeKernel();
  const full = await playPolicyGame({ initialState: initial(), kernel: fullFake.kernel, now: fullFake.now, ...identity });
  assert.deepEqual(resumed.checkpoint.actions, full.checkpoint.actions);
  assert.equal(resumed.checkpoint.policyRng, full.checkpoint.policyRng);
  assert.deepEqual(resumed.checkpoint.records.map((record) => [record.macroId, record.unitRandom, record.chosenIndex]),
    full.checkpoint.records.map((record) => [record.macroId, record.unitRandom, record.chosenIndex]));
});

test("policy RNG and archived model identities are validated independently of Wasm hashes", () => {
  const seed = 123, policyHash = "model-json";
  const rng = initialPolicyRandom(seed, policyHash);
  assert.equal(rng, initialPolicyRandom(seed, policyHash));
  assert.notEqual(rng, initialPolicyRandom(seed, "different-model"));
  assert.equal(nextPolicyRandom(rng).state, nextPolicyRandom(rng).state);
  const plan = { sha256: "plan" }, slot = { seed, modelSha256: "wasm", dataSplit: "train" };
  const record = { seed, actor: 0, inputModelSha256: policyHash, coreSha256: "wasm", batchPlanSha256: "plan",
    candidates: [{ probability: .5 }], chosenIndex: 0, behaviorProbability: .5 };
  const data = { seed, modelSha256: "wasm", coreSha256: "wasm", policyModelSha256: policyHash,
    inputModelSha256: policyHash, dataSplit: "train", purpose: "training", batchPlanSha256: "plan", records: [record] };
  validatePolicyData(data, slot, plan, policyHash);
  assert.throws(() => validatePolicyData({ ...data, policyModelSha256: "wrong" }, slot, plan, policyHash));
  assert.throws(() => validatePolicyData({ ...data, records: [{ ...record, coreSha256: "wrong" }] }, slot, plan, policyHash));
  const policy = "root-mean-exp-v1" as const;
  const normalized = { ...data, probabilityPolicy: policy, sampling: { probabilityPolicy: policy },
    records: [{ ...record, probabilityPolicy: policy, candidates: [{ probability: .5, prefix: [{ type: "stop" }] }] }] };
  validatePolicyData(normalized, slot, plan, policyHash, policy);
  assert.throws(() => validatePolicyData(normalized, slot, plan, policyHash), "A root-normalized batch cannot be read as flat softmax");
  assert.throws(() => validatePolicyData({ ...normalized, records: [record] }, slot, plan, policyHash, policy));
  assert.throws(() => validatePolicyData({ ...normalized, sampling: { probabilityPolicy: "flat-v1" } }, slot, plan, policyHash, policy));
});
