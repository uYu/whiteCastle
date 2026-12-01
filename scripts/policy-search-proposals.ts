import assert from 'node:assert/strict';
import {CAP, Codec, Reader, decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Action, Game} from '../src/game/types.ts';

export interface PairedRoot {
  action: Action;
  baselinePoolId: number;
  extraPoolIds: number[];
}
export interface PairedCandidate {
  rootIndex: number;
  boundary: number;
  priority: number;
  logit: number;
  selectionRole: number;
  visits: number;
  mean: number;
  firstOutcome: number;
  exact: number;
  active: number;
  path: Action[];
}

// This is a codec only. Legal roots, candidate construction, policy inference,
// common-world comparisons, terminal scores and macro budgets all live in C++.
export function proposalDecision(core: NativeCore, state: Game, {
  total = 5000, mode = 1, width = 128, count = 256, extrasPerRoot = 0,
} = {}) {
  const input = new Codec(state).encode();
  input.push(width, count, total, mode, extrasPerRoot);
  assert.ok(input.length <= CAP, 'Paired search input exceeds the C++ buffer');
  new Float64Array(core.exports.memory.buffer, core.exports.input_ptr(), input.length).set(input);
  const size = core.exports.run(11, input.length, 1);
  assert.ok(size > 0 && size <= CAP, `Paired policy search rejected input: ${size}`);
  const r = new Reader(new Float64Array(core.exports.memory.buffer, core.exports.output_ptr(), size).slice());
  assert.equal(r.n(), 2, 'Unsupported paired search diagnostic version');
  const action = decodeAction(r);
  const nodes = r.n(), elapsedMs = r.n(), allowanceMs = r.n(), remainingMs = r.n();
  const allocatedMs = r.n(), reservedMs = r.n(), generationMs = r.n(), inferenceMs = r.n(), rolloutMs = r.n();
  const legalRoots = r.n(), poolCount = r.n(), selectedCount = r.n(), comparedRoots = r.n();
  const completeWorlds = r.n(), rollouts = r.n(), incompleteWorlds = r.n(), cacheHit = r.n();
  const inferenceCalls = r.n(), chosenPoolId = r.n(), activeCount = r.n(), eliminatedCount = r.n();
  const fallback = r.n(), exactStop = r.n(), generationNodes = r.n(), generationComplete = r.n();
  const poolHashLo = r.n(), poolHashHi = r.n();
  const roots: PairedRoot[] = Array.from({length: legalRoots}, () => {
    const action = decodeAction(r), baselinePoolId = r.n(), extras = r.n();
    return {action, baselinePoolId, extraPoolIds: Array.from({length: extras}, () => r.n())};
  });
  const pool: PairedCandidate[] = Array.from({length: poolCount}, () => {
    const rootIndex = r.n(), boundary = r.n(), priority = r.n(), logit = r.n();
    const selectionRole = r.n(), visits = r.n(), mean = r.n(), firstOutcome = r.n();
    const exact = r.n(), active = r.n(), length = r.n();
    return {rootIndex, boundary, priority, logit, selectionRole, visits, mean, firstOutcome, exact, active,
      path: Array.from({length}, () => decodeAction(r))};
  });
  const originalPoolCount=r.n(),proposalMs=r.n(),proposalNodes=r.n(),proposalWorlds=r.n();
  const proposalPlans=r.n(),appendedProposals=r.n(),proposalRoots=r.n(),usedProposalRoots=r.n();
  const originalIds=Array.from({length:legalRoots},()=>r.n()),proposalIds=Array.from({length:legalRoots},()=>r.n());
  const proposalPoolIds=Array.from({length:r.n()},()=>r.n());
  assert.equal(r.index, r.values.length, 'Unexpected trailing paired search diagnostics');
  return {action, nodes, elapsedMs, allowanceMs, remainingMs, allocatedMs, reservedMs, generationMs,
    inferenceMs, rolloutMs, legalRoots, poolCount, selectedCount, comparedRoots, completeWorlds,
    rollouts, incompleteWorlds, cacheHit, inferenceCalls, chosenPoolId, activeCount, eliminatedCount,
    fallback, exactStop, generationNodes, generationComplete, poolHashLo, poolHashHi, roots, pool,
    originalPoolCount,proposalMs,proposalNodes,proposalWorlds,proposalPlans,appendedProposals,proposalRoots,usedProposalRoots,originalIds,proposalIds,proposalPoolIds,
    remainingBeforeMs: allowanceMs, remainingAfterMs: remainingMs, incomplete: incompleteWorlds};
}
