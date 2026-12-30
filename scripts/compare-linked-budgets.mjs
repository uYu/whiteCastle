// Compare completed, independently replay-verified matches on identical setups.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

assert.equal(process.argv.length, 4, 'Usage: node scripts/compare-linked-budgets.mjs LONG_MATCH RERUN');
const first = resolve(process.argv[2]), out = resolve(process.argv[3]);
assert.notEqual(first, out);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sum = values => values.reduce((acc, x) => acc + x, 0);
const mean = values => sum(values) / values.length;
const count = (rows, test) => rows.filter(test).length;
const roles = ['after', 'before'];
const components = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const byId = (a, b) => a.id - b.id;
const batchOf = id => Math.ceil(id / 10);

function load(root, budget) {
  const prefix = root === out ? '' : relative(out, root).split(sep).map(encodeURIComponent).join('/') + '/';
  const bytes = file => readFileSync(join(root, file));
  const read = file => JSON.parse(bytes(file).toString('utf8'));
  const protocol = read('protocol.json'), summary = read('summary.json');
  const build = read('long-build.json');
  assert.equal(sha(bytes('long-build.json')), protocol.longBuildHash);
  assert.equal(protocol.longMatch, true);
  assert(!protocol.treeValue);
  assert.deepEqual(protocol.budgets, { after: budget, before: 5000 });
  assert.deepEqual(protocol.difficulties, { after: 'normal', before: 'hard' });
  assert.equal(protocol.config.difficulty, 'hard');
  assert.deepEqual(protocol.components, components);
  for (const field of ['budgets', 'difficulties', 'hashes', 'longBuildHash'])
    assert.deepEqual(summary[field], protocol[field], 'Summary mismatch: ' + field);
  for (const field of ['budgets', 'difficulties', 'seeds', 'versions'])
    assert.deepEqual(build[field], protocol[field], 'Build mismatch: ' + field);
  for (const role of roles) {
    assert.equal(sha(bytes(role + '.cpp')), build.builds[role].sourceSha256);
    assert.equal(sha(bytes(role + '.wasm')), build.builds[role].wasmSha256);
    assert.equal(protocol.hashes[role], build.builds[role].wasmSha256);
  }
  assert.equal(protocol.seeds.length, 50);
  assert.equal(new Set(protocol.seeds).size, 50);
  assert.equal(protocol.games.length, 100);
  assert.equal(summary.gamesVerified, 100);
  assert.equal(summary.verifiedScoreComponents, 1400);
  assert.equal(summary.games.length, 100);
  const report = bytes('index.html').toString('utf8');
  const schedule = protocol.games.toSorted(byId);
  const games = summary.games.toSorted(byId).map((g, i) => {
    const { id, seed, candidateSeat, margin, replayPath } = g;
    assert.equal(id, i + 1);
    assert.deepEqual({ id, seed, candidateSeat }, schedule[i]);
    assert.equal(replayPath, 'replays/game-' + id + '.json');
    const save = read(replayPath);
    assert.deepEqual(save.config, { ...protocol.config, seed });
    assert.equal(save.actions.length, g.transitions);
    const batch = 'batch-' + batchOf(id);
    assert(report.includes('id="' + batch + '"'), 'Missing batch in match report');
    const entry = { id, seed, candidateSeat, margin, replay: prefix + replayPath, report: prefix + 'index.html#' + batch };
    for (const role of roles) {
      const player = g.entries.find(e => e.role === role);
      assert.equal(player.seat, role === 'after' ? candidateSeat : 1 - candidateSeat);
      assert.equal(player.scores.length, components.length);
      assert(player.scores.every(Number.isInteger));
      assert.equal(sum(player.scores), player.total);
      assert.equal(typeof player.win, 'boolean');
      entry[role] = { scores: player.scores, total: player.total, win: player.win };
    }
    assert.equal(margin, entry.after.total - entry.before.total);
    assert.notEqual(entry.after.win, entry.before.win);
    if (margin !== 0) assert.equal(entry.after.win, margin > 0);
    return entry;
  });
  const stats = { budget, hashes: protocol.hashes, buildHash: protocol.longBuildHash, report: prefix + 'index.html',
    protocol: prefix + 'protocol.json', stages: [], meanMargin: mean(games.map(g => g.margin)) };
  for (let n = 10; n <= 100; n += 10) {
    const path = 'through-' + n + '/index.html';
    if (existsSync(join(root, path))) stats.stages.push({ n, path: prefix + path });
  }
  for (const role of roles) {
    const s = summary.summaries.find(row => row.role === role);
    const wins = count(games, g => g[role].win);
    const meanScore = mean(games.map(g => g[role].total));
    assert.equal(s.wins, wins);
    assert.equal(s.meanScore, meanScore);
    assert.equal(s.budgetMs, protocol.budgets[role]);
    assert.equal(s.difficulty, protocol.difficulties[role]);
    const byMove = summary.review[role].byMove;
    assert.equal(byMove.length, 9);
    assert.equal(byMove.at(-1).score, meanScore);
    assert.equal(sum(byMove.map(m=>m.pure)), s.pure);
    stats[role] = { wins, winPercent: 100 * wins / games.length, meanScore, meanMs: s.meanMs,
      overBudget: s.overBudget, pure: s.pure, byMove };
  }
  return { games, schedule, protocol, stats, source: bytes('after.cpp').toString('utf8') };
}

