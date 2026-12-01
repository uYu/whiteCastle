import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'outputs/policy-endpoint-dedup-20261105');
const read = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const mechanism = read('verification/report.json');
const opening = read('analysis/opening-root-distribution.json');
const contract = read('verification/core-contract.json');
const armAnalysis = read('analysis/training-arm-comparison.json');
assert.equal(mechanism.passed, true);
assert.equal(mechanism.after.duplicateCompletePrefixes, 0);
assert.equal(mechanism.mergeWitnesses.everyObservedMergeChecked, true);
assert.equal(opening.allInputsAndRandomUniformsIdentical, true);
const labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const arms = ['control', 'candidate'].map(directory => {
  const validation = read(`${directory}/archive-validation.json`);
  const metrics = read(`${directory}/checkpoints/generation-0001/training-metrics.json`);
  assert.equal(validation.passed, true); assert.equal(validation.games, 10);
  const rows = validation.scores.flatMap(game => game.components);
  return { directory, label: directory === 'control' ? '原前缀候选' : '同首动作终点去重', validation, metrics,
    mean: validation.scores.flatMap(game => game.scores).reduce((a,b)=>a+b,0)/20,
    componentMeans: labels.map((_, i) => rows.reduce((sum, row) => sum + row[i], 0)/20) };
});
assert.equal(arms[0].metrics.inputModelSha256, arms[1].metrics.inputModelSha256);
const conditional = mechanism.conditionalTerminalDiagnostics;
const bestPreserved = mechanism.rows.every(row => row.before.bestMargin === row.after.bestMargin);
const f3 = number => number.toFixed(3);
const integer = number => number.toLocaleString();
const pct = number => `${(100*number).toFixed(2)}%`;
const armRows = arms.map(arm => `<tr><td>${arm.label}</td><td>${arm.mean.toFixed(2)}</td><td>${arm.metrics.stepCalibration.selectedStepMultiplier}</td><td>${arm.metrics.weightedKLOldToNew.toFixed(6)}</td><td>${pct(arm.metrics.weightedProbabilityTotalVariation)}</td><td>${arm.validation.maximumCoreMs.toFixed(2)} ms</td></tr>`).join('');
const scoreRows = labels.map((label, i) => `<tr><td>${label}</td><td>${arms[0].componentMeans[i].toFixed(2)}</td><td>${arms[1].componentMeans[i].toFixed(2)}</td></tr>`).join('');
const games = arms.map(arm => `<section><h2>${arm.label}：全部十局逐项得分</h2><p><a href="${arm.directory}/all-game-scores.csv">七项计分CSV</a> · <a href="${arm.directory}/archive-validation.json">C++重放核验</a></p>${arm.validation.scores.map(game => `<details><summary>种子 ${game.seed} · ${game.scores.join(' / ')}</summary><p><a href="${arm.directory}/${game.replay}">可重放存档</a></p><table><tr><th>项目</th><th>席位0</th><th>席位1</th></tr>${labels.map((label,i)=>`<tr><td>${label}</td><td>${game.components[0][i]}</td><td>${game.components[1][i]}</td></tr>`).join('')}<tr><th>总分</th><td>${game.scores[0]}</td><td>${game.scores[1]}</td></tr></table></details>`).join('')}</section>`).join('');
const result = { scope: 'Endpoint deduplication correctness, candidate-space changes and two ten-game self-play sampling branches; no playing-strength evaluation',
  mechanism: { positions: mechanism.positions, before: mechanism.before, after: mechanism.after, endpointSets: mechanism.endpointSets,
    witnesses: mechanism.mergeWitnesses.checked, allRetainedBestTerminalMarginsPreserved: bestPreserved,
    conditionalTerminalDiagnostics: conditional },
  actualSampling: arms.map(arm => ({ arm: arm.directory, games: 10, meanScore: arm.mean, componentMeans: arm.componentMeans,
    kl: arm.metrics.weightedKLOldToNew, probabilityTotalVariation: arm.metrics.weightedProbabilityTotalVariation,
    optimizerStep: arm.metrics.optimizerStep, updateAccepted: arm.metrics.updateAccepted })),
  openingSameState: opening.summary,
  interpretation: 'Both game batches used identical pre-update parameters. The lower candidate-arm mean describes changed sampling trajectories, not degradation caused by the subsequent Adam update. Candidate multiplicity mechanically changes root mass under a flat softmax.',
  disposition: 'Keep behind explicit candidate-policy option; no default promotion or playing-strength claim',
  nextExperiment: 'Compare explicit first-action/continuation probability normalization on fixed states, then a fresh predeclared ten-game batch per arm; preserve ordered chains and exact rules. Normalization is a hypothesis, not an implemented strength improvement.',
  sources: { protocol: 'protocol.json', mechanism: 'verification/report.json', contract: 'verification/core-contract.json',
    training: 'analysis/training-arm-comparison.json', opening: 'analysis/opening-root-distribution.json' } };
