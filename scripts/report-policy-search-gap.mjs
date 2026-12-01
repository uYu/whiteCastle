// Read-only mechanism report. Never serialize the complete/canonical game state.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, existsSync, mkdirSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';

const root = resolve(process.argv[2] ?? 'outputs/policy-search-gap-20261106');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const key = value => JSON.stringify(value);
const manifestBytes = readFileSync(resolve(root, 'position-manifest.json'));
const manifest = JSON.parse(manifestBytes);
const protocolBytes = readFileSync(resolve(root, 'probe-protocol.json'));
const protocol = JSON.parse(protocolBytes);
const protocolSha256 = sha(protocolBytes);
const frozen = read(resolve(root, 'probe-executor-manifest.json'));
const failures = [], checks = [];
function checkHash(path, expected, group) {
  let actual = null;
  try { actual = sha(readFileSync(resolve(root, path))); }
  catch (error) { failures.push(`${group}: 无法读取 ${path}: ${error.message}`); }
  const passed = actual === expected;
  checks.push({path, expectedSha256: expected, actualSha256: actual, group, passed});
  if (actual && !passed) failures.push(`${group}: SHA256不符 ${path}`);
  return passed;
}
for (const [path, expected] of Object.entries(frozen.files)) checkHash(path, expected, 'frozen');
if (Object.keys(frozen.files).length !== 33) failures.push(`冻结文件数应为33，实际${Object.keys(frozen.files).length}`);
if (sha(manifestBytes) !== protocol.positionManifestSha256) failures.push('局面清单与协议不一致');
const probes = manifest.probes.filter(probe => probe.arm === 'heuristic-extra');
assert.equal(probes.length, 40);
assert.deepEqual(probes.map(probe => probe.id), protocol.positionIds);
const verifiedSources = manifest.sources.map(source => {
  const verified = ['result', 'replay', 'data'].map(field => checkHash(source[field].path, source[field].sha256, 'source'));
  assert.equal(source.score7.length, 2);
  source.score7.forEach((scores, seat) => {
    assert.equal(scores.length, 7);
    assert.equal(scores.reduce((sum, score) => sum + score, 0), source.totals[seat]);
  });
  return {id: source.id, verified: verified.every(Boolean)};
});
// C++ replay only: no search is invoked. Endpoint equality is evaluated in
// one identical canonical replay world, with all pending effects preserved.
const referee = await instantiateCore(readFileSync(resolve(root, 'referee.wasm')), () => 0);
const reveal = (before, after) => before.rng !== after.rng || before.decks.some((deck, index) => deck.length !== after.decks[index].length);
function endpointKey(initial, path) {
  let state = initial;
  for (const action of path) {
    assert.ok(referee.actions(state).some(legal => key(legal) === key(action)), 'Endpoint audit encountered an illegal public-prefix action');
    const next = referee.advance(state, action);
    const boundary = reveal(state, next) || next.round !== initial.round || next.turn !== initial.turn || next.phase === 'over' || next.phase === 'round';
    state = next;
    if (boundary) break;
  }
  const view = structuredClone(state);
  view.deckCounts = view.decks.map(deck => deck.length);
  delete view.rng;
  delete view.decks;
  delete view.log; // Presentation history is not part of rule-state equality.
  // pending, phase, actor, steps, clock and all other bridge fields remain.
  return key(view);
}
const rows = [], missing = [];
for (const probe of probes) {
  const path = resolve(root, 'positions', probe.id + '.json');
  if (!existsSync(path)) { missing.push(probe.id); continue; }
  const row = read(path);
  assert.equal(row.id, probe.id);
  assert.equal(row.stateSha256, probe.stateSha256);
  assert.equal(row.protocolSha256, protocolSha256);
  assert.equal(row.sourceId, probe.sourceId);
  const dataPassed = checkHash('positions/' + row.data, row.dataSha256, 'position-data');
  if (dataPassed) {
    const data = JSON.parse(gunzipSync(readFileSync(resolve(root, 'positions', row.data))));
    assert.equal(data.positionId, probe.id);
    assert.equal(data.stateSha256, probe.stateSha256);
    const cache = new Map();
    const endpoint = path => {
      const encoded = key(path);
      if (!cache.has(encoded)) cache.set(encoded, endpointKey(probe.state, path));
      return cache.get(encoded);
    };
    const oldEndpoint = endpoint(data.oldChosenPrefix);
    const equivalent = data.two.pool.map((candidate, index) => ({candidate, index}))
      .filter(({candidate}) => endpoint(candidate.path) === oldEndpoint);
    row.legacy.chosenEndpointInPool = equivalent.length > 0;
    row.legacy.chosenEndpointInOne = equivalent.some(({index}) => data.one.pool[index].selectionRole > 0);
    row.legacy.chosenEndpointInTwo = equivalent.some(({index}) => data.two.pool[index].selectionRole > 0);
    row.legacy.equivalentPublicEndpointCandidates = equivalent.length;
    row.legacy.endpointReplayWorld = 'Same canonical archive world; log/rng/deck order removed, deck counts and all other rule-state fields retained';
    rows.push(row);
  }
}
const workers = Array.from({length: protocol.workers}, (_, worker) => {
  const path = resolve(root, `probe-results-worker-${worker}.json`);
  if (!existsSync(path)) return {worker, complete: false};
  const result = read(path);
  const complete = result.status === 'complete' && result.worker === worker && result.workers === protocol.workers && result.protocolSha256 === protocolSha256;
  if (!complete) failures.push(`worker ${worker} 完成记录不匹配协议`);
  const expectedIds = protocol.positionIds.filter((_, index) => index % protocol.workers === worker);
  if (complete) assert.deepEqual(result.rows.map(row => row.id), expectedIds);
  return {worker, complete, rows: result.rows.length};
});
const sum = values => values.reduce((total, value) => total + value, 0);
const mean = values => values.length ? sum(values) / values.length : null;
function percentile(values, quantile) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), index = (sorted.length - 1) * quantile;
  const low = Math.floor(index), high = Math.ceil(index);
  return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
}
const stats = values => ({count: values.length, mean: mean(values), median: percentile(values, .5),
  minimum: values.length ? Math.min(...values) : null, p10: percentile(values, .1),
  p90: percentile(values, .9), maximum: values.length ? Math.max(...values) : null});