const long = load(first, 15000), rerun = load(out, 5000);
assert.deepEqual(long.protocol.config, rerun.protocol.config);
assert.deepEqual(long.schedule, rerun.schedule, 'Each game must use the same seed, ID and seat');
assert.deepEqual(long.protocol.seeds, rerun.protocol.seeds);
assert.equal(long.protocol.hashes.before, rerun.protocol.hashes.before, 'Baseline Wasm differs');
const normalBudget = 'const double totalBudget = difficulty == 2 ? 8000 : 5000;';
const longBudget = 'const double totalBudget = cached.diceStarted ? 15000 : (difficulty == 2 ? 8000 : 5000);';
assert.equal(rerun.source.split(normalBudget).length, 2);
assert(rerun.source.replace(normalBudget, longBudget) === long.source,
  'Candidate source differs beyond the complete die budget');

// Positive changes favor the longer budget. Opponent points use the opposite sign.
const games = long.games.map((a, i) => {
  const b = rerun.games[i];
  const ownGain = a.after.total - b.after.total;
  const opponentLoss = b.before.total - a.before.total;
  const marginGain = a.margin - b.margin;
  assert.equal(ownGain + opponentLoss, marginGain);
  return { id: a.id, seed: a.seed, candidateSeat: a.candidateSeat, long: a, rerun: b, ownGain, opponentLoss, marginGain };
});
const groups = long.protocol.seeds.map(seed => {
  const pair = games.filter(g => g.seed === seed).sort((a, b) => a.candidateSeat - b.candidateSeat);
  assert.deepEqual(pair.map(g => g.candidateSeat), [0, 1]);
  return pair;
});
const pairs = groups.map(pair => ({
  seed: pair[0].seed, games: pair.map(g => g.id), differences: pair.map(g => g.marginGain),
  meanMarginGain: mean(pair.map(g => g.marginGain)),
}));
const tCritical = 2.00957523449; // Student t, 97.5th percentile with 49 degrees of freedom.
function paired(metric) {
  const values = groups.map(pair => mean(pair.map(metric)));
  const average = mean(values);
  const se = Math.sqrt(sum(values.map(x => (x - average) ** 2)) / (values.length * (values.length - 1)));
  const radius = tCritical * se;
  return { mean: average, interval: [average - radius, average + radius], standardError: se };
}
const changes = [...components, '合计'].map((name, i) => {
  const score = p => i === components.length ? p.total : p.scores[i];
  const averages = key => Object.fromEntries(roles.map(role => [role, mean(games.map(g => score(g[key][role])))]));
  const own = g => score(g.long.after) - score(g.rerun.after);
  const opponent = g => score(g.rerun.before) - score(g.long.before);
  return { name, long: averages('long'), rerun: averages('rerun'), ownGain: paired(own),
    opponentLoss: paired(opponent), marginGain: paired(g => own(g) + opponent(g)) };
});
const totals = changes.at(-1);
const marginGain = paired(g => g.marginGain);
assert.deepEqual(marginGain, totals.marginGain);
const wins = {
  longOnly: count(games, g => g.long.after.win && !g.rerun.after.win),
  rerunOnly: count(games, g => !g.long.after.win && g.rerun.after.win),
  both: count(games, g => g.long.after.win && g.rerun.after.win),
  neither: count(games, g => !g.long.after.win && !g.rerun.after.win),
  percentagePoints: paired(g => 100 * (Number(g.long.after.win) - Number(g.rerun.after.win))),
};
const summary = {
  direction: '15 秒减 5 秒。对手减分按 5 秒组对手得分减去 15 秒组对手得分。',
  long: long.stats, rerun: rerun.stats, marginGain, ownGain: totals.ownGain, opponentLoss: totals.opponentLoss,
  wins, changes, pairCount: pairs.length, degreesOfFreedom: pairs.length - 1, tCritical, pairs, games,
};