writeFileSync(resolve(root,'findings.json'), JSON.stringify(result,null,2)+'\n');
writeFileSync(resolve(root,'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>等价终点去重实验</title><style>body{font:16px/1.7 system-ui;max-width:1150px;margin:30px auto;padding:20px;background:#f5f3eb;color:#213c36}section{background:white;padding:20px;margin:22px 0}table{border-collapse:collapse;width:100%}th,td{text-align:right;padding:7px;border-bottom:1px solid #ddd}td:first-child,th:first-child{text-align:left}a{color:#25624e}details{padding:10px 0}.lead{font-size:20px}</style>
<h1>等价终点去重实验</h1><p class="lead">去重正确、不同终点更多；这批自弈得分未改善。发现候选重数会显著改变首动作概率，需要单独检查概率归一化。</p><p><a href="findings.json">汇总数据</a> · <a href="protocol.json">实验前固定协议</a> · <a href="verification/index.html">110局面机制核验</a> · <a href="analysis/index.html">二十局完整训练审计</a></p>
<section><h2>1. 精确去重通过，保持所有合法首动作</h2><p>仅对同一合法首动作、没有随机揭示且已完成的行动链，比较精确公开终点；保留第一次遇到的代表。哈希只用于快速排除，命中后逐字段比较；保留资源、人物、卡牌、pending、used、回合、时钟等动态字段。奖励确认模式依赖步数，因此跳过去重。精确键仅随当前保留候选保存，内存有界。</p><table><tr><th>固定110个自然局面的候选统计</th><th>原前缀</th><th>去重</th></tr><tr><td>全部候选</td><td>${integer(mechanism.before.candidates)}</td><td>${integer(mechanism.after.candidates)}</td></tr><tr><td>无揭示完成候选</td><td>${integer(mechanism.before.complete)}</td><td>${integer(mechanism.after.complete)}</td></tr><tr><td>同首动作内不同精确终点</td><td>${integer(mechanism.before.uniqueEndpointsWithinRoot)}</td><td>${integer(mechanism.after.uniqueEndpointsWithinRoot)}</td></tr><tr><td>重复完成候选</td><td>${integer(mechanism.before.duplicateCompletePrefixes)}</td><td>${integer(mechanism.after.duplicateCompletePrefixes)}</td></tr><tr><td>合法首动作覆盖</td><td>${integer(mechanism.before.legalRoots)}</td><td>${integer(mechanism.after.legalRoots)}</td></tr></table><p>候选保留上限仍在，终点集合共有 ${integer(mechanism.endpointSets.common)} 个，旧独有 ${mechanism.endpointSets.lost} 个，新独有 ${integer(mechanism.endpointSets.added)} 个；集合变化如实保存。110 个局面两组保留候选的最好真实终局分差均相同：${bestPreserved}。</p><p>${integer(mechanism.mergeWitnesses.checked)} 次实际合并见证全部由独立生产 C++ 重放，忽略日志与步数后逐字段终点完全相等，无误合并／见证溢出。440 次隐藏 RNG／牌序改动未影响公开候选。关闭开关的 Wasm 与上一轮 gen3 逐字节相同。<a href="verification/core-contract.json">字段与哈希碰撞复验</a>。</p></section>
<section><h2>2. 同参数、同随机数，两组各采样十局</h2><p>使用同一份 gen3 参数与完整 JSON、相同种子 4700000–4700009、温度1、每次完整骰子行动2秒。开关只进入配置与构建清单，因此策略随机数流相同。双方在各分支内当前模型自弈，不安排固定对手。每臂收齐十局后，以干净 Adam 做一次更新。下表对局分数来自更新前的同一份权重。</p><table><tr><th>分支</th><th>单人均分</th><th>步长倍数</th><th>本次KL</th><th>概率总变差</th><th>最长完整行动C++耗时</th></tr>${armRows}</table><p><strong>去重臂均分更低，23.5 → 15.9。</strong>主要减少在园丁、家臣和家族分，未隐去低分局。两种采样分布从开局便分叉；这不是双方对战，也不是后续那次 Adam 更新造成的得分退化，不能据此认定棋力下降。</p><table><tr><th>七项得分均值（完整逐局表见下方）</th><th>原前缀</th><th>去重</th></tr>${scoreRows}</table><p>全部20局 ${integer(arms.reduce((sum,arm)=>sum+arm.validation.cppTransitions,0))} 次 C++ 状态转移、360次完整骰子行动均通过合法性、七项计分及预算核验。更新参数、Adam状态和C++行为概率独立复算通过；生产默认核心未变。</p></section>
<section><h2>3. 同一开局的首动作概率被候选重数改变</h2><p>十个开局的完整状态、状态特征、权重和采样随机数相同，首动作概率总变差平均 ${pct(opening.summary.meanRootProbabilityTotalVariation)}，最大单首动作概率变化 ${(100*opening.summary.maxSingleRootAbsoluteProbabilityChange).toFixed(2)} 个百分点。${opening.summary.differentSampledRoots}/10 改选了首动作，${opening.summary.differentSampledFullPrefixes}/10 完整前缀不同。</p><p>固定旧首动作下的平均 exp(logit)，只改变每个首动作的候选数，这个反事实与实际去重分布的平均总变差仅 ${pct(opening.summary.meanRepresentativeLogitResidualTV)}。表明本组开局的大部分概率变化来自候选重数；不能把后续已分叉的不同状态逐项配对。候选级归一化熵近乎不变，也不能保证首动作概率稳定。<a href="analysis/opening-root-distribution.json">逐开局根概率与反事实</a>。</p></section>
<section><h2>4. 更多不同终点尚未带来更好的条件选择</h2><p>仅条件化到实际到达 Over 且没有随机揭示的候选，平均概率质量 ${pct(conditional.before.terminalMass)} → ${pct(conditional.after.terminalMass)}；相对两组候选共同最好终局分差的条件期望失分 ${f3(conditional.before.terminalConditionalExpectedRegretCommonBest)} → ${f3(conditional.after.terminalConditionalExpectedRegretCommonBest)}，未改善。无标签的揭示／未完成候选没有被记作零分，这个条件指标不代表全部策略或完整对局棋力。</p><p>当前实现保留为显式实验开关，默认仍是 prefix-v1。下一步单独测试首动作与后续完整链的概率归一化，检查候选条数对首动作先验的影响；先做同局面诊断再用预先固定的新鲜十局采样验证。归一化目前是待验证方案，未写入本次冻结运行。</p></section>
${games}</html>`);
console.log(resolve(root, 'index.html'));
