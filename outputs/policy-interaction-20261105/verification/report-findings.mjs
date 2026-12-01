import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const validation = read(resolve(root, 'archive-validation.json'));
const metrics = read(resolve(root, 'checkpoints/generation-0001/training-metrics.json'));
const probe = read(resolve(root, '../policy-learning-probe-20261105/fit-reported/learning-probe.json'));
const strict = read(resolve(root, '../policy-learning-probe-20261105/single-field-search-summary.json'));
const inference = read(resolve(root, 'verification/updated-policy-inference.json'));
const labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const diagnosticRows = probe.results.flatMap(result => ['train', 'validation'].map(split => {
  const row = result[split];
  return `<tr><td>${result.head}</td><td>${split} (${row.positions})</td><td>${(row.bestMass * 100).toFixed(2)}%</td><td>${row.expectedRegret.toFixed(3)}</td><td>${row.greedyRegret.toFixed(3)}</td></tr>`;
})).join('');
const contextRows = probe.results.flatMap(result => ['train', 'validation'].map(split => {
  const row = result.contextProbe.context.bySplit[split];
  return `<tr><td>${result.head}</td><td>${split}</td><td>${row.correctBoth} / ${row.pairs}</td></tr>`;
})).join('');
const trials = metrics.stepCalibration.candidates.map(row => `<tr><td>${row.stepMultiplier}</td><td>${row.weightedKLOldToNew.toPrecision(5)}</td><td>${(row.weightedProbabilityTotalVariation * 100).toFixed(3)}%</td><td>${row.accepted ? '符合条件' : '超过 KL 上限'}</td><td>${row.stepMultiplier === metrics.stepCalibration.selectedStepMultiplier ? '最终选中' : ''}</td></tr>`).join('');
const gameTables = validation.scores.map(game => `<section><h3>种子 ${game.seed} · ${game.scores.join(' / ')}</h3><p><a href="${game.replay}">可重放存档</a></p><table><tr><th>项目</th><th>席位 0</th><th>席位 1</th></tr>${labels.map((label, i) => `<tr><td>${label}</td><td>${game.components[0][i]}</td><td>${game.components[1][i]}</td></tr>`).join('')}<tr><th>总分</th><td>${game.scores[0]}</td><td>${game.scores[1]}</td></tr></table></section>`).join('');
const mean = validation.scores.flatMap(game => game.scores).reduce((a, b) => a + b, 0) / 20;
const report = { scope: 'One calibrated on-policy update and fixed supervised learnability diagnostics; no playing-strength claim',
  games: validation.games, meanSelfplayScore: mean, selectedStepMultiplier: metrics.stepCalibration.selectedStepMultiplier,
  kl: metrics.weightedKLOldToNew, probabilityTotalVariation: metrics.weightedProbabilityTotalVariation,
  normalizedEntropyBefore: metrics.normalizedEntropy, normalizedEntropyAfter: metrics.postNormalizedEntropy,
  diagnostics: probe.results.map(result => ({ head: result.head, train: { bestMass: result.train.bestMass, expectedRegret: result.train.expectedRegret },
    validation: { bestMass: result.validation.bestMass, expectedRegret: result.validation.expectedRegret },
    contextBySplit: result.contextProbe.context.bySplit })),
  strictSingleFieldSearch: strict, cppArchiveValidation: 'archive-validation.json', updatedInference: 'verification/updated-policy-inference.json',
  nextStep: 'Check generalization on more independent C++ labelled positions and update stability over a small number of fresh ten-game batches before a long run' };
