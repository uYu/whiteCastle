import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { newGame } from "./native-runtime.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import type { Game, Save } from "../src/game/types.ts";

export async function writeStrategyReport(directory: string, report: any) {
  const read = (file: string) => JSON.parse(readFileSync(resolve(directory, file), "utf8"));
  const hash = (file: string) => createHash("sha256").update(readFileSync(resolve(directory, file))).digest("hex");
  assert.equal(report.completed, report.plannedGames);
  assert.equal(report.samples.length, 10);
  assert.equal(hash("after.wasm"), report.currentSha256);
  assert.equal(hash("before.wasm"), report.baselineSha256);
  const manifest = read("wasm-build.json");
  assert.equal(manifest.wasmSha256, report.currentSha256);
  assert.equal(hash("candidate-source.cpp"), manifest.sourceSha256);
  const [before, after] = await Promise.all([
    instantiateCore(readFileSync(resolve(directory, "before.wasm"))),
    instantiateCore(readFileSync(resolve(directory, "after.wasm"))),
  ]);
  const labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"];
  const score = (state: Game, player: number) => Object.fromEntries(
    after.scores(state)[player].map((value, i) => [labels[i], value]),
  );
  const total = (state: Game, player: number) => after.scores(state)[player].reduce((sum, value) => sum + value, 0);
  let replayedTransitions = 0;
  function replayCpp(save: Save) {
    assert.equal(save.rulesVersion, 2);
    let state = newGame(save.config);
    for (const action of save.actions) {
      const next = before.advance(state, action);
      assert.deepEqual(after.advance(state, action), next);
      state = next;
      replayedTransitions++;
    }
    assert.deepEqual(before.scores(state), after.scores(state));
    return state;
  }
  const linkedChoices: any[] = [];
  const rootDecisions: any[] = [];
  for (const game of report.games) {
    assert.equal(game.currentSha256, report.currentSha256);
    assert.equal(game.baselineSha256, report.baselineSha256);
    const state = replayCpp(read(game.replay));
    assert.equal(state.phase, "over");
    assert.deepEqual(game.scores, [total(state, 0), total(state, 1)]);
    assert.deepEqual(game.breakdown, [score(state, 0), score(state, 1)]);
    assert.equal(game.macros.length, 18);
    let traceState = newGame(read(game.replay).config);
    const timings = new Map(game.timings.map((t: any) => [t.step, t]));
    const spent = new Map<string, number>();
    for (const [step, action] of read(game.replay).actions.entries()) {
      const timing: any = timings.get(step);
      const next = after.advance(traceState, action);
      if (timing?.kind === "dice") {
        const key = `${timing.round}/${timing.turn}/${timing.actor}`;
        const priorMs = spent.get(key) ?? 0;
        if (traceState.phase === "turn" && timing.nodes > 0) {
          const legal = after.actions(traceState);
          rootDecisions.push({ game: game.number, seed: game.seed, ...timing,
            legalFirstActions: legal.length,
            legalPlacements: legal.filter(a => a.type === "place").length,
            legalFirstActionList: legal,
          });
        }
        if (traceState.phase === "resolve") {
          const resources = (s: Game) => {
            const p = s.players[traceState.actor];
            return { food: p.food, iron: p.iron, pearl: p.pearl, coin: p.coin, seal: p.seal, point: p.point };
          };
          linkedChoices.push({ game: game.number, seed: game.seed, ...timing,
            action, pending: traceState.pending, resourcesBefore: resources(traceState),
            resourcesAfter: resources(next), nextPhase: next.phase, priorMs,
            estimatedRemainingMs: Math.max(0, report.diceBudgetMs - priorMs),
          });
        }
        spent.set(key, priorMs + timing.coreMs);
      }
      traceState = next;
    }
  }
  const pairs = Array.from({ length: report.pairs }, (_, i) => {
    const games = report.games.filter((g: any) => g.seed === report.firstSeed + i);
    assert.equal(games.length, 2);
    assert.deepEqual(games.map((g: any) => g.currentSeat).sort(), [0, 1]);
    return games.reduce((sum: number, g: any) => sum + g.currentScore - g.baselineScore, 0) / 2;
  });
  const mean = report.meanScoreDifference;
  const se = Math.sqrt(pairs.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (pairs.length - 1) / pairs.length);
  const searched = report.games.flatMap((g: any) => g.timings)
    .filter((t: any) => t.version === "after" && t.diagnostics?.candidates > 0);
  const isTree = (t: any) => t.diagnostics?.algorithm === 1;
  const compared = (t: any) => isTree(t) ? t.diagnostics.comparedRoots >= Math.min(2, t.diagnostics.legalActions) : t.diagnostics.worlds > 0;
  const flatSearched = searched.filter((t: any) => !isTree(t));
  const flatAverage = (field: string) => flatSearched.reduce((n: number, t: any) => n + t.diagnostics[field], 0) / Math.max(1, flatSearched.length);
  const average = (field: string) => searched.reduce((sum: number, t: any) => sum + t.diagnostics[field], 0) / Math.max(1, searched.length);
  report.strategyDiagnostics = {
    searchedDecisions: searched.length,
    meanCandidates: average("candidates"),
    meanCompletedWorlds: average("worlds"),
    noCompleteComparisonDecisions: searched.filter((t: any) => t.diagnostics.candidates > 1 && !compared(t)).length,
    timeOrNodeStops: searched.filter((t: any) => t.diagnostics.reason === 3).length,
    eliminatedCandidates: searched.reduce((sum: number, t: any) => sum + t.diagnostics.eliminated, 0),
    pairedMeanDifference95Interval: pairs.length === 5 ? [mean - 2.776 * se, mean + 2.776 * se] : null,
    independentUnits: "seed pairs, not individual seats or games",
    meanFieldsScope: "All searched decisions; candidate fields have algorithm-specific units. See separate UCT and legacy-flat statistics.",
    flatSearchedDecisions: flatSearched.length,
    meanFlatCandidates: flatAverage("candidates"),
    meanFlatWorldBatches: flatAverage("worlds"),
    stopReasons: { 0: "cached/forced/easy", 1: "single candidate", 2: "scenario limit (legacy or setup/round-end)", 3: "time or node limit", 4: "expired continuation fallback", 5: "exact scores of chance-free terminal paths" },
  };
  const treeSearches = searched.filter(isTree);
  const policySearches = searched.filter((t: any) => t.diagnostics.algorithm === 3 && t.kind === "dice");
  if (policySearches.length) {
    const sum = (field: string) => policySearches.reduce((n: number, t: any) => n + (t.diagnostics[field] ?? 0), 0);
    report.policyLookaheadDiagnostics = {
      searchedDecisions: policySearches.length,
      completedActionTreeNodes: sum("policyCalls"),
      terminalPolicyRollouts: sum("policyLeaves"),
      evaluatedCompleteActionBranches: sum("policyCandidates"),
      incompleteLocalChainFallbacks: sum("policyFallbacks"),
      alphaBetaCutoffs: sum("policyCuts"),
      lookaheadDepth: 2, alternativesPerNode: 2,
      note: "Two completed-action layers, actual actor determines max/min, alpha-beta bounds, unchanged greedy terminal rollouts at leaves. Static evaluator, initial candidates, hidden sampling and paired comparison are unchanged. Counts include interrupted scenario work; they are not unique states or completed root scenario batches. No game-specific tactical conditions or atomic UCT.",
    };
  }
  const growingSearches = searched.filter((t: any) => t.diagnostics.algorithm === 2 && t.kind === "dice");
  if (growingSearches.length) {
    for (const t of growingSearches) {
      const d = t.diagnostics;
      assert.equal(d.winnerSamples, d.worlds, "winner must have every common scenario");
      assert.equal(d.minimumActiveSamples, d.worlds);
      assert.equal(d.maximumActiveSamples, d.worlds);
      assert.equal(d.candidates, d.initialCandidates + d.admittedPlans);
    }
    const sum = (field: string) => growingSearches.reduce((n: number, t: any) => n + (t.diagnostics[field] ?? 0), 0);
    report.continuationDiagnostics = {
      searchedDecisions: growingSearches.length,
      initialCandidates: sum("initialCandidates"),
      resumedPrefixes: sum("resumeCalls"), expandedAtomicActions: sum("resumedNodes"),
      discoveredCompletePlans: sum("discoveredPlans"), admittedCompletePlans: sum("admittedPlans"),
      discoveredAfterHalfBudget: sum("latePlans"), admittedAfterHalfBudget: sum("lateAdmittedPlans"),
      finalPlanDiscoveredDuringSearch: sum("winnerFromNew"),
      finalPlanDiscoveredAfterHalfBudget: sum("winnerFromLate"),
      incumbentReplacementsOnAdmission: sum("newWinnerUpdates"),
      interruptedAssessments: sum("unfinishedAdmissions"),
      commonScenarioCountsVerified: true,
      maximumRetainedPrefixes: Math.max(...growingSearches.map((t: any) => t.diagnostics.frontierPeak)),
      totalDiscoveryAndBackfillMs: sum("discoveryMs"),
      note: "Deferred beam prefixes resume within the original macro deadline. Only complete action chains are proposed; proposals can also include initially completed chains omitted by the initial candidate cap. Counts do not distinguish these from newly completed chains. A new candidate must finish every historical common scenario before admission; incomplete assessments cannot affect the decision. Evaluation function, terminal scoring and future rollout policy are unchanged. The 64-prefix per first-action/world queue is a memory bound, not a fixed stopping rule or exhaustive search claim.",
    };
  }
  const treeAverage = (field: string) => treeSearches.reduce((n: number, t: any) => n + t.diagnostics[field], 0) / Math.max(1, treeSearches.length);
  if (treeSearches.length) report.treeSearchDiagnostics = {
    algorithm: "UCT over atomic legal actions; sampled chance outcomes; actual actor at each decision",
    searchedDecisions: treeSearches.length,
    totalEvaluations: treeSearches.reduce((n: number, t: any) => n + t.diagnostics.simulations, 0),
    meanEvaluations: treeAverage("simulations"), meanTreeNodes: treeAverage("treeNodes"),
    meanTreeEdges: treeAverage("treeEdges"), meanNewStates: treeAverage("expandedStates"),
    maximumDepth: Math.max(...treeSearches.map((t: any) => t.diagnostics.maxDepth)),
    meanMaximumDepth: treeAverage("maxDepth"),
    linkedChoiceBranches: treeSearches.reduce((n: number, t: any) => n + t.diagnostics.linkedBranches, 0),
    nonExpandingEvaluationsLowerBound: treeSearches.reduce((n: number, t: any) =>
      n + Math.max(0, t.diagnostics.simulations - t.diagnostics.expandedStates), 0),
    rerootedSearches: treeSearches.filter((t: any) => t.diagnostics.reusedVisits > 0).length,
    meanReusedVisits: treeAverage("reusedVisits"),
    note: "Each UCT evaluation follows one tree trajectory then uses the unchanged rollout or a proven exact subtree. Evaluations are not paired-candidate scenario batches. Tree nodes may include future players and chance observations. No fixed complete-plan pool, progressive widening, sequential halving or neural model.",
  };
  report.linkedChoiceDiagnostics = Object.fromEntries(["before", "after"].map(version => {
    const choices = linkedChoices.filter(t => t.version === version);
    const replans = choices.filter(t => t.diagnostics?.replanning === 1 ||
      (t.diagnostics?.replanning === undefined && t.diagnostics?.candidates > 0));
    const mean = (items: any[], field: string) => items.reduce((n, t) => n + (t.diagnostics?.[field] ?? 0), 0) / Math.max(1, items.length);
    for (const t of replans) if (t.diagnostics?.allowanceMs !== undefined) {
      assert.ok(t.diagnostics.allowanceMs <= t.diagnostics.remainingMs + 1e-6);
      assert.ok(t.priorMs + t.diagnostics.allowanceMs <= report.diceBudgetMs + 50);
    }
    return [version, { choices: choices.length,
      zeroSearchChoices: choices.filter(t => t.nodes === 0).length,
      recordedCacheHits: choices.some(t => t.diagnostics?.cacheHit !== undefined)
        ? choices.filter(t => t.diagnostics.cacheHit === 1).length : null,
      replans: replans.length, comparedReplans: replans.filter(compared).length,
      meanReplanCandidates: mean(replans, "candidates"), meanReplanWorlds: mean(replans, "worlds"),
      meanReplanTreeEvaluations: replans.some(isTree) ? mean(replans.filter(isTree), "simulations") : null,
      meanReplanMs: replans.reduce((n, t) => n + t.coreMs, 0) / Math.max(1, replans.length),
      expiredReplans: replans.filter(t => t.diagnostics.reason === 4).length,
    }];
  }));
  writeFileSync(resolve(directory, "linked-choices.json"), JSON.stringify(linkedChoices, null, 2) + "\n");
  report.rootCoverageDiagnostics = Object.fromEntries(["before", "after"].map(version => {
    const decisions = rootDecisions.filter(t => t.version === version);
    const recorded = decisions.filter(t => t.diagnostics?.comparedRoots !== undefined);
    const sum = (items: any[], field: string) => items.reduce((n, t) => n + (t.diagnostics?.[field] ?? 0), 0);
    const legalCount = recorded.reduce((n, t) => n + t.legalFirstActions, 0);
    return [version, {
      searchedDecisions: decisions.length,
      meanLegalFirstActions: decisions.reduce((n, t) => n + t.legalFirstActions, 0) / Math.max(1, decisions.length),
      maximumLegalFirstActions: Math.max(0, ...decisions.map(t => t.legalFirstActions)),
      meanCandidates: sum(decisions, "candidates") / Math.max(1, decisions.length),
      meanWorlds: decisions.some(isTree) ? null : sum(decisions, "worlds") / Math.max(1, decisions.length),
      meanTreeEvaluations: decisions.some(isTree) ? sum(decisions.filter(isTree), "simulations") / decisions.filter(isTree).length : null,
      candidateCountBelowLegal: decisions.filter(t => t.diagnostics.candidates < t.legalFirstActions).length,
      coverageRecordedDecisions: recorded.length,
      meanGeneratedRoots: recorded.length ? sum(recorded, "generatedRoots") / recorded.length : null,
      meanRetainedRoots: recorded.length ? sum(recorded, "retainedRoots") / recorded.length : null,
      meanComparedRoots: recorded.length ? sum(recorded, "comparedRoots") / recorded.length : null,
      comparedRootFraction: legalCount ? sum(recorded, "comparedRoots") / legalCount : null,
      fullComparedCoverage: recorded.filter(t => t.diagnostics.comparedRoots === t.legalFirstActions).length,
      noCompleteComparison: decisions.filter(t => t.diagnostics.candidates > 1 && !compared(t)).length,
      samplingCapStops: decisions.filter(t => t.diagnostics.reason === 2).length,
      exactTerminalStops: decisions.filter(t => t.diagnostics.reason === 5).length,
    }];
  }));
  writeFileSync(resolve(directory, "root-decisions.json"), JSON.stringify(rootDecisions, null, 2) + "\n");
  report.validation = {
    rulesBackend: "C++ only; frozen before/after Wasm both replay every action",
    replayedTransitions, verifiedGames: report.games.length,
    typescriptRuleOracle: false, initialDataFixture: "TypeScript setup data",
  };
  report.evidencePolicy = "No screenshots unless explicitly requested. All games retain component scores, complete action timings, search records and deterministic replays.";
  writeFileSync(resolve(directory, "summary.json"), JSON.stringify(report, null, 2) + "\n");
  const esc = (value: unknown) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const f = (value: number | null) => value === null ? "不适用／未记录" : value.toFixed(2);
  const names = ["优化前冻结版", "通用搜索候选版"];
  const label = (seat: number, game: any) => names[Number(seat === game.currentSeat)];
  const overview = report.games.map((g: any) => `<tr><td>${g.number}</td><td>${g.seed}</td><td>${g.currentSeat}</td><td>${g.baselineScore}</td><td>${g.currentScore}</td><td>${g.currentScore - g.baselineScore}</td><td>${g.winnerVersion === "after" ? "候选版" : "冻结版"}</td><td><a href="${g.replay}">重放</a> · <a href="games/game-${g.number}.json">完整记录</a></td></tr>`).join("");
  const details = report.games.map((g: any) => `<section id="game-${g.number}"><h2>第 ${g.number} 局 · 种子 ${g.seed}</h2><p>青岚：${label(0, g)}；赤松：${label(1, g)}。双方均由 AI 控制。</p><table><tr><th>计分项目</th><th>青岚</th><th>赤松</th></tr>${Object.keys(g.breakdown[0]).map(k => `<tr><td>${esc(k)}</td><td>${g.breakdown[0][k]}</td><td>${g.breakdown[1][k]}</td></tr>`).join("")}<tr><th>合计</th><th>${g.scores[0]}</th><th>${g.scores[1]}</th></tr></table><p><a href="${g.replay}">可重放存档</a> · <a href="games/game-${g.number}.json">全部行动计时、节点及搜索诊断</a></p></section>`).join("");
  const ci = report.strategyDiagnostics.pairedMeanDifference95Interval;
  const linkedTable = `<h2>连锁小选择</h2><p>下面统计同一次骰子行动中的资源、支付与奖励选择；两版走法不同，次数不要求相等。</p><table><tr><th>指标</th><th>冻结版</th><th>候选版</th></tr>${[
    ["小选择次数", "choices"], ["无需展开搜索的选择", "zeroSearchChoices"],
    ["偏离缓存后的重规划", "replans"], ["完成终局比较的重规划", "comparedReplans"],
    ["重规划平均候选", "meanReplanCandidates"], ["重规划平均模拟批次", "meanReplanWorlds"],
    ["UCT 重规划平均新增估值", "meanReplanTreeEvaluations"],
    ["重规划平均耗时（毫秒）", "meanReplanMs"], ["预算耗尽后的回退", "expiredReplans"],
  ].map(([label, field]) => `<tr><td>${label}</td><td>${f(report.linkedChoiceDiagnostics.before[field])}</td><td>${f(report.linkedChoiceDiagnostics.after[field])}</td></tr>`).join("")}</table><p><a href="linked-choices.json">全部小选择：当时待结算效果、资源变化、实际动作、耗时与搜索记录</a>。零节点包含缓存命中及唯一合法动作，不能全部视作缓存命中。各构建只报告其支持的字段，缺失表示未记录。</p>`;
  const rootTable = `<h2>骰子与点位的覆盖</h2><table><tr><th>指标</th><th>冻结版</th><th>候选版</th></tr>${[
    ["实际展开搜索的落骰前决策", "searchedDecisions"], ["平均合法首动作", "meanLegalFirstActions"],
    ["最多合法首动作", "maximumLegalFirstActions"], ["平均候选（平面版为完整链，UCT 为首动作）", "meanCandidates"],
    ["平均完成模拟批次", "meanWorlds"], ["候选总数少于合法首动作的决策", "candidateCountBelowLegal"],
    ["UCT 平均新增轨迹估值", "meanTreeEvaluations"],
    ["平均保留的不同首动作", "meanRetainedRoots"], ["平均完成终局比较的不同首动作", "meanComparedRoots"],
    ["多候选却未完成一批比较", "noCompleteComparison"], ["因固定采样上限停止", "samplingCapStops"],
    ["因仍在比较的候选均已确定终局停止", "exactTerminalStops"],
  ].map(([label, field]) => `<tr><td>${label}</td>${["before", "after"].map(version => `<td>${report.rootCoverageDiagnostics[version][field] === null ? "未记录" : f(report.rootCoverageDiagnostics[version][field])}</td>`).join("")}</tr>`).join("")}</table><p>${report.rootCoverageDiagnostics.after.comparedRootFraction === null ? "候选构建未记录不同首动作覆盖。" : `候选版所有记录合计，完成终局比较的不同首动作数／合法首动作数：${f(report.rootCoverageDiagnostics.after.comparedRootFraction * 100)}%。`}首动作包含合法的骰子＋点位组合和兑换；缓存直接执行的后续步骤不重复算作新搜索。冻结版未记录不同首动作数，不能用候选总数冒充覆盖率。两版对局路线不同，覆盖率用于检查搜索范围，不等同棋力。</p><p><a href="root-decisions.json">每次落骰前搜索的覆盖原始记录</a></p>`;
  const treeTable = report.treeSearchDiagnostics ? `<h2>UCT 搜索树</h2><p>平面基线先固定完整行动链再比较；UCT 在每次迭代中选择、展开一个原子行动分支，再用原有模拟策略估值。UCT 的单条轨迹估值数与基线的全候选情景批次数不能直接比较。确定值来自完整、无随机变化的已求解子树；其他结果均为估计。</p><table><tr><th>指标</th><th>UCT</th></tr>${[
    ["实际树搜索次数", "searchedDecisions"], ["总新增轨迹估值", "totalEvaluations"],
    ["每次搜索平均轨迹估值", "meanEvaluations"], ["每次搜索平均树节点", "meanTreeNodes"],
    ["每次搜索平均新增状态", "meanNewStates"], ["最大显式树深度（原子行动）", "maximumDepth"],
    ["同一骰子行动内新探索的小选择分支", "linkedChoiceBranches"],
    ["至少未新增树节点的估值", "nonExpandingEvaluationsLowerBound"],
    ["复用已探索子树的搜索次数", "rerootedSearches"], ["平均继承的子树访问数", "meanReusedVisits"],
  ].map(([label, field]) => `<tr><td>${label}</td><td>${f(report.treeSearchDiagnostics[field])}</td></tr>`).join("")}</table><p>树节点可能包含后续玩家及随机观察。各节点按实际行动玩家决定选择方向，领取资源和支付不会自动切换决策方。一次估值至多新增一个树节点，估值数减新增状态数提供未展开新节点次数的下界；这类计数不能冒充新走法数量。未引入渐进扩展、Sequential Halving、神经网络或战术特判。</p>` : "";
  const continuationTable = report.continuationDiagnostics ? `<h2>持续发现完整行动方案</h2><table><tr><th>指标</th><th>候选版</th></tr>${[
    ["有候选的搜索次数", "searchedDecisions"], ["初始完整候选合计", "initialCandidates"],
    ["恢复展开的前缀次数", "resumedPrefixes"], ["恢复后展开的原子动作", "expandedAtomicActions"],
    ["初始候选集合外提出的完整方案", "discoveredCompletePlans"], ["补齐共同情景后加入比较的方案", "admittedCompletePlans"],
    ["一半预算后提出的方案", "discoveredAfterHalfBudget"], ["其中完成补评加入比较", "admittedAfterHalfBudget"],
    ["最终选中搜索期间新增方案的决策", "finalPlanDiscoveredDuringSearch"],
    ["最终选中后半段新增方案的决策", "finalPlanDiscoveredAfterHalfBudget"],
    ["新方案加入时更换暂定最佳的次数", "incumbentReplacementsOnAdmission"],
    ["未完成补评、禁止影响选择的方案", "interruptedAssessments"],
    ["最多暂存前缀（各情景峰值之和上界）", "maximumRetainedPrefixes"],
    ["展开与补评总耗时（毫秒）", "totalDiscoveryAndBackfillMs"],
  ].map(([label, field]) => `<tr><td>${label}</td><td>${f(report.continuationDiagnostics[field])}</td></tr>`).join("")}</table><p>新候选必须完成整次行动，并补齐已有候选经历的全部共同随机情景才加入比较。新增候选包括恢复未完成前缀后得到的方案，也包括初始束搜索已完成但未纳入初始候选集合的方案；现有计数不能区分两者，不能冒充首次生成或唯一新状态数量。后半段按该次搜索可用预算的一半划分；选中新方案可能只改变资源／支付后续，不一定改变首动作。每个首动作、每个生成情景最多暂存64个前缀，属于有界束搜索，并未穷尽所有组合。估值、真实终局计分及未来模拟策略保持不变。</p>` : "";
  const policyTable = report.policyLookaheadDiagnostics ? `<h2>完整行动的两层对抗推演</h2><p>每个后续决策先生成最多两条完整行动链，再按实际决策玩家取最大／最小值，比较两层后沿用原有贪心策略模拟到真实终局。连锁奖励不自动切换玩家；使用Alpha-Beta剪枝。初始候选生成、静态估值、隐藏情景采样及共同情景比较保持不变。</p><table><tr><th>指标</th><th>候选版</th></tr>${[
    ["骰子阶段的搜索次数", "searchedDecisions"], ["展开的完整行动层节点", "completedActionTreeNodes"],
    ["叶子终局模拟次数", "terminalPolicyRollouts"], ["比较的完整行动分支", "evaluatedCompleteActionBranches"],
    ["局部行动链未完成时的原策略回退", "incompleteLocalChainFallbacks"], ["Alpha-Beta剪枝次数", "alphaBetaCutoffs"],
  ].map(([label, field]) => `<tr><td>${label}</td><td>${f(report.policyLookaheadDiagnostics[field])}</td></tr>`).join("")}</table><p>计数包含尚未完成整批共同情景的工作，不能当作唯一新状态或整批样本数量。没有战术特判、神经网络或原子动作UCT。<a href="lookahead.test.ts">冻结候选测试</a> · <a href="policy-reference.cpp">C++完整枚举对照</a>。</p>` : "";
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 通用搜索对照验证</title><style>body{font:16px/1.65 system-ui;max-width:1100px;margin:auto;padding:28px;color:#263f35;background:#f5f2e9}section{padding:20px;background:white;margin:22px 0}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:9px;border-bottom:1px solid #ddd;text-align:right}th:first-child,td:first-child{text-align:left}a{color:#245e59}code{overflow-wrap:anywhere}.note{padding:14px;background:#eee6d4}</style><h1>通用搜索候选版 · 对战验证</h1><p>${report.completed} 局，${report.pairs} 个种子，每个种子交换座位。${report.difficulty}，每次完整骰子行动共用 ${report.diceBudgetMs / 1000} 秒预算，允许提前结束。没有按结果筛选；全部对局提供逐项计分和重放，不生成截图。</p>${report.acceptance ? `<p class="note">采纳状态：${esc(({ "not-adopted": "未采纳", "adopted-exploratory": "保留为试验性默认", "coverage-experiment": "搜索覆盖试验，棋力提升未通过验证" } as Record<string, string>)[report.acceptance] ?? report.acceptance)}。${esc(report.acceptanceReason ?? "")}</p>` : ""}<table><tr><th>指标</th><th>冻结版</th><th>候选版</th></tr><tr><td>胜局（同分按规则裁定）</td><td>${report.before.wins}/${report.completed}</td><td>${report.after.wins}/${report.completed}</td></tr><tr><td>平均终局分</td><td>${f(report.before.meanScore)}</td><td>${f(report.after.meanScore)}</td></tr><tr><td>最低／最高分</td><td>${report.before.minimumScore}／${report.before.maximumScore}</td><td>${report.after.minimumScore}／${report.after.maximumScore}</td></tr><tr><td>完整行动平均耗时（秒）</td><td>${f(report.before.diceCoreMs.mean / 1000)}</td><td>${f(report.after.diceCoreMs.mean / 1000)}</td></tr><tr><td>完整行动最大耗时（秒）</td><td>${f(report.before.diceCoreMs.max / 1000)}</td><td>${f(report.after.diceCoreMs.max / 1000)}</td></tr><tr><td>超预算 50ms 的行动</td><td>${report.before.diceActionsOverBudget}</td><td>${report.after.diceActionsOverBudget}</td></tr></table><p>候选版−冻结版的平均分差：${f(mean)} 分。${ci ? `按五组独立种子计算的近似 95% t 区间：[${f(ci[0])}, ${f(ci[1])}] 分。` : ""}组内两局相关，小样本只作探索验证，不据此宣称普遍棋力提升。</p>${treeTable}${continuationTable}${policyTable}${rootTable}${linkedTable}<h2>全部结果</h2><table><tr><th>局</th><th>种子</th><th>候选席位</th><th>冻结版分数</th><th>候选分数</th><th>分差</th><th>胜者</th><th>证据</th></tr>${overview}</table><h2>搜索诊断</h2><p>${report.treeSearchDiagnostics ? `UCT 的候选字段指首动作数，批次字段不适用；树统计见上表。开局及轮末的平面搜索 ${flatSearched.length} 次，平均完整候选 ${f(flatAverage("candidates"))}，平均完整情景批次 ${f(flatAverage("worlds"))}。` : `有候选的搜索 ${searched.length} 次，平均候选 ${f(average("candidates"))}，平均完成情景批次 ${f(average("worlds"))}。`}多候选但未完成比较 ${report.strategyDiagnostics.noCompleteComparisonDecisions} 次。记录保留生成情景数、淘汰数量与停止原因。各构建只报告其支持的字段，缺失表示未记录。</p><p>本报告使用冻结的前后两份 C++ 核心逐步重放全部存档，并核对每局七项计分；不使用 TS 规则裁判。规则未为策略修改。</p><p><a href="summary.json">全部数据</a> ${report.validationFile ? ` · <a href="${esc(report.validationFile)}">测试与恢复检查</a>` : ""} · <a href="selection.json">预定种子与座位</a> · <a href="protocol.json">协议及用户要求更新</a> · <a href="before.wasm">冻结版 Wasm</a> · <a href="after.wasm">候选 Wasm</a> · <a href="candidate-source.cpp">候选源码</a> · <a href="strategy.patch">源码差异</a>${report.treeSearchDiagnostics ? ` · <a href="uct.test.ts">归档 UCT 针对性测试</a>` : ""}${report.continuationDiagnostics ? ` · <a href="continuation.test.ts">冻结候选回归测试</a>` : ""} · <a href="wasm-build.json">构建清单</a></p><p>冻结版 <code>${report.baselineSha256}</code><br>候选版 <code>${report.currentSha256}</code></p>${details}</html>`;
  writeFileSync(resolve(directory, "index.html"), html);
  console.log(JSON.stringify({ report: resolve(directory, "index.html"), games: report.completed, wins: report.after.wins, meanDifference: mean, diagnostics: report.strategyDiagnostics }));
}