const fixed = n => n.toFixed(2);
const signed = (n, digits = 2) => (Number(n.toFixed(digits)) > 0 ? '+' : '') + n.toFixed(digits);
const ci = m => m.interval.map(n => signed(n)).join(' 至 ');
const row = cells => '<tr>' + cells.map(c => '<td>' + c + '</td>').join('') + '</tr>';
function table(headers, rows, kind = '') {
  return `<div class="scroll"><table class="${kind}"><thead><tr>${headers.map(h => '<th>' + h + '</th>').join('')}
    </tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>`;
}
function reportLinks(s) {
  const stages = s.stages.map(({ n, path }) => `<a href="${path}">前 ${n} 局</a>`);
  return `<nav><b>${s.budget / 1000} 秒组</b><a href="${s.report}">完整报告</a>
    <a href="${s.protocol}">协议</a>${stages.join('')}</nav>`;
}
// Each point compares the two players after their respective nth die, as in
// the live charts. It is not a simultaneous board position or a prediction.
function trajectories() {
  const points = matches.map(s => s.after.byMove.map((m,i) => m.score - s.before.byMove[i].score));
  const hi = Math.ceil(Math.max(1,...points.flat()));
  const lo = Math.floor(Math.min(-1,...points.flat()));
  const x = i => 76 + i * 106;
  const y = score => 32 + (hi - score) * 150 / (hi - lo);
  const colors = ['#007563','#b14b25'];
  const svg = `<svg viewBox="0 0 1000 222" style="display:block;width:100%;min-width:680px;font:15px system-ui;fill:#395950" role="img" aria-label="双方各完成第 1 到 9 动后，15 秒组和 5 秒组的平均分差">
    <rect x="${x(3)-53}" width="318" y="12" height="185" fill="#f0f5ef"/>
    ${[hi,0,lo].map(v=>`<path d="M40 ${y(v)}H960" stroke="${v?'#d4ddd8':'#839e92'}"/><text x="31" y="${y(v)+5}" text-anchor="end">${v}</text>`).join('')}
    ${points[0].map((_,i)=>`<text x="${x(i)}" y="212" text-anchor="middle">第 ${i+1} 动</text>`).join('')}
    ${points.map((line,k)=>`<polyline points="${line.map((v,i)=>x(i)+','+y(v)).join(' ')}" stroke="${colors[k]}" stroke-width="3" fill="none"/>
    ${line.map((v,i)=>`<circle cx="${x(i)}" cy="${y(v)}" r="5" style="fill:${colors[k]};stroke:white"><title>${k?5:15} 秒 · 第 ${i+1} 动 · 净分 ${signed(v)}</title></circle>`).join('')}`).join('')}</svg>`;
  const entries = matches.flatMap((s,i) => [
    [`<b style="color:${colors[i]}">● ${s.budget/1000} 秒组平均分差</b>`,...points[i].map(v=>signed(v))],
    ...['eligible','changed','pure'].map((k,j)=>[`${s.budget/1000} 秒组 · ${['达到改选门槛','复评改选','纯资源'][j]}`, ...s.after.byMove.map(m=>m[k])]),
  ]);
  return `<h2 id="timeline">优势从第几动开始出现？</h2>
    <p><b style="color:${colors[0]}">● 15 秒组</b>　<b style="color:${colors[1]}">● 5 秒组</b>　每个点比较双方各自完成同样次数行动后的平均分数，正数表示 72 胜版领先。</p>
    <div class="scroll">${svg}</div>
    ${table(['指标', ...points[0].map((_,i)=>'第 '+(i+1)+' 动')], entries)}
    <small>每一列含 100 局。次数只统计 72 胜版。复评达到 3 批后可以改选，改选仅表示更换了初筛首选。分数取每方整动结束时的实际局面，两边的取分时刻不同。</small>`;
}
function score(g) {
  return `<a href="${g.report}">${g.after.total} 比 ${g.before.total}（${g.after.win ? '胜' : '负'}）</a>
    <a href="${g.replay}" download>回放</a>`;
}
function gameBatch(group, number) {
  const overview = group.map(g => [g.id, g.seed, g.candidateSeat, score(g.long), score(g.rerun),
    signed(g.ownGain, 0), signed(g.opponentLoss, 0), signed(g.marginGain, 0)]);
  const details = group.flatMap(g => [g.long, g.rerun].flatMap((match, index) => roles.map(role => {
    const p = match[role];
    return [g.id, index ? '5 秒' : '15 秒', role === 'after' ? '72 胜版' : '进阶基线',
      ...p.scores, p.total, p.win ? '胜' : '负'];
  })));
  return `<section id="batch-${number}"><h3>第 ${group[0].id}–${group.at(-1).id} 局</h3>
    ${table(['局', '种子', '72 胜版席位', '15 秒组比分', '5 秒组比分', '自身提分', '对手减分', '净分变化'], overview)}
    <details><summary>查看本批两场对照、双方七项实分</summary>
    ${table(['局', '组别', '版本', ...components, '总分', '胜负'], details, 'scores')}</details>
    <small><a href="#games">返回批次目录</a></small></section>`;
}