writeFileSync(resolve(root, 'findings.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(resolve(root, 'findings.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>策略训练：交互头与更新校准</title><style>body{font:16px/1.7 system-ui;max-width:1080px;margin:30px auto;padding:20px;background:#f5f3eb;color:#213c36}section{background:white;padding:18px;margin:20px 0}table{border-collapse:collapse;width:100%}th,td{padding:7px;border-bottom:1px solid #ddd;text-align:right}td:first-child,th:first-child{text-align:left}a{color:#25624e}.lead{font-size:20px}</style>
<h1>策略训练：交互头与更新校准</h1><p class="lead">已实现状态与动作相乘的策略头，完成一次新鲜十局更新。概率变化已可测；独立验证尚未改善，不能认定棋力提升。</p>
<p><a href="index.html">完整运行报告</a> · <a href="all-game-scores.csv">全部七项计分 CSV</a> · <a href="archive-validation.json">C++重放核验</a> · <a href="findings.json">结果数据</a></p>
<section><h2>一、固定候选可学习性</h2><p>24 个训练种子、12 个独立验证种子的真实末手，加 12 个同种子的公开资源变体，合计 48 个局面、7,906 条候选链。所有候选沿 C++ 合法动作走到实际终局，使用真实双方分差；仅诊断重复监督拟合，不把诊断权重用于自弈。两种头使用相同初始参数、学习率与 300 轮拟合，固定最终轮数。</p><p><a href="../policy-learning-probe-20261105/fit-reported/index.html">详细诊断与全部候选概率</a></p><table><tr><th>策略头</th><th>数据（局面数）</th><th>最优候选概率总和</th><th>期望失分</th><th>贪心失分</th></tr>${diagnosticRows}</table><p>失分为相对当前候选集合最优真实终局分差的差距，越低越好。新头更容易拟合训练样本，验证集的期望失分却更大；这里未证明泛化改善。</p>
<h3>独立两候选上下文反转任务</h3><p>直接监督同两条合法链在两个公开状态中的相反优劣。每个状态相对原存档只变一个资源字段，但一组两个状态之间涉及两个字段；不能称为单字段变化。两候选可能都不是完整候选池的最优选择，因此此任务另行拟合。</p><table><tr><th>策略头</th><th>数据</th><th>两状态排序均正确</th></tr>${contextRows}</table><p>严格单字段且数值差不超过 2 的版本另扫原 100 局、3,107 个资源变体，找到 0 组，保留训练 4／验证 2 的缺额。<a href="../policy-learning-probe-20261105/single-field-search-summary.json">扫描记录</a> · <a href="../policy-learning-probe-20261105/single-field-validation.json">5,944 条基础候选链核验</a>。缺样本不等于策略已通过该任务。</p></section>
<section><h2>二、一次实际自弈更新</h2><p>种子 4600000–4600009，双方当前模型自弈。复用旧初始参数数组，从干净 Adam 状态开始；候选生成器与终局回报保持一致。每次完整骰子行动 2 秒，连锁选择共享余额。</p><p>同一批冻结梯度、同一个 Adam 方向独立试算五个步长，只接受一次更新。选择 30 倍：KL = ${metrics.weightedKLOldToNew.toFixed(6)}，平均概率总变差 ${(metrics.weightedProbabilityTotalVariation * 100).toFixed(2)}%；归一化熵 ${metrics.normalizedEntropy.toFixed(8)} → ${metrics.postNormalizedEntropy.toFixed(8)}（1 为均匀）。随机性仍很高，但更新已不再近乎静止。100 倍因超过 0.003 的 KL 上限被拒绝。</p><table><tr><th>步长倍数</th><th>KL 旧→新</th><th>概率总变差</th><th>条件检查</th><th>选择</th></tr>${trials}</table><p>更新后的指标在同一批候选上重算，尚未采集更新后模型的下一批对局。十局双方均分 ${mean.toFixed(2)}，仅描述采样分布，不能据此比较棋力。</p></section>
<section><h2>三、实现核验与下一步</h2><p>主回归 65 项通过；另有 14 项真实 C++ 策略测试、16 项 Python 梯度与校准测试通过。全部十局 ${validation.cppTransitions.toLocaleString()} 次状态转移、180 次完整骰子行动的合法性、七项计分及预算通过；最大 C++ 完整行动 ${validation.maximumCoreMs.toFixed(2)} ms。更新后实际 Wasm 与独立公式在全部 240 个决策、24,907 个候选上核对，最大 logit 误差 3.88×10⁻⁸，最大概率误差 7.90×10⁻¹⁰，候选特征与合法首动作覆盖保持一致。<a href="verification/updated-policy-inference.json">推理核验数据</a>。</p><p>下一步优先扩大独立 C++ 终局诊断集，检查状态／动作表示为何不能泛化，再以少量新鲜十局批次观察 KL 校准和概率变化是否稳定；当前不宜直接长时间训练。正式游戏核心未切换。无后台训练、无截图。</p></section>
<h2>全部十局七项计分与重放</h2>${gameTables}</html>`);
console.log(resolve(root, 'findings.html'));