const rate = (values, predicate) => ({count: values.filter(predicate).length, denominator: values.length,
  fraction: values.length ? values.filter(predicate).length / values.length : null});
function summarize(part) {
  const variants = {};
  for (const variant of ['legacy', 'one', 'two']) {
    const selected = part.map(row => variant === 'legacy' ? row.legacy.candidateCount : row[variant].selectedCount);
    const chosen = part.map(row => variant === 'legacy' ? null : row[variant].chosenVisits).filter(value => Number.isFinite(value));
    variants[variant] = {
      positions: part.length, selectedCandidates: stats(selected),
      legalRoots: stats(part.map(row => row[variant].legalRoots)),
      candidatesPerLegalRoot: stats(part.map((row, index) => selected[index] / row[variant].legalRoots)),
      completeWorlds: stats(part.map(row => row[variant].completeWorlds)),
      worldCountBelowSix: rate(part, row => row[variant].completeWorlds < 6),
      chosenVisits: stats(chosen), chosenVisitsBelowSix: rate(chosen, value => value < 6),
      generationMs: stats(part.map(row => row[variant].generationMs)),
      rolloutMs: stats(part.map(row => row[variant].rolloutMs)),
      elapsedMs: stats(part.map(row => row[variant].elapsedMs)),
      actionAgreementWithLegacy: variant === 'legacy' ? null : rate(part, row => row[variant === 'one' ? 'sameActionOneLegacy' : 'sameActionTwoLegacy']),
    };
  }
  return {positions: part.length, variants,
    oneOverTwoWorldRatio: stats(part.filter(row => row.two.completeWorlds > 0).map(row => row.one.completeWorlds / row.two.completeWorlds)),
    oneMinusTwoWorlds: stats(part.map(row => row.one.completeWorlds - row.two.completeWorlds)),
    oneHasMoreWorlds: rate(part, row => row.one.completeWorlds > row.two.completeWorlds),
    sameOneTwoAction: rate(part, row => row.sameActionOneTwo),
    commonFirstWorldWitnesses: sum(part.map(row => row.commonFirstWorldWitnesses)),
    legacyCoverage: stats(part.map(row => row.legacy.coveredRoots / row.legacy.legalRoots)),
    legacyChosenPrefixRecall: Object.fromEntries(['Pool', 'One', 'Two'].map(name => [name.toLowerCase(), rate(part, row => row.legacy['chosenPrefixIn' + name])])),
    legacyChosenEndpointRecall: Object.fromEntries(['Pool', 'One', 'Two'].map(name => [name.toLowerCase(), rate(part, row => row.legacy['chosenEndpointIn' + name])])),
  };
}
const aggregate = summarize(rows);
const byRound = [1, 2, 3].map(round => ({round, ...summarize(rows.filter(row => row.round === round))}));
const logPath = resolve(root, 'legacy-diagnostics-tests.log');
const testLog = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
const tests = {path: 'legacy-diagnostics-tests.log', present: Boolean(testLog),
  passed: /# tests 3\b/.test(testLog) && /# pass 3\b/.test(testLog) && /# fail 0\b/.test(testLog),
  sha256: testLog ? sha(testLog) : null};
