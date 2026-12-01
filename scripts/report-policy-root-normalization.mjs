import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'outputs/policy-root-normalization-20261105');
const read = file => JSON.parse(readFileSync(resolve(root, file), 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const mechanism = read('verification/report.json'), audit = read('analysis/training-audit.json');
const updatedHeldout = read('analysis/updated-heldout-33.json');
assert.equal(mechanism.passed, true); assert.equal(audit.passed, true);
assert.equal(mechanism.candidatesFeaturesRawLogitsUnchanged, true); assert.equal(mechanism.rootCoverageUnchanged, true);
assert.equal(audit.commonInitialJsonAndOrdinalRandomStreams, true);
const labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const arms = ['control', 'candidate'].map(directory => {
  const validation = read(`${directory}/archive-validation.json`), metrics = read(`${directory}/checkpoints/generation-0001/training-metrics.json`);
  assert.equal(validation.passed, true); assert.equal(validation.games, 10); assert.equal(validation.scores.length, 10);
  const games = validation.scores.map(game => {
    const replay = isAbsolute(game.replay) ? relative(root, game.replay) : `${directory}/${game.replay}`;
    assert.equal(sha(readFileSync(resolve(root, replay))), game.replaySha256);
    assert.deepEqual(game.components.map(row => row.reduce((n, value) => n + value, 0)), game.scores);
    return { ...game, replay };
  });
  const source = audit[directory], entropyRatio = source.gradientDecompositionL2.candidateEntropyTerm / source.gradientDecompositionL2.rewardOnly;
  const componentMeans = labels.map((_, i) => games.flatMap(game => game.components).reduce((sum, row) => sum + row[i], 0) / 20);
  return { directory, label: directory === 'control' ? 'flat-v1' : 'root-mean-exp-v1', validation, metrics, audit: source, games,
    mean: games.flatMap(game => game.scores).reduce((sum, value) => sum + value, 0) / 20, componentMeans, entropyRatio };
});
assert.equal(arms[0].metrics.inputModelSha256, arms[1].metrics.inputModelSha256);
assert.deepEqual(arms.map(arm => arm.mean), [20.05, 17.05]);
const f = (number, precision = 3) => Number(number).toFixed(precision), pct = number => `${f(number * 100, 2)}%`;
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const conditional = mechanism.conditionalDiagnostics;
const overnightText = process.argv.find(arg => arg.startsWith('--overnight='))?.slice(12);
const overnight = overnightText ? resolve(overnightText) : undefined;
const overnightLink = overnight && existsSync(resolve(overnight, 'index.html')) ? relative(root, resolve(overnight, 'index.html')) : undefined;
const reviewPath = resolve(root, 'analysis/version-selection-review.json');
const review = existsSync(reviewPath) ? JSON.parse(readFileSync(reviewPath, 'utf8')) : undefined;
const findings = {
  scope: 'Same-state probability mechanism plus two ten-game self-play sampling branches; no playing-strength claim',
  formula: mechanism.formula,
  controlledChange: { candidatePolicy: 'root-deterministic-endpoint-v1', before: 'flat-v1', after: 'root-mean-exp-v1',
    sameInitialJson: true, initialModelSha256: arms[0].metrics.inputModelSha256, candidatesFeaturesRawLogitsUnchanged: true },
  mechanism: { positions: mechanism.positions, temperatures: mechanism.temperaturesChecked, maxProbabilityError: mechanism.maximumProbabilityError,
    means: mechanism.means, conditionalDiagnostics: conditional, nativeFormula: mechanism.nativeFormula,
    naturalEqualCountPositions: mechanism.allEqualCountStates, zeroLogitUnequalCountPositions: mechanism.zeroLogitUnequalCountPositions },
  tests: { pythonMathematics: 22, focusedIntegration: 4, cppNativePropertyCases: mechanism.nativeFormula.cases,
    focusedCommand: mechanism.reproduce?.focusedTestCommand },
  sampling: arms.map(arm => ({ arm: arm.directory, probabilityPolicy: arm.label, games: 10, descriptivePerPlayerMeanScore: arm.mean,
    componentMeans: Object.fromEntries(labels.map((label, i) => [label, arm.componentMeans[i]])), optimizerStep: arm.metrics.optimizerStep,
    cleanAdam: arm.audit.cleanAdam, updateAccepted: arm.metrics.updateAccepted, selectedStepMultiplier: arm.metrics.stepCalibration.selectedStepMultiplier,
    candidateKL: arm.metrics.weightedKLOldToNew, rootKL: arm.metrics.weightedRootKLOldToNew,
    candidateEntropy: { pre: arm.metrics.entropy, post: arm.metrics.postEntropy }, rootEntropy: { pre: arm.metrics.rootEntropy, post: arm.metrics.postRootEntropy },
    candidateNormalizedEntropy: { pre: arm.metrics.normalizedEntropy, post: arm.metrics.postNormalizedEntropy },
    rootNormalizedEntropy: { pre: arm.metrics.rootNormalizedEntropy, post: arm.metrics.postRootNormalizedEntropy },
    entropyGradientRelativeToRewardL2: arm.entropyRatio, gamesWithCompleteSevenComponentScores: arm.games })),
  audit: { allDeclarationsConsistent: arms.every(arm => arm.audit.allDeclarationsConsistent),
    allLegalRootsRepresented: arms.every(arm => arm.audit.allLegalRootsRepresented), commonOrdinalRandomPairs: audit.overlappingOrdinalRngPairsChecked,
    maxCppPythonProbabilityResidual: Math.max(...arms.map(arm => arm.audit.maxLoggedProbabilityResidual)),
    maxAdamMomentResidual: Math.max(...arms.map(arm => arm.audit.maxAdamMomentResidual)),
    maxParameterUpdateResidual: Math.max(...arms.map(arm => arm.audit.maxParameterUpdateResidual)),
    sharedBudget: arms.map(arm => ({ arm: arm.directory, ...arm.audit.sharedBudget })) },
  updatedHeldout: { positions: updatedHeldout.positions, oldValidationNotUsedInCurrentActorUpdates: updatedHeldout.oldValidationNotUsedInCurrentActorUpdates,
    candidatePoolsUnchangedBeforeAfter: updatedHeldout.candidatePoolsUnchangedBeforeAfter, means: updatedHeldout.means, limitations: updatedHeldout.limitations },
  interpretation: [
    'Root mean-exp removes candidate-count root prior but does not learn which root is good.',
    'Conditional terminal expected regret worsened from 4.170119 to 4.656572; unlabelled chance/partial candidates were not assigned zero.',
    'Both ten-game score distributions precede their respective Adam updates and describe sampling; they are neither a head-to-head win rate nor a strength-based selection criterion.',
    'After trajectories diverge, cross-arm entropy and loss summarize different state/candidate distributions.',
    'Candidate-level entropy coefficient remains 0.01 and can encourage roots with more candidates; entropy normalization or source credit changes were not added in this experiment.'
  ],
  overnightPlan: { userAuthorizedHours: 20, status: overnightLink ? 'dashboard available; consult linked runtime status' : 'planned; runtime dashboard not linked until it exists',
    recommendedHead: 'bilinear-tanh', recommendedCandidatePolicy: 'prefix-v1', recommendedProbabilityPolicy: 'flat-v1',
    recommendedInitialization: 'Original actor generation-0003 parameter values, not either one-batch experimental output', calibration: true,
    rationale: 'Prefer the configuration with three audited stable updates and held-out actor diagnostics; deduplication and root normalization have mechanism correctness but no demonstrated held-out return benefit. Do not choose by the two ten-game means.',
    trainingActionBudgetMs: 2000, batchGames: 10, opponentPolicy: 'selfplay-only', optionalIndependentReview: review ?? null,
    ...(overnightLink ? { dashboard: overnightLink } : {}) },
  sources: { mechanism: 'verification/report.json', mathematicalCases: 'verification/formula-cases.json', audit: 'analysis/training-audit.json',
    updatedHeldout: 'analysis/updated-heldout-33.json', independentSelectionReview: 'analysis/version-selection-review.json',
    controlArchive: 'control/archive-validation.json', candidateArchive: 'candidate/archive-validation.json' }
};
writeFileSync(resolve(root, 'findings.json'), JSON.stringify(findings, null, 2) + '\n');
const mechanismRows = [
  ['首动作概率到均匀分布的 TV', mechanism.means.actualRootUniformTVFlat, mechanism.means.actualRootUniformTVNormalized],
  ['首动作熵（nats）', mechanism.means.flatRootEntropy, mechanism.means.normalizedRootEntropy],
  ['候选熵（nats）', mechanism.means.flatCandidateEntropy, mechanism.means.normalizedCandidateEntropy],
  ['实际终局候选概率质量', conditional.flatConditional.terminalMass, conditional.normalizedConditional.terminalMass],
  ['条件终局期望失分', conditional.flatConditional.conditionalExpectedRegret, conditional.normalizedConditional.conditionalExpectedRegret],
].map(([label, before, after]) => `<tr><td>${label}</td><td>${f(before, 6)}</td><td>${f(after, 6)}</td></tr>`).join('');
const updateRows = arms.map(arm => `<tr><td>${arm.label}</td><td>${f(arm.mean, 2)}</td><td>${arm.metrics.stepCalibration.selectedStepMultiplier}</td><td>${f(arm.metrics.weightedKLOldToNew, 6)}</td><td>${f(arm.metrics.weightedRootKLOldToNew, 6)}</td><td>${f(arm.metrics.entropy)} → ${f(arm.metrics.postEntropy)}</td><td>${f(arm.metrics.rootEntropy)} → ${f(arm.metrics.postRootEntropy)}</td><td>${pct(arm.entropyRatio)}</td></tr>`).join('');
const gameTables = arms.map(arm => `<section><h2>${arm.label}：全部十局逐项计分</h2><p><a href="${arm.directory}/all-game-scores.csv">计分CSV</a> · <a href="${arm.directory}/archive-validation.json">C++重放核验</a></p>${arm.games.map(game => `<details data-game-arm="${arm.directory}" data-seed="${game.seed}"><summary>种子 ${game.seed} · ${game.scores.join(' / ')}</summary><p><a href="${escape(game.replay)}">可重放存档</a></p><table><tr><th>项目</th><th>席位0</th><th>席位1</th></tr>${labels.map((label, i) => `<tr><td>${label}</td><td>${game.components[0][i]}</td><td>${game.components[1][i]}</td></tr>`).join('')}<tr><th>总分</th><td>${game.scores[0]}</td><td>${game.scores[1]}</td></tr></table></details>`).join('')}</section>`).join('');
const overnightParagraph = overnightLink ? `<p><a href="${escape(overnightLink)}">已创建的20小时运行面板</a>（实时状态以面板为准）。</p>` : '<p>用户已授权20小时续训。运行目录及面板由主任务创建后补上真实链接；这里仅记录建议配置。</p>';
const heldout = updatedHeldout.means;
const heldoutSection = `<section><h2>更新后的独立旧33局面：稳定，但没有迁移新机制的收益证据</h2><p>这33个历史局面没有进入本次actor更新；各臂更新前后候选前缀和边界逐项相同，使用C++已核验的终局标签。只比较各臂同候选池内更新前后，仍属于条件终局诊断。</p><table><tr><th>配置</th><th>更新前条件失分</th><th>更新后条件失分</th><th>留出候选更新KL</th><th>留出首动作更新KL</th></tr><tr><td>原gen3 prefix/flat参考</td><td>${f(heldout.prefixFlatGen3.conditionalExpectedRegret, 6)}</td><td>未更新</td><td>—</td><td>—</td></tr><tr><td>endpoint/flat</td><td>${f(heldout.flatBefore.conditionalExpectedRegret, 6)}</td><td>${f(heldout.flatUpdated.conditionalExpectedRegret, 6)}</td><td>${f(heldout.flatUpdated.candidateKLOldToNew, 6)}</td><td>${f(heldout.flatUpdated.rootKLOldToNew, 6)}</td></tr><tr><td>endpoint/root-mean-exp</td><td>${f(heldout.rootBefore.conditionalExpectedRegret, 6)}</td><td>${f(heldout.rootUpdated.conditionalExpectedRegret, 6)}</td><td>${f(heldout.rootUpdated.candidateKLOldToNew, 6)}</td><td>${f(heldout.rootUpdated.rootKLOldToNew, 6)}</td></tr></table><p>两臂各自在未用局面略有改善，但endpoint/flat仅接近原gen3参考，root归一化仍高约${f(heldout.rootUpdated.conditionalExpectedRegret - heldout.prefixFlatGen3.conditionalExpectedRegret)}分。prefix与endpoint的候选池不同，跨模式数值只能辅助判断；单初始化、单次十局更新不足以给出持久棋力排名。</p><p><a href="analysis/updated-heldout-33.json">逐局面更新后留出诊断</a> · <a href="analysis/version-selection-review.json">20小时起点独立复核</a></p></section>`;
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>首动作概率归一化实验</title><style>body{font:16px/1.7 system-ui;max-width:1200px;margin:30px auto;padding:20px;background:#f5f3eb;color:#213c36}section{background:white;padding:20px;margin:22px 0}table{border-collapse:collapse;width:100%}th,td{text-align:right;padding:7px;border-bottom:1px solid #ddd}td:first-child,th:first-child{text-align:left}a{color:#25624e}details{padding:10px 0}.lead{font-size:20px}code{overflow-wrap:anywhere}</style>
<h1>首动作概率归一化实验</h1><p class="lead">候选数量造成的首动作先验已消除，但本轮条件终局选择未改善。保留实验开关，20小时续训优先采用已验证稳定的原配置。</p><p><a href="findings.json">汇总数据</a> · <a href="verification/index.html">110局面机制核验</a> · <a href="verification/REPRODUCE.txt">冻结构建与复验命令</a> · <a href="analysis/training-audit.json">完整训练审计</a></p>
<section><h2>唯一改动：同首动作内取平均 exp(logit)</h2><p>两臂均使用 <code>root-deterministic-endpoint-v1</code> 候选及相同 gen3 参数、完整输入JSON和策略采样随机数。对候选 i，首动作 r 的候选数为 n(r)，新概率为 <code>P(i) ∝ exp(rawlogit(i)/T) / n(r)</code>；实现用公共最大值稳定化。原 <code>flat-v1</code> 不除候选数。T=0 两者都保留“首个最大 raw logit”贪心定义。</p><p>因此零 logits 时每个首动作的总概率相等；将一个首动作的整组候选复制，不改变该组总概率；所有首动作的候选数相等时与原 softmax 相同。原始 logits、动作特征、行动链顺序、规则和终局回报均未改变，网络没有获得终点输入。</p></section>
<section><h2>110个固定自然局面：机制正确，条件指标更差</h2><p>固定相同 width/count/maxNodes/salt 和零时钟；T=1、0.7、0 的候选、特征、raw logits 和首动作覆盖逐项一致。C++ 与独立公式最大概率误差 ${mechanism.maximumProbabilityError.toExponential(3)}。110 个零 logits C++ 局面的首动作总质量均等；自然数据全部候选数不等，等候选数性质由单独 native C++ 用例验证。5 个 native 性质用例、22 项训练数学测试及4项针对性检查通过。</p><table><tr><th>110局面等权均值</th><th>flat-v1</th><th>root-mean-exp-v1</th></tr>${mechanismRows}</table><p>首动作概率 TV 平均 ${pct(mechanism.means.rootMassTV)}。<strong>条件期望失分 ${f(conditional.flatConditional.conditionalExpectedRegret)} → ${f(conditional.normalizedConditional.conditionalExpectedRegret)}，变差 ${f(conditional.normalizedConditional.conditionalExpectedRegret - conditional.flatConditional.conditionalExpectedRegret)} 分。</strong>这里只在没有随机揭示且实际到达 Over 的候选中按概率重新归一化；无标签的揭示／未完成前缀没有记作零分。这个指标不代表完整 actor 或完整对局棋力。</p></section>
<section><h2>两臂各十局：完整留档，采样均分不用于选版</h2><p>预定种子4800000–4800009，每次完整骰子行动2秒，连锁选择共享余额。每臂从同一份更新前参数采样十局，再各进行一次干净 Adam 更新，均选择3倍步长。单人均分 ${f(arms[0].mean, 2)}／${f(arms[1].mean, 2)} 只描述两种采样轨迹；这不是双方对战，也不是后续 Adam 更新导致的得分差。</p><table><tr><th>分支</th><th>单人均分</th><th>步长倍数</th><th>候选更新KL</th><th>首动作更新KL</th><th>候选熵 前→后</th><th>首动作熵 前→后</th><th>熵梯度/回报梯度 L2</th></tr>${updateRows}</table><p>候选级与首动作级熵、KL分开保存；表中更新KL为旧策略到本次新策略，不能与“当前策略到均匀分布”的KL混用。轨迹分叉后两臂访问的状态不同，不能把跨臂熵或损失当作同状态因果比较。</p><p>全部20局合法动作、七项计分和共享预算通过 C++ 重放；${audit.overlappingOrdinalRngPairsChecked} 个重叠序号的策略随机数一致。梯度、Adam和更新参数独立复算通过，最大参数误差 ${findings.audit.maxParameterUpdateResidual.toExponential(3)}，最大行为概率误差 ${findings.audit.maxCppPythonProbabilityResidual.toExponential(3)}。</p></section>
${heldoutSection}<section><h2>仍保留的限制与20小时安排</h2><p>熵系数继续为候选级 <code>0.01</code>，没有改成首动作级熵。候选级熵在组内近似均匀时包含 <code>P(r)·log n(r)</code>，仍可能鼓励候选较多的首动作；本次归一化没有消除这个训练目标偏向。熵项梯度L2相对回报项为 ${pct(arms[0].entropyRatio)}／${pct(arms[1].entropyRatio)}，这是范数比较，不等于两个方向同向贡献，不能据此宣称熵项决定了整次更新。</p><p>20小时起点建议为 <strong>v2 bilinear-tanh + prefix-v1 + flat-v1 + 步长校准 + 原 gen3 参数</strong>，在新目录使用干净Adam，保持每批十局、2秒完整行动预算、当前模型纯自弈和完整归档。理由是此前三批更新和留出诊断已有稳定性证据；去重与归一化的机制正确，但尚未显示留出收益。不会因本轮20.05／17.05均分挑选模型，也不使用诊断监督拟合权重替换 actor。</p>${overnightParagraph}<p>去重与首动作归一化继续作为显式实验开关，正式默认 AI 不会因这些试验自动切换。后续应把训练稳定性、候选／首动作概率和独立留出指标同时记录，再决定是否迁入新的概率机制。</p></section>
${gameTables}</html>`;
writeFileSync(resolve(root, 'index.html'), html);
const links = [...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]);
for (const link of links) if (!/^(https?:|#)/.test(link)) assert.ok(existsSync(resolve(root, link)), `Broken report link: ${link}`);
assert.equal([...html.matchAll(/data-game-arm=/g)].length, 20);
const check = { passed: true, report: 'index.html', gameTables: 20, localLinks: links.length, allLinksExist: true,
  allGameReplayHashesChecked: true, allSevenComponentTotalsChecked: true };
writeFileSync(resolve(root, 'report-validation.json'), JSON.stringify(check, null, 2) + '\n');
console.log(JSON.stringify({ root, means: arms.map(arm => arm.mean), ...check }));
