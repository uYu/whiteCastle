import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'outputs/policy-generalization-20261105');
const run = resolve(process.argv[3] ?? 'outputs/policy-interaction-20261105');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const fits = read(resolve(root, 'fits/generalization.json'));
const stability = read(resolve(root, 'stability/stability-analysis.json'));
const representation = read(resolve(root, 'representation/representation-audit.json'));
const intervals = read(resolve(root, 'stability/paired-regret-intervals.json'));
const fixture = read(resolve(root, 'fixtures/summary.json'));
const fixtureValidation = read(resolve(root, 'fixtures/validation.json'));
const archive = read(resolve(run, 'archive-validation.json'));
assert.equal(intervals.inputSha256, createHash('sha256').update(readFileSync(resolve(root, 'fits/generalization.json'))).digest('hex'));
assert.equal(archive.games, 30);
assert.equal(archive.policyUpdates, 3);
assert.equal(stability.games, 30);
assert.equal(representation.passed, true);
assert.equal(stability.allModelAndCoreHashesContinuous, true);
assert.equal(stability.allAdamUpdatesRecomputed, true);
const runLink = relative(root, run);
const labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const name = head => head === 'bilinear-tanh' ? '状态×动作交互头 v2' : '加性头 v1';
const f3 = value => value.toFixed(3);
const fitRows = fits.fits.map(row => `<tr><td>${name(row.head)}</td><td>${row.trainingSeeds.length}</td><td>${f3(row.evaluations.allValidation.expectedRegret)}</td><td>${f3(row.evaluations.ood.expectedRegret)}</td><td>${(100 * row.evaluations.allValidation.bestMass).toFixed(1)}%</td></tr>`).join('');
const contrastRows = intervals.contrasts.map(row => `<tr><td>${name(row.before.head)} ${row.before.training} → ${name(row.after.head)} ${row.after.training}</td><td>${row.cohort === 'ood' ? '监督留出 10' : '验证 33'}</td><td>${f3(row.meanPairedDifferenceAfterMinusBefore)}</td><td>[${f3(row.percentile95.low)}, ${f3(row.percentile95.high)}]</td></tr>`).join('');
const updateRows = stability.generations.map(row => `<tr><td>${row.generation}</td><td>${row.selectedStepMultiplier}</td><td>${row.post.weightedKLOldToNew.toFixed(6)}</td><td>${(100 * row.post.weightedProbabilityTotalVariation).toFixed(2)}%</td><td>${row.pre.normalizedEntropy.toFixed(6)} → ${row.post.postNormalizedEntropy.toFixed(6)}</td></tr>`).join('');
const actorRows = fits.actorTerminalDiagnostics.map(row => {
  const end = row.evaluations.allValidation;
  return `<tr><td>${row.generation}</td><td>${f3(end.expectedRegret)}</td><td>${(100 * end.bestMass).toFixed(2)}%</td><td>${end.normalizedEntropy.toFixed(6)}</td></tr>`;
}).join('');
const scoreSections = [1, 2, 3].map(generation => {
  const rows = archive.scores.filter(game => game.generation === generation).map(game => `<details><summary>种子 ${game.seed} · ${game.scores.join(' / ')}</summary><p><a href="${runLink}/${game.replay}">C++可重放存档</a></p><table><tr><th>项目</th><th>席位0</th><th>席位1</th></tr>${labels.map((label, i) => `<tr><td>${label}</td><td>${game.components[0][i]}</td><td>${game.components[1][i]}</td></tr>`).join('')}<tr><th>总分</th><td>${game.scores[0]}</td><td>${game.scores[1]}</td></tr></table></details>`).join('');
  return `<section><h2>第 ${generation} 批：全部十局${generation > 1 ? '（本轮新增）' : ''}</h2>${rows}</section>`;
}).join('');
const fixedInitial = stability.fixedCandidateDistribution[0].meanAcrossBatches;
const fixedFinal = stability.fixedCandidateDistribution.at(-1).meanAcrossBatches;
const result = {
  scope: 'Fixed C++ terminal generalization diagnostics and three consecutive on-policy updates; no playing-strength evaluation',
  newTrainingGames: 20, totalTrainingGames: archive.games, policyUpdates: archive.policyUpdates,
  heldoutScope: { supervised: 'validation33 and new-source10 are not used for diagnostic fitting; no epoch/model selection',
    actor: 'Only historical validation33 is held out from actual actor updates. New-source10 is actor training-source data.' },
  fits: fits.fits.map(row => ({ head: row.head, trainingGames: row.trainingSeeds.length,
    validationRegret: row.evaluations.allValidation.expectedRegret, supervisedOODRegret: row.evaluations.ood.expectedRegret })),
  sameStateConflictingActionFeatureGroups: representation.sameStateCollision.conflictingMarginGroups,
  withinRootEquivalentEndpointFraction: representation.labelIrrelevantSequenceVariation.withinRootRedundantCandidateFraction,
  orderSensitiveSameBagGroups: representation.orderCannotBeDiscarded.sameBagGroupsWithDifferentMargins,
  fixedCandidateDistribution: { initial: fixedInitial, final: fixedFinal },
  nextExperiment: 'Within each legal first action, deduplicate only exactly equivalent public endpoints of chance-free completed chains. Preserve ordered features and all first actions; never use sampled revealed cards or terminal labels to choose representatives. Test this as a separately frozen experiment.',
  sources: { fits: 'fits/generalization.json', intervals: 'stability/paired-regret-intervals.json', representation: 'representation/representation-audit.json',
    stability: 'stability/stability-analysis.json', trainingReplayCheck: `${runLink}/archive-validation.json`, fixtureCheck: 'fixtures/validation.json' }
};
writeFileSync(resolve(root, 'findings.json'), JSON.stringify(result, null, 2) + '\n');
writeFileSync(resolve(root, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>策略训练：泛化与连续更新</title><style>body{font:16px/1.7 system-ui;max-width:1180px;margin:30px auto;padding:20px;background:#f5f3eb;color:#213c36}section{background:white;margin:22px 0;padding:20px}table{width:100%;border-collapse:collapse}th,td{padding:7px;text-align:right;border-bottom:1px solid #ddd}td:first-child,th:first-child{text-align:left}details{padding:10px 0}a{color:#25624e}.lead{font-size:20px}</style>
<h1>策略训练：泛化与连续更新</h1><p class="lead">新增 20 局、累计 30 局。三次更新连续生效；扩大训练样本后，新策略头在固定终局验证上有改善。完整对局棋力仍未验证。</p>
<p><a href="findings.json">结果摘要数据</a> · <a href="${runLink}/index.html">30局完整训练报告</a> · <a href="${runLink}/all-game-scores.csv">30局七项计分CSV</a> · <a href="${runLink}/archive-validation.json">全部C++重放核验</a></p>
<section><h2>1. 更新在后续采样中保留下来了</h2><p>沿用同一份冻结代码和配置，完成两批新鲜十局。每批输入权重固定、只更新一次；完整骰子行动 2 秒、连锁共享余额。三次参数、Adam moment/step、模型与 Wasm 哈希链全部独立复算通过，后续 C++ 行为概率与 Python 推理最大误差约 1.87×10⁻⁹。</p><table><tr><th>代</th><th>步长倍数</th><th>KL旧→新</th><th>概率总变差</th><th>归一化熵（1为均匀）</th></tr>${updateRows}</table><p>将四份模型放到完全相同的 730 个已存候选局面上重算，最高概率／均匀概率从 ${fixedInitial.maxProbUniformRatio.toFixed(3)} 升至 ${fixedFinal.maxProbUniformRatio.toFixed(3)}。偏好确实累积，仍在广泛探索。<a href="stability/stability-analysis.json">全部复算和每局分数</a>。</p></section>
<section><h2>2. 更多数据改善了新头的终局泛化</h2><p>固定 100 个历史自然末手，按预先的种子规则分为 67 训练、33 验证；原 24／12 个自然样本逐项不变。另取新自弈首十局末手作为监督拟合的留出组。110 个局面、${Object.values(fixture.terminalCandidateCounts).reduce((a,b)=>a+b,0).toLocaleString()} 条保留的无揭示真终局链，均由 C++ 生成与计分；1,825 个合法首动作全有生成前缀，其中 1,622 个有确定终局标签，其余涉及揭示或未完成前缀，不给伪标签。</p><p>四组实验使用相同初始参数、学习率及 300 次 Adam 更新；扩大训练组用了更多标签和计算。固定最终轮数，不按验证或留出结果选参数。下表是相对保留候选最优分差的期望失分，越低越好，不能等同于完整对局失分。</p><table><tr><th>策略头</th><th>训练种子数</th><th>验证33期望失分</th><th>监督留出10期望失分</th><th>验证33最优选择概率</th></tr>${fitRows}</table><p>v2 从 24 扩到 67 个训练种子，验证期望失分 1.946 → 1.278，改善 0.668 分；同种子配对 bootstrap 描述区间支持同向改善。额外十局也同向，但区间跨零。说明小样本是值得重视的因素，尚未确认完整棋力提升。<a href="fits/index.html">逐组详细结果、训练过程</a> · <a href="fits/protocol.json">固定协议</a>。</p><details><summary>全部六项配对差及95%描述区间（负为改善）</summary><table><tr><th>比较</th><th>组</th><th>变化</th><th>95%区间</th></tr>${contrastRows}</table><p>固定随机种子、10,000次按源种子配对重采样。单初始化，六项区间未做多重比较校正，不包含重新训练／换初始化的变动，不作模型选择。<a href="stability/paired-regret-intervals.json">每种子差值</a>。</p></details></section>
<section><h2>3. 表示中存在冗余，但未发现完全不可区分冲突</h2><p>原 7,906 条候选中，没有同一状态下动作特征全向量相同而真实得分不同的冲突；12 个公开资源改动全部保留在状态输入里。这排除了这些已测样本中的直接全向量混叠，不能证明整个编码没有问题。</p><p>同一合法首动作内，3,895 条候选可归到已出现的精确 C++ 终点，约占 49.27%；它们常只是小选择的顺序或长度不同。另有 42 组候选使用相同动作集合却因顺序不同而得分不同，因此不能用无序动作集合替代原序列。<a href="representation/representation-audit.json">完整表示诊断及复现脚本</a>。</p><p>下一项明确实验是按同一首动作去重确定性、已完成行动链的等价公开终点，保留顺序特征和所有首动作。揭示边界不能依据实际抽到的牌或隐藏未来终点去重；代表走法不能按终局标签挑选。此变更尚未写入当前冻结训练运行。</p></section>
<section><h2>4. 实际自弈策略目前只显示轻微改善</h2><p>下表仅用从未进入实际 actor 更新的 33 个历史验证末手做离线诊断；初始至第3次更新的期望失分 4.374 → 4.213，幅度有限，仍接近均匀采样。监督拟合模型没有用于自弈初始化。新首十局是监督拟合的留出组，但实际 actor 已用其训练，不能将其当作 actor 泛化证据。</p><table><tr><th>更新次数</th><th>验证33期望失分</th><th>最优候选概率</th><th>归一化熵</th></tr>${actorRows}</table><p>本轮没有固定对手对战；不同批次自弈分数不作棋力对比。</p></section>
<section><h2>核验与全部材料</h2><p>30 局共 ${archive.cppTransitions.toLocaleString()} 次 C++ 状态转移、540 次完整骰子行动、730 个策略决策全部通过；七项计分、合法首动作覆盖与共享预算一致，最大 C++ 完整行动 ${archive.maximumCoreMs.toFixed(2)} ms。扩展样本另核验 110 局、21,931 个生成前缀及17,958条终局链。生产规则源码及正式游戏核心未变，不生成截图。</p><p><a href="fixtures/index.html">全部110个来源对局的七项计分与重放副本</a> · <a href="fixtures/validation.json">固定样本核验</a> · <a href="fits/interpretation.json">监督留出与actor训练来源的范围说明</a></p></section>
${scoreSections}</html>`);
console.log(resolve(root, 'index.html'));