const complete = rows.length === 40 && missing.length === 0 && workers.every(worker => worker.complete) && failures.length === 0;
const status = failures.length ? 'invalid' : complete ? 'complete' : 'partial';
const summary = {
  schemaVersion: 1, status, complete, generatedAt: new Date().toISOString(),
  scope: '40 frozen public positions are mechanism diagnostics, not 40 newly played games; all 20 historical source games are reported separately.',
  expectedPositions: 40, verifiedPositions: rows.length, missingPositionIds: missing,
  manifestSha256: sha(manifestBytes), protocolSha256,
  integrity: {passed: failures.length === 0, frozenCount: checks.filter(check => check.group === 'frozen').length,
    frozenVerified: checks.filter(check => check.group === 'frozen' && check.passed).length,
    sourceFilesVerified: checks.filter(check => check.group === 'source' && check.passed).length,
    positionDataVerified: checks.filter(check => check.group === 'position-data' && check.passed).length,
    sourceGames: verifiedSources, failures, checks},
  workers, tests, aggregate, byRound,
  assumptions: ['Both paired arms use the same 256-entry public pool and the same frozen NN forward pass; only one versus up to two selected prefixes per legal root differs.',
    'One complete common world contributes one committed terminal outcome to each candidate still active in that world. Completed partial-world rollouts are excluded from committed outcomes.',
    'Six samples is the original paired-elimination minimum, not proof of sufficient statistical precision.',
    'Legacy retains original 48-world and node caps; paired comparisons use the remaining deadline. Differences in world counts are diagnostic, not a playing-strength claim.',
    'Legacy and paired start each common world with the same sampling salt. Their continuation replay and terminal-tie conventions differ, so cross-core candidate means are not interchangeable without aligning these semantics.',
    'All positions come from ten archived heuristic-arm games and five openings with swapped seats; repeated positions are correlated.',
    'Exact full-public-prefix recall is stricter than rule-endpoint equality or sharing a first action. Deduplication may retain a different path with the same endpoint. Action agreement and prefix recall do not establish playing strength.',
    'Endpoint recall replays both old and new public prefixes with C++ in the same one canonical world, stops at first reveal, removes log/rng/decks but retains deck counts, pending, steps, clock and all other bridge state. Equality in one world does not prove equivalence across all hidden worlds.',
    'No actual hidden deck order or future RNG is serialized in this report.'],
  // Rows contain only public metadata, counters and actions. The manifest state
  // and compressed raw trace contents are intentionally not embedded here.
  positions: rows,
};
mkdirSync(root, {recursive: true});
writeFileSync(resolve(root, 'probe-summary.json'), JSON.stringify(summary, null, 2) + '\n');
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const number = (value, places = 1) => value == null || !Number.isFinite(value) ? '—' : value.toLocaleString('zh-CN', {maximumFractionDigits: places, minimumFractionDigits: places});
const integer = value => number(value, 0);
const fraction = value => value.fraction == null ? '—' : `${value.count}/${value.denominator}（${number(value.fraction * 100)}%）`;
const badge = value => value ? '<span class="yes">是</span>' : '<span class="no">否</span>';
const names = {legacy: '旧 1041', one: '每首动作 1 链', two: '每首动作最多 2 链'};
const groupTable = part => `<div class="scroll"><table><thead><tr><th>搜索</th><th>保留候选 中位数</th><th>候选/合法首动作 中位数</th><th>共同终局世界 中位数</th><th>世界数 均值</th><th>世界数 P10—P90</th><th>世界数 &lt;6</th><th>生成时间 中位 ms</th><th>总时间 中位 ms</th></tr></thead><tbody>${Object.entries(part.variants).map(([variant, value]) => `<tr><th>${names[variant]}</th><td>${number(value.selectedCandidates.median)}</td><td>${number(value.candidatesPerLegalRoot.median, 2)}</td><td>${number(value.completeWorlds.median)}</td><td>${number(value.completeWorlds.mean)}</td><td>${number(value.completeWorlds.p10)}—${number(value.completeWorlds.p90)}</td><td>${fraction(value.worldCountBelowSix)}</td><td>${number(value.generationMs.median)}</td><td>${number(value.elapsedMs.median)}</td></tr>`).join('')}</tbody></table></div>`;
const sourceTables = manifest.sources.map(source => `<details class="source" open><summary>${esc(source.arm)} · seed ${source.seed} · 候选座位 ${source.candidateSeat} · ${source.candidateScore}:${source.baselineScore}</summary><div class="scroll"><table><thead><tr><th>座位／控制器</th>${manifest.scoreLabels.map(label => `<th>${esc(label)}</th>`).join('')}<th>总分</th></tr></thead><tbody>${source.score7.map((scores, seat) => `<tr><th>座位 ${seat} · ${seat === source.candidateSeat ? '候选搜索' : '旧 1041'}</th>${scores.map(score => `<td>${integer(score)}</td>`).join('')}<td><b>${integer(source.totals[seat])}</b></td></tr>`).join('')}</tbody></table></div><p class="links">${['result', 'replay', 'data'].map((field, index) => `<a href="${esc(source[field].path)}">${['七项原始结果', '完整重放', '完整对战数据'][index]}</a>`).join(' · ')} · C++ 重放 ${source.cppReplayTransitions} 步 · 三文件 SHA256 ${verifiedSources.find(entry => entry.id === source.id).verified ? '已核对' : '核对失败'}</p><details><summary>文件 SHA256</summary>${['result', 'replay', 'data'].map(field => `<p><code>${esc(source[field].path)}<br>${source[field].sha256}</code></p>`).join('')}</details></details>`).join('');
const positionRows = probes.map(probe => {
  const row = rows.find(row => row.id === probe.id);
  if (!row) return `<tr><th>${esc(probe.id)}</th><td>第 ${probe.round} 轮</td><td colspan="12">尚未完成或校验未通过</td></tr>`;
  return `<tr><th>${esc(row.id.replace('heuristic-extra-seed-', ''))}</th><td>${row.round} / ${row.turn}</td><td>${integer(row.legacy.candidateCount)} / ${integer(row.one.selectedCount)} / ${integer(row.two.selectedCount)}</td><td>${integer(row.legacy.coveredRoots)}/${integer(row.legacy.legalRoots)}</td><td>${integer(row.legacy.completeWorlds)}</td><td>${integer(row.one.completeWorlds)}</td><td>${integer(row.two.completeWorlds)}</td><td>${number(row.one.completeWorlds / row.two.completeWorlds, 2)}×</td><td>${badge(row.legacy.chosenPrefixInPool)}</td><td>${badge(row.legacy.chosenPrefixInOne)}</td><td>${badge(row.legacy.chosenPrefixInTwo)}</td><td>${integer(row.commonFirstWorldWitnesses)}</td><td>${badge(row.legacy.chosenEndpointInPool)} / ${badge(row.legacy.chosenEndpointInOne)} / ${badge(row.legacy.chosenEndpointInTwo)}</td><td><a href="positions/${esc(row.id)}.json">摘要</a> · <a href="positions/${esc(row.data)}">完整诊断</a></td></tr>`;
}).join('');
const densityLink = existsSync(resolve(root, '../policy-density-20261106/index.html')) ? '<a href="../policy-density-20261106/index.html">候选密度的新开局对战评测</a> · ' : '';
const conclusion = !rows.length ? '固定局面实验尚未产生已核验结果。' : `在${rows.length}个已核验固定局面中，每首动作只保留1链时，完整共同世界数相对最多2链的逐局面倍数中位数为 ${number(aggregate.oneOverTwoWorldRatio.median, 2)}×；${fraction(aggregate.oneHasMoreWorlds)}局面获得更多终局样本。`;
const recall = aggregate.legacyChosenPrefixRecall;
const endpointRecall = aggregate.legacyChosenEndpointRecall;
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>搜索差距：候选密度与比较样本</title><style>
:root{color-scheme:dark;--bg:#0b1020;--panel:#121c30;--ink:#e8edf8;--muted:#9eacc5;--line:#293750;--cyan:#71e3e7;--gold:#f5c876}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 90% 0,#163047 0,transparent 45%),var(--bg);color:var(--ink);font:15px/1.65 system-ui,-apple-system,"PingFang SC",sans-serif}main{max-width:1550px;margin:auto;padding:44px 28px 80px}h1{font-size:clamp(28px,4vw,46px);line-height:1.2;margin:12px 0 18px}h2{font-size:24px;margin:36px 0 16px}h3{font-size:18px;margin:25px 0 12px}p{max-width:1100px}.eyebrow{color:var(--cyan);letter-spacing:2px}.lead{font-size:18px;max-width:1100px}.muted,small{color:var(--muted)}.notice{border-left:4px solid var(--gold);padding:14px 20px;background:#26314380;margin:22px 0}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}.card{background:var(--panel);border:1px solid var(--line);padding:20px;border-radius:13px}.value{font-size:32px;font-weight:700;color:var(--cyan)}.label{color:var(--muted)}.scroll{overflow:auto;border:1px solid var(--line);border-radius:10px;margin:12px 0 20px}table{border-collapse:collapse;width:100%;white-space:nowrap;font-size:13px}th,td{border-bottom:1px solid var(--line);padding:10px 12px;text-align:right}th:first-child,td:first-child{text-align:left}thead{background:#1a2841}tbody tr:hover{background:#1b2941}a{color:var(--cyan);text-decoration:none}a:hover{text-decoration:underline}.yes{color:#8ee4b4}.no{color:#f3a7a2}.source{margin:12px 0;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:16px}.source summary{font-weight:600;cursor:pointer}.source details summary{font-weight:400;color:var(--muted)}code{white-space:normal;overflow-wrap:anywhere;font-size:12px}.links{font-size:13px}.status{display:inline-block;padding:5px 12px;border:1px solid var(--line);border-radius:100px;color:var(--gold)}footer{margin-top:40px;padding-top:22px;border-top:1px solid var(--line);color:var(--muted)}li{margin:6px 0}</style></head><body><main>
<div class="eyebrow">WHITE CASTLE · 搜索机制诊断 · 2026-11-06</div><h1>候选覆盖之后，<br>终局比较还够不够密？</h1><span class="status">${status === 'complete' ? '已完成 · 40/40' : status === 'invalid' ? '校验失败 · 请勿据此下结论' : `进行中 · ${rows.length}/40`}</span>
<p class="lead">${conclusion}</p><div class="notice"><b>这是40个固定局面的机制检查，不是新打40局。</b>局面来自此前10局启发式组，按每轮首个骰子行动和全局最后骰子行动选取。三个控制器都在同一公开局面、正常5秒整行动预算下运行。棋力仍须看新开局、换座的完整对局。</div>
<div class="cards"><div class="card"><div class="label">已核验固定局面</div><div class="value">${rows.length}/40</div></div><div class="card"><div class="label">1链 / 2链 · 世界数倍数中位</div><div class="value">${number(aggregate.oneOverTwoWorldRatio.median, 2)}×</div></div><div class="card"><div class="label">旧选中公开前缀进入共享池</div><div class="value">${recall.pool.count}/${recall.pool.denominator}</div></div><div class="card"><div class="label">冻结文件 SHA256</div><div class="value">${summary.integrity.frozenVerified}/33</div></div></div>
<h2>同一局面，候选密度与终局样本</h2><p>1链组对每个合法首动作保留同一条启发式保底链；2链组再给相同的额外名额。两组完整候选池和冻结网络前向运算相同，仅进入终局比较的链数改变。所有仍活跃候选完成一个共同世界后，才提交这一批终局分差；最后未完成批次不进入均值。</p>${groupTable(aggregate)}
<p>逐局面 1链减2链世界数中位数：<b>${number(aggregate.oneMinusTwoWorlds.median)}</b>；1链获得更多世界的比例：<b>${fraction(aggregate.oneHasMoreWorlds)}</b>。1链组最终选中候选样本数低于6：${fraction(aggregate.variants.one.chosenVisitsBelowSix)}；2链组：${fraction(aggregate.variants.two.chosenVisitsBelowSix)}。“6”只是原配对淘汰的最低样本门槛，不代表达到6次比较就充分可靠。</p>
<h2>按轮次看：前期与末期不能混成一个平均数</h2>${byRound.map(part => `<h3>第 ${part.round} 轮 · ${part.positions} 个局面</h3>${groupTable(part)}<p class="muted">逐局面 1链/2链世界数中位数 ${number(part.oneOverTwoWorldRatio.median, 2)}×；1链更多世界 ${fraction(part.oneHasMoreWorlds)}。</p>`).join('')}
<h2>旧搜索选中的公开前缀，能否进入新候选池？</h2><p>旧1041的完整计划可能越过未来揭示；这里用C++逐步重放，包含触发揭示的合法动作并在第一次揭示后立即截断，再按整条公开前缀完全相等检查召回。</p><div class="scroll"><table><thead><tr><th>进入位置</th><th>精确公开路径召回</th><th>同一固定世界的公共规则终点召回</th></tr></thead><tbody><tr><th>共同256池</th><td>${fraction(recall.pool)}</td><td>${fraction(endpointRecall.pool)}</td></tr><tr><th>每首动作1链的实际比较集合</th><td>${fraction(recall.one)}</td><td>${fraction(endpointRecall.one)}</td></tr><tr><th>每首动作最多2链的实际比较集合</th><td>${fraction(recall.two)}</td><td>${fraction(endpointRecall.two)}</td></tr></tbody></table></div><p>精确路径召回反映路径集合差异：新池可能通过去重保留另一条通往同一终点的路径，不能把路径未命中直接称为丢失强动作。补充终点召回用C++在同一个固定canonical世界重放到首次揭示，移除日志、rng和隐藏牌序，保留剩余牌数、pending、steps、clock及其他规则字段。单世界终点相等不足以证明所有隐藏世界等价；召回或首动作一致率均不能单独证明棋力。旧1041实际覆盖合法首动作的比例中位数为 ${number(aggregate.legacyCoverage.median * 100)}%。</p>
<h2>全部40个预登记局面</h2><p class="muted">轮/turn沿用C++内部编号。候选数顺序为旧1041 / 1链 / 2链；旧覆盖为其进入比较的不同首动作数 / 全部合法首动作数。“共同首世界见证”是两新组对相同候选的第一个共同情景终局结果一致数。</p><div class="scroll"><table><thead><tr><th>seed-seat-step</th><th>轮/turn</th><th>候选数 旧/1/2</th><th>旧首动作覆盖</th><th>旧世界</th><th>1链世界</th><th>2链世界</th><th>1/2倍数</th><th>旧前缀入池</th><th>入1链</th><th>入2链</th><th>共同首世界见证</th><th>同世界终点 入池/1/2</th><th>文件</th></tr></thead><tbody>${positionRows}</tbody></table></div>
<h2>全部20局来源对战：双方七项计分与重放</h2><p>以下是此前已完成评测的全部20局原始计分。40个机制局面只取其中10局启发式组；另10局策略组同样保留完整计分与可重放存档。它们不是本轮新产生的棋力结果。已核对 ${summary.integrity.sourceFilesVerified}/60 个结果、重放与完整数据文件。</p>${sourceTables}
<h2>核验与解释边界</h2><ul><li>冻结执行文件 ${summary.integrity.frozenVerified}/33 校验通过；局面数据 ${summary.integrity.positionDataVerified}/40 校验通过；${workers.filter(worker => worker.complete).length}/${workers.length} 个worker已提交完成记录。仅40个局面及所有校验均完成，页面才标记“已完成”。</li><li>旧1041保留原48世界/800万节点上限及缓存、预留预算逻辑；新搜索通常继续使用可用deadline。终局世界数不同同时受候选数、淘汰与原算法停止条件影响。</li><li>旧、新搜索的采样世界salt与平分处理规则不同，候选终局均值不能直接相减。这里不以均值大小断言优劣。</li><li>同一开局中的多个局面相互相关。本表只报告描述统计，不把40个局面当作40个独立开局。</li><li>动作一致率仅作诊断：1链对旧1041 ${fraction(aggregate.variants.one.actionAgreementWithLegacy)}，2链对旧1041 ${fraction(aggregate.variants.two.actionAgreementWithLegacy)}；1链与2链 ${fraction(aggregate.sameOneTwoAction)}。一致不等于更强。</li><li>旧诊断核固定递增时钟回归：${tests.passed ? '3/3通过，包含原op3/op12一致、C++首次揭示边界合法重放、隐藏牌序/RNG不影响决策。' : '尚未确认测试日志通过。'}<a href="legacy-diagnostics-tests.log">完整测试日志</a> · <a href="legacy-core/oracle.json">构建时oracle</a>。</li><li>报告仅展示公开元数据、计分和搜索计数，未嵌入任何真实隐藏牌序或未来RNG。</li></ul>
${failures.length ? `<div class="notice"><b>校验错误</b><ul>${failures.map(failure => `<li>${esc(failure)}</li>`).join('')}</ul></div>` : ''}
<footer>${densityLink}<a href="../policy-paired-search-20261106/index.html">此前20局策略＋搜索评测</a> · <a href="probe-summary.json">机器可读摘要与全部SHA核对</a> · <a href="probe-protocol.json">预登记协议</a> · <a href="probe-executor-manifest.json">33项冻结文件清单</a><p>更新于 ${esc(summary.generatedAt)}。所有合法动作、状态转移、终局收益和七项计分均来自C++。</p></footer></main></body></html>`;
writeFileSync(resolve(root, 'index.html'), html);
console.log(JSON.stringify({status, complete, positions: rows.length, frozenVerified: summary.integrity.frozenVerified,
  sourceFilesVerified: summary.integrity.sourceFilesVerified, failures: failures.length, output: resolve(root, 'index.html')}));