const matches = [long.stats, rerun.stats];
const batches = Array.from({ length: 10 }, (_, i) => games.slice(i * 10, i * 10 + 10));
const direction = marginGain.interval[0] > 0 ? '这批开局中，15 秒组平均净分更高。'
  : marginGain.interval[1] < 0 ? '这批开局中，5 秒组平均净分更高。'
  : '区间包含零，这批开局尚不足以确认延长时间能稳定提高净分。';
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>姬路城 · 72 胜版 15 秒与 5 秒复测</title>
<style>
*{box-sizing:border-box}body{margin:auto;padding:32px 22px 60px;max-width:1220px;background:#f6f7f1;color:#193e36;
font:15px/1.65 system-ui,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums}
header{padding:24px 28px;background:#183f37;color:#fafbf1;border-radius:10px}header p{color:#dfeee6;margin-bottom:0}
h1,h2,h3{line-height:1.35}h1{font-size:clamp(24px,4vw,36px);margin:0}h2{margin:32px 0 12px;font-size:22px}
dl{display:flex;flex-wrap:wrap;gap:12px 36px}dt{color:#d3e8df;font-size:14px}dd{margin:0;font-size:24px;font-weight:600}
small{color:#526c64}p{max-width:975px;margin:10px 0}a{color:#10604f;text-underline-offset:3px}
nav{display:flex;flex-wrap:wrap;gap:5px 20px;margin:12px 0;font-size:14px}
.scroll{overflow:auto;border-radius:8px;border:1px solid #d1ded6;background:white;margin:12px 0}
table{width:100%;border-collapse:collapse;font-size:14px;white-space:nowrap}
td,th{text-align:right;padding:7px 10px;border-bottom:1px solid #e0e8e3}th{background:#ddeae1;font-weight:600}
td:first-child,th:first-child{text-align:left}tbody tr:last-child td{border:0}.scores tr:nth-child(4n+1) td{border-top:2px solid #b9cec2}
.scores tr:nth-child(4n+1),.scores tr:nth-child(4n+2),.items tr:last-child{background:#eff6f0}
.items tr:last-child,section td:last-child{font-weight:650}tr:hover td{background:#fff6d8}
summary{cursor:pointer;color:#10604f;padding:4px 0}section{border-top:1px solid #bccfc5;padding-bottom:16px}
@media(max-width:680px){body{padding:15px 10px}header{padding:16px}dd{font-size:20px}td,th{padding:6px 8px}}
</style></head><body>
<header><h1>72 胜版每动多想 10 秒，净分如何变化？</h1>
<dl><div><dt>15 秒组胜率</dt><dd>${long.stats.after.winPercent}%</dd></div>
<div><dt>5 秒组胜率</dt><dd>${rerun.stats.after.winPercent}%</dd></div>
<div><dt>平均净分变化</dt><dd>${signed(marginGain.mean)} 分</dd></div>
<div><dt>配对 95% 区间</dt><dd>${ci(marginGain)} 分</dd></div></dl>
<p>两次各 100 局，使用相同 50 个种子，每个开局交换座位。72 胜版均用标准档，对手固定为每动 5 秒的进阶基线。每次完整骰子行动和连锁选择共用同一份预算。</p></header>
<nav><a href="#results">胜负与用时</a><a href="#timeline">九动分差</a><a href="#items">分项变化</a><a href="#paired">换座配对</a>
<a href="#games">逐局实分和回放</a><a href="compare.json">配对数据 JSON</a></nav>
<p>净分为 72 胜版得分减去进阶基线得分。所有净分变化均按 <b>15 秒组减去 5 秒组</b> 计算。${direction}</p>
<h2 id="results">胜负与用时</h2>
${table(['组别', '72 胜版胜率', '进阶胜率', '72 胜版均分', '进阶均分', '场均净分', '平均用时（秒）', '超时次数'],
  matches.map(s => [s.budget / 1000 + ' 秒', s.after.winPercent + '%', s.before.winPercent + '%',
    fixed(s.after.meanScore), fixed(s.before.meanScore), signed(s.meanMargin),
    roles.map(r => fixed(s[r].meanMs / 1000)).join(' / '), roles.map(r => s[r].overBudget).join(' / ')]))}
<small>用时和超时次数依次为 72 胜版与进阶基线，按每方 900 次完整骰子行动累计核心计时。同分按终局行动顺序判胜。</small>
<p>同一个开局和座位下，72 胜版两次都赢 ${wins.both} 局，只有 15 秒组赢 ${wins.longOnly} 局，只有 5 秒组赢 ${wins.rerunOnly} 局，两次都输 ${wins.neither} 局。胜率变化为 ${signed(wins.percentagePoints.mean)} 个百分点。</p>
${trajectories()}
<h2 id="items">自身得分和对手得分分别变了多少</h2>
<p>场均净分变化 ${signed(marginGain.mean)} 分，包含自身提分 ${signed(totals.ownGain.mean)} 分和对手减分 ${signed(totals.opponentLoss.mean)} 分。对手减分按 5 秒组的对手得分减去 15 秒组的对手得分计算，负值表示对手多得了分。</p>
${table(['项目', '自身 15 秒组', '自身 5 秒组', '自身提分', '对手 15 秒组', '对手 5 秒组', '对手减分', '净分变化', '变化的 95% 区间'],
  changes.map(c => [c.name, fixed(c.long.after), fixed(c.rerun.after), signed(c.ownGain.mean),
    fixed(c.long.before), fixed(c.rerun.before), signed(c.opponentLoss.mean), signed(c.marginGain.mean), ci(c.marginGain)]), 'items')}
<small>分项展示两次对局的得分差异，不能单凭对手少得分推断出现了针对性阻挡。分项区间用于探索，未做多重比较校正。</small>
<h2 id="paired">同开局、同座位如何配对</h2>
<p>按局号、开局种子和座位匹配两次对局。先逐席计算净分变化，再对同种子的两席取平均。以 50 个种子均值为样本，使用自由度 49 的双侧 t 区间。开局相同，后续选择和随机事件仍可能不同。</p>
<p>两次对战的进阶基线 Wasm 文件一致。72 胜版的两份 C++ 源码仅在完整骰子行动的时间预算上有差异。共 ${count(pairs, p => p.meanMarginGain > 0)} 组净分提高、${count(pairs, p => p.meanMarginGain < 0)} 组降低、${count(pairs, p => p.meanMarginGain === 0)} 组不变。</p>
<details><summary>展开 50 个种子的逐席配对结果</summary>
${table(['种子', '0 席局号', '0 席净分变化', '1 席局号', '1 席净分变化', '换座平均变化'], pairs.map(p =>
  [p.seed, p.games[0], signed(p.differences[0], 0), p.games[1], signed(p.differences[1], 0), signed(p.meanMarginGain)]))}</details>
<h2 id="games">两次对照的逐局比分、七项得分与回放</h2>
${matches.map(reportLinks).join('')}
<p>比分均为 72 胜版在前、进阶基线在后。点击比分查看原报告所在批次，点击回放下载对应存档。</p>
<nav>${batches.map((group, i) => `<a href="#batch-${i + 1}">第 ${group[0].id}–${group.at(-1).id} 局</a>`).join('')}</nav>
${batches.map((group, i) => gameBatch(group, i + 1)).join('')}
</body></html>`;

writeFileSync(join(out, 'compare.json'), JSON.stringify(summary, null, 2) + '\n');
writeFileSync(join(out, 'compare.html'), html);
console.log(JSON.stringify({ marginGain, ownGain: totals.ownGain, opponentLoss: totals.opponentLoss, wins }, null, 2));
