import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const perGame = 18;
const batchSize = 10;
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const read = name => JSON.parse(readFileSync(name, 'utf8'));

function table(columns, rows) {
  return `<div class="scroll"><table><thead><tr>
    ${columns.map(label => `<th>${escape(label)}</th>`).join('')}
    </tr></thead><tbody>${rows.join('\n')}</tbody></table></div>`;
}

function playerSummary(game, seat, labels) {
  const moves = game.moves.filter(move => move.seat === seat);
  const times = moves.map(move => move.coreMs);
  const average = times.reduce((sum, ms) => sum + ms, 0) / times.length;
  const candidate = seat === game.candidateSeat;
  const pure = moves.filter(move => move.resource).length;
  const row = `<tr class="${candidate ? 'candidate' : ''}">
    <td>${game.id}</td><td>${game.seed}</td><td>${candidate ? labels.after : labels.before} · ${seat} 席</td>
    ${game.scores[seat].map(score => `<td>${score}</td>`).join('')}
    <td><strong>${game.totals[seat]}</strong></td>
    <td>${game.winner === seat ? '<strong class="win">胜</strong>' : '<span class="loss">负</span>'}</td>
    <td>${pure}</td><td>${average.toFixed(1)}</td><td>${Math.max(...times).toFixed(1)}</td>
    <td><a href="replays/game-${game.id}.json" download>回放</a></td></tr>`;
  return { total: game.totals[seat], pure, row, series: moves.map(move => move.projection) };
}

// Completed games are written by atomic rename. Keep only the displayed data,
// and reload if the file was replaced or modified between refreshes.
const cache = new Map();
function completed(path, labels) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  const key = `${labels.after}-${labels.before}-${stat.ino}-${stat.size}-${stat.mtimeMs}`;
  if (cache.get(path)?.key !== key) {
    const game = read(path);
    cache.set(path, {
      key, won: game.winner === game.candidateSeat, endTime: game.endTime, elapsed: game.endTime - game.startTime,
      after: playerSummary(game, game.candidateSeat, labels), before: playerSummary(game, 1 - game.candidateSeat, labels),
    });
  }
  return cache.get(path);
}

// Simulate the next available worker for each waiting game. In the final wave,
// the slowest remaining lane determines the finish time.
function remaining(finished, active, waiting, workers) {
  if (!active.length && !waiting) return '已完成';
  const times = finished.map(game => game.elapsed).filter(ms => ms > 0);
  if (!times.length) return '估算中';
  const mean = times.reduce((sum, ms) => sum + ms, 0) / times.length;
  const lanes = Array(workers).fill(0);
  for (const task of [...active, ...Array(waiting).fill(null)]) {
    const lane = lanes.indexOf(Math.min(...lanes));
    lanes[lane] += mean * (1 - (task?.moves ?? 0) / perGame);
  }
  const seconds = Math.max(1, Math.ceil(Math.max(...lanes) / 1000));
  return seconds < 60 ? `约 ${seconds} 秒` : `约 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function progressRow({ id, seed, candidateSeat, live, moves }) {
  const status = live.phase === 'over' ? '核验中' : live.phase === 'draft' ? '选牌中'
    : `第 ${live.round} 轮 · 第 ${live.step} 步`;
  return `<tr><td>${id}</td><td>${seed}</td><td>${candidateSeat}</td>
    <td><progress aria-label="第 ${id} 局进度" max="${perGame}" value="${moves}"></progress>${moves} / ${perGame}</td>
    <td>${status}</td></tr>`;
}

function scoreBatches(tasks, components, labels) {
  const batches = [];
  for (let i = 0; i < tasks.length; i += batchSize) {
    const group = tasks.slice(i, i + batchSize);
    const games = group.filter(task => task.game).map(task => task.game);
    if (!games.length) continue;
    const wins = games.filter(game => game.won).length;
    const rows = games.flatMap(game => [game.after.row, game.before.row]);
    const scores = table(['局', '种子', '版本 · 座位', ...components, '总分', '胜负', '纯资源', '平均 ms', '最长 ms', '存档'], rows);
    batches.push(`<details id="batch-${i}" ${tasks.length <= batchSize || games.length < group.length ? 'open' : ''}>
      <summary>第 ${group[0].id}–${group.at(-1).id} 局　已核验 ${games.length} / ${group.length}　${labels.candidate} ${wins} 胜 ${games.length - wins} 负</summary>
      ${scores}</details>`);
  }
  return batches.reverse().join('\n') || '<p>第一局回放核验通过后显示双方得分。</p>';
}

const style = `
  *{box-sizing:border-box}
  body{max-width:1280px;margin:auto;padding:28px 20px 60px;color:#203b35;background:#f7f7f1;
    font:15px/1.6 system-ui,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums}
  header{background:#183e37;border-radius:10px;padding:20px 28px;color:#f9f9ec}
  h1{font-size:clamp(23px,4vw,32px);margin:0}
  h2{font-size:20px;margin:24px 0 8px}
  dl{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:15px 0 0}
  dt{font-size:14px;color:#cfdfd8}dd{margin:0;font-size:24px;font-weight:600}
  p{color:#52675f;margin:10px 0}a{color:#126956;text-underline-offset:3px}
  progress{width:min(28vw,300px);height:12px;accent-color:#18836b;margin-right:8px}
  .scroll{overflow:auto;border:1px solid #d4ded4;border-radius:8px}
  table{border-collapse:collapse;width:100%;white-space:nowrap;font-size:14px;background:white}
  td,th{padding:7px 9px;text-align:right;border-bottom:1px solid #e7ece6}
  th{background:#dee9df}td:first-child,th:first-child{text-align:left}
  .candidate{background:#f0f6ed}.win{color:#087456}.loss{color:#a04928}
  tr:last-child td{border:0}tbody tr:hover{background:#fff6d8}
  details{border-top:1px solid #d4ded4;padding:10px 0}
  summary{font-weight:600;cursor:pointer}details[open] summary{margin-bottom:10px}
  .chart-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,470px),1fr));gap:14px;margin-top:12px}
  article{background:white;border:1px solid #d4ded4;border-radius:10px;padding:15px;min-width:0}
  article h3{font-size:17px;margin:0}article small{color:#52675f}article a{font-size:14px}
  .legend{display:flex;gap:22px;flex-wrap:wrap;font-weight:650}
  .after{color:#007563}.before{color:#b14b25}
  svg{display:block;width:100%;max-height:315px;fill:#52675f;font:14px system-ui}
  select{font:inherit;border:1px solid #b6ccc4;border-radius:6px;padding:4px 7px;background:#fff;color:inherit;max-width:100%}
  @media(max-width:720px){body{padding:14px 12px}header{padding:15px}dl{grid-template-columns:repeat(2,1fr)}dd{font-size:19px}}
  .wide{max-width:none;padding:12px clamp(10px,1.2vw,32px) 42px;font-size:14px}
  .wide header{padding:12px 18px}
  .wide h1{font-size:21px}
  .wide dl{grid-template-columns:repeat(6,minmax(0,1fr));gap:6px 12px;margin-top:5px}
  .wide dt{font-size:12px}.wide dd{font-size:19px}
  .wide p{margin:5px 0}.wide h2{font-size:16px;margin:7px 0 4px}
  .wide .legend{align-items:center;gap:5px 15px;margin:5px 0 8px}
  .wide .legend small{font-weight:400;color:#52675f}
  .mini-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
  .mini-grid article{padding:7px 9px;border-radius:7px}
  .mini-grid .live{border-color:#8ab6a8}
  .mini-grid .upcoming{opacity:.65;background:transparent}
  .mini-grid .row{display:flex;justify-content:space-between;align-items:center;gap:6px;line-height:1.5}
  .mini-grid strong{font-size:14px}.mini-grid small,.mini-grid a,.mini-grid footer{font-size:12px}
  .mini-grid svg{font-size:22px;max-height:145px;margin:3px 0}
  .mini-grid circle{r:5px}.mini-grid polyline{stroke-width:4}
  .wide .chart-grid{grid-template-columns:repeat(2,minmax(0,1fr));margin:10px 0;gap:10px}
  .wide .chart-grid article{padding:10px}.wide .chart-grid svg{max-height:220px}
  @media(min-width:1970px){.mini-grid{grid-template-columns:repeat(auto-fit,minmax(310px,1fr))}}
  @media(max-width:1259px){.mini-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
  @media(max-width:1030px){.mini-grid,.wide dl{grid-template-columns:repeat(3,minmax(0,1fr))}}
  @media(max-width:780px){.mini-grid,.wide dl{grid-template-columns:repeat(2,minmax(0,1fr))}.wide .chart-grid{grid-template-columns:1fr}}
  @media(max-width:520px){.mini-grid{grid-template-columns:1fr}.wide dd{font-size:17px}.wide h1{font-size:19px}}
`;

// Preserve a reader's open batches and horizontal scroll across local file refreshes.
const restore = `<script>
  const groups = [...document.querySelectorAll('details')];
  for (const group of groups) {
    const saved = history.state?.[group.id];
    if (saved) {
      group.open = saved.open;
      group.querySelector('.scroll').scrollLeft = saved.offset;
    }
  }
  window.addEventListener('pagehide', () => {
    const view = {};
    for (const group of groups) {
      view[group.id] = {open:group.open, offset:group.querySelector('.scroll').scrollLeft};
    }
    history.replaceState(view, '');
  });
</script>`;

// Plot the C++ projection for each player's own completed dice actions. There
// are nine x positions even when a game has only just started. This function
// also runs in the browser when the reader picks a completed game.
function plot(series, names) {
  const top = Math.max(20, Math.ceil(Math.max(0, ...series.flat()) / 20) * 20);
  const bottom = Math.min(0, Math.floor(Math.min(0, ...series.flat()) / 20) * 20);
  const x = i => 42 + 67 * i;
  const y = v => 180 - (v - bottom) * 144 / (top - bottom);
  let svg = '<svg viewBox="0 0 600 212" role="img" aria-label="每方第 1 至 9 动的局面投影分">';
  for (let i = 0; i <= 4; i++) {
    const value = bottom + (top - bottom) * i / 4;
    svg += `<path d="M42 ${y(value)}h536" stroke="#dfe6e2"/><text x="33" y="${y(value)+5}" text-anchor="end">${value}</text>`;
  }
  for (let i = 0; i < 9; i++)
    svg += `<text x="${x(i)}" y="202" text-anchor="middle">${i+1}</text>`;
  for (const i of [2.5, 5.5])
    svg += `<path d="M${x(i)} 26V180" stroke="#9fb5ad" stroke-dasharray="4 4"/>`;
  for (const [i, round] of ['第一轮', '第二轮', '第三轮'].entries())
    svg += `<text x="${x(3*i+1)}" y="18" text-anchor="middle">${round}</text>`;
  for (const [role, values] of series.entries()) {
    const color = role ? '#b14b25' : '#007563';
    const points = values.map((v,i) => `${x(i)},${y(v)}`).join(' ');
    if (values.length > 1)
      svg += `<polyline fill="none" stroke="${color}" stroke-width="3" points="${points}"/>`;
    values.forEach((v, i) => {
      const title = `${names[role]} · 第 ${i+1} 动 · ${Number(v.toFixed(2))} 分`;
      svg += `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${color}"><title>${title}</title></circle>`;
    });
  }
  return svg + '</svg>';
}

function liveCard(task, names) {
  const { id, seed, candidateSeat, live, moves } = task;
  const series = live.series ?? [[], []];
  const status = live.phase === 'over' ? '核验中' : live.phase === 'draft' ? '选牌中'
    : `第 ${live.round} 轮 · 第 ${live.step} 步`;
  return `<article><h3>第 ${id} 局 · 种子 ${seed}</h3>
    <small>${status} · ${names[0]}第 ${candidateSeat} 席 · 共 ${moves} / ${perGame} 动</small>
    ${plot(series, names)}
    <div class="legend">${series.map((line, i) =>
      `<span class="${i ? 'before' : 'after'}">● ${names[i]}　${line.length} 动　${line.at(-1) ?? '—'} 分</span>`).join('')}</div></article>`;
}

// Use the same compact card in the live strip and in the full-match browser.
function miniCard(game, names, plot) {
  const { id, seed, seat, series, totals, status } = game;
  const phase = totals ? '完赛' : status ?? '待开始';
  const scores = totals ?? series.map(line => line.at(-1) ?? '—');
  return `<article class="${totals ? 'final' : status ? 'live' : 'upcoming'}">
    <div class="row"><strong>第 ${id} 局</strong><small>${phase}</small>
    <strong><span class="after">${scores[0]}</span> ∶ <span class="before">${scores[1]}</span></strong></div>
    ${plot(series, names)}
    <footer class="row"><small>种子 ${seed} · ${names[0]} · ${seat} 席</small>
    ${totals ? `<a href="replays/game-${id}.json" download>回放</a>`
      : `<small>${series[0].length + series[1].length} / 18 动</small>`}</footer></article>`;
}

// A dynamically loaded local script works for file:// pages. Only the
// continuously changing panels are replaced while the reader inspects a game.
function monitorPage(initial, plot, miniCard) {
  const el = id => document.getElementById(id);
  const select = el('gamePicker');
  let current = initial;
  function showGame() {
    const game = current.games.find(g => g.id === Number(select.value));
    if (!game) return;
    el('single').innerHTML = plot(game.series, current.names) +
      `<div>${current.names[0]}第 ${game.seat} 席 · 终局 ${game.totals.join(' ∶ ')}　
      <a href="replays/game-${game.id}.json" download>回放</a> · <a href="games/game-${game.id}.json">行动记录</a></div>`;
  }
  function drawGallery() {
    if (current.wide && el('gallery').open)
      el('galleryGrid').innerHTML = current.games.map(g => miniCard(g, current.names, plot)).join('');
  }
  function populate() {
    const selected = select.value;
    select.replaceChildren(...current.games.map(game =>
      new Option(`第 ${game.id} 局 · 种子 ${game.seed}`, game.id)));
    if (selected && [...select.options].some(o => o.value === selected)) select.value = selected;
    select.disabled = !current.games.length;
    showGame();
    if (current.wide) {
      el('galleryCount').textContent = current.games.length;
      drawGallery();
    }
  }
  if (initial.wide) el('gallery').ontoggle = drawGallery;
  select.onchange = showGame;
  populate();
  function updateScores(html) {
    const positions = new Map([...el('scores').querySelectorAll('details')].map(group =>
      [group.id, { open: group.open, offset: group.querySelector('.scroll').scrollLeft }]));
    el('scores').innerHTML = html;
    for (const group of el('scores').querySelectorAll('details')) {
      const saved = positions.get(group.id);
      if (!saved) continue;
      group.open = saved.open;
      group.querySelector('.scroll').scrollLeft = saved.offset;
    }
  }
  window.updateMonitor = next => {
    const changed = current.games.length !== next.games.length;
    // Keep the first visible score group or chart at its original height when
    // a worker finishes and the number of live chart rows changes.
    const anchor = window.scrollY > 0 ? [el('averages'), ...el('scores').querySelectorAll('details')].find(node => {
      const rect = node.getBoundingClientRect();
      return rect.top < window.innerHeight && rect.bottom > 0;
    }) : null;
    const offset = anchor?.getBoundingClientRect().top;
    current = next;
    el('heading').innerHTML = next.heading;
    el('running').innerHTML = next.running;
    if (changed) {
      el('averages').innerHTML = next.averages;
      updateScores(next.scores);
      populate();
    }
    if (anchor && el(anchor.id)) window.scrollBy(0, el(anchor.id).getBoundingClientRect().top - offset);
  };
  function refresh() {
    const script = document.createElement('script');
    script.src = 'monitor-data.js?t=' + Date.now();
    script.onload = script.onerror = () => {
      script.remove();
      if (!current.ready) setTimeout(refresh, 2000);
    };
    document.head.appendChild(script);
  }
  if (!current.ready) setTimeout(refresh, 2000);
}

function treeCharts(root, { tasks, active, heading, scores, labels, ready, wide }) {
  const names = [labels.after, labels.before];
  const games = tasks.filter(task => task.game).map(({ id, seed, candidateSeat, game }) => ({
    id, seed, seat: candidateSeat, endTime: game.endTime, totals: [game.after.total, game.before.total],
    series: [game.after.series, game.before.series],
  }));
  const complete = games.filter(game => game.series.every(line => line.length === 9 && line.every(Number.isFinite)));
  let running;
  if (wide) {
    const cards = active.map(({ id, seed, candidateSeat, live }) => ({
      id, seed, seat: candidateSeat, series: live.series ?? [[], []],
      status: live.phase === 'over' ? '核验中' : live.phase === 'draft' ? '选牌中' : `第 ${live.round} 轮`,
    }));
    // Fill any temporarily idle spots with the most recently verified games.
    const recent = [...complete].sort((a,b) => b.endTime - a.endTime);
    cards.push(...recent.slice(0, Math.max(0, 10 - cards.length)));
    for (const task of tasks) {
      if (cards.length >= 10) break;
      if (!task.game && !task.live)
        cards.push({ id: task.id, seed: task.seed, seat: task.candidateSeat, series: [[], []] });
    }
    running = cards.map(game => miniCard(game, names, plot)).join('');
  } else {
    running = active.map(task => liveCard(task, names)).join('');
  }
  const mismatches = complete.filter(game => game.series.some((line, i) => line[8] !== game.totals[i]));
  const mean = names.map((_, i) => complete.length ? Array.from({ length: 9 }, (_, j) =>
    complete.reduce((sum, game) => sum + game.series[i][j], 0) / complete.length) : []);
  const averages = `<h3>已完赛对局的平均得分轨迹 · ${complete.length} 局</h3>${plot(mean, names)}
    <small>${!complete.length ? '等待第一局完赛' : mismatches.length
      ? '第 ' + mismatches.map(g => g.id).join('、') + ' 局末动投影与终分不同，请以计分表为准。'
      : '两条曲线第 9 动的投影均与对应终分一致。'}</small>`;
  const data = { names, games: complete, ready, wide };
  const destination = join(root, 'monitor-data.js');
  const temporary = destination + '.' + process.pid;
  writeFileSync(temporary, `window.updateMonitor(${JSON.stringify({ ...data, heading, running, scores, averages })});\n`);
  renameSync(temporary, destination);
  return `<div class="legend"><span class="after">● ${names[0]}</span><span class="before">● ${names[1]}</span>
    <small>横轴为每方第 1 至 9 动。每动后按 C++ 计分计算投影，完赛后显示终分。</small></div>
    <div id="running" class="${wide ? 'mini-grid' : 'chart-grid'}">${running}</div>
    <div class="chart-grid"><article id="averages">${averages}</article>
    <article><label>逐局回看　<select id="gamePicker" aria-label="选择完赛对局"></select></label>
      <div id="single">等待第一局完赛</div></article></div>
    ${wide ? `<details id="gallery"><summary>浏览全部完赛小图 · <span id="galleryCount">${complete.length}</span> 局</summary>
      <div id="galleryGrid" class="mini-grid"></div></details>` : ''}
    <script>document.addEventListener('DOMContentLoaded', () => (${monitorPage})(${JSON.stringify(data)}, ${plot}, ${miniCard}));</script>`;
}

// Include only games already verified in both runs, even when workers finish
// out of order. Pair by opening and seat, never by completion order.
function pairedClockSummary(root, tasks, advanceCheck,baselineDuel) {
  const path = join(root, 'paired-5s.json');
  if (!existsSync(path)) return '';
  const reference = read(path);
  let n = 0, gained = 0, lost = 0, oldMargin = 0, margin = 0, oldPure = 0, pure = 0;
  for (const {id, seed, candidateSeat, game} of tasks) {
    if (!game) continue;
    const prior = reference[id - 1];
    if (!prior || prior.id !== id || prior.seed !== seed || prior.seat !== candidateSeat)
      return '<p>开局或座位不匹配，暂停显示时间对照。</p>';
    n++;
    gained += Number(game.won && !prior.won);
    lost += Number(!game.won && prior.won);
    margin += game.after.total - game.before.total;
    oldMargin += prior.margin;
    pure += game.after.pure;
    oldPure += prior.pure;
  }
  if (!n) return baselineDuel ? '<p>首局核验完成后显示新基线 5 秒与 10 秒的同开局、同座位对比。选牌均为 5 秒。</p>' : '<p>首局核验完成后显示与 5 秒合并版的同开局、同座位对比。</p>';
  const signed = v => (v > 0 ? '+' : '') + v.toFixed(2);
  return `<p><strong>同开局同座位 · ${n} 局 · ${baselineDuel ? '新基线 5 秒 → 10 秒' : advanceCheck ? '合并版 → 提前推进版，均为 5 秒' : '合并版 5 秒 → 10 秒'}</strong>　负转胜 ${gained} 局，胜转负 ${lost} 局　·　场均净分 ${signed(oldMargin/n)} → ${signed(margin/n)}（变化 ${signed((margin-oldMargin)/n)}）　·　纯拿资源 ${oldPure} → ${pure} 次</p>`;
}

export function renderMonitor(root, { stopped = false } = {}) {
  const { games, components, completeDieBudgetMs, workers = 1, treeValue = false,
    longMatch = false, versions, budgets, advanceCheck = false, baselineDuel=false } = read(join(root, 'protocol.json'));
  const showCharts = treeValue || longMatch;
  const labels = longMatch
    ? { after: escape(versions[1]), before: escape(versions[0]), candidate: escape(versions[1]) }
    : treeValue
    ? { after: '估值版', before: '进阶基线', candidate: '估值版' }
    : { after: '衔接', before: '基线', candidate: '衔接版' };
  const tasks = games.map(task => {
    const game = completed(join(root, `games/game-${task.id}.json`), labels);
    const path = join(root, `live/${task.id}.json`);
    const live = !game && existsSync(path) ? read(path) : null;
    return { ...task, game, live, moves: game ? perGame : live?.moves ?? 0 };
  });
  const active = tasks.filter(task => task.live);
  const finished = tasks.filter(task => task.game).map(task => task.game);
  const done = finished.length, waiting = tasks.length - done - active.length;
  const wins = finished.filter(game => game.won).length;
  const total = tasks.reduce((sum, task) => sum + task.moves, 0);
  const pair = field => ['after', 'before'].map(role => {
    const sum = finished.reduce((acc, game) => acc + game[role][field], 0);
    return done ? field === 'total' ? (sum / done).toFixed(1) : sum : '—';
  }).join(' / ');
  const ready = stopped || (done === games.length && existsSync(join(root, 'index.html')));
  const snapshot = `through-${done}/index.html`;
  const stoppedReport = stopped && existsSync(join(root, snapshot))
    ? `<a href="${snapshot}">查看已完赛 ${done} 局报告</a>` : '仅计已核验对局';
  const title = showCharts ? `${labels.after} 对 ${labels.before}` : '两动衔接与应手搜索';
  const budgetText = longMatch
    ? budgets.after === budgets.before
      ? `双方每次完整骰子行动与连锁选择共享 ${budgets.after / 1000} 秒`
      : `完整骰子行动与连锁选择共享预算，分别为 ${budgets.after / 1000} 秒和 ${budgets.before / 1000} 秒`
    : `${treeValue ? '双方均为进阶难度，使用两动衔接搜索，' : '双方'}每动 ${completeDieBudgetMs / 1000} 秒`;
  const heading = `<header><h1>${title}</h1>
<dl><div><dt>${labels.candidate}战绩</dt><dd>${wins} 胜 ${done - wins} 负</dd></div>
<div><dt>已核验对局</dt><dd>${done} / ${games.length} 局</dd></div>
<div><dt>${stopped ? '比赛状态' : '预计剩余时间'}</dt><dd>${stopped ? '已停止' : remaining(finished, active, waiting, workers)}</dd></div>
<div><dt>局均得分 · ${labels.after} / ${labels.before}</dt><dd>${pair('total')}</dd></div>
<div><dt>纯资源次数 · ${labels.after} / ${labels.before}</dt><dd>${pair('pure')}</dd></div>
<div><dt>${stopped ? '完赛局骰子行动' : '已完成骰子行动'}</dt><dd>${stopped ? done * perGame : total} / ${games.length * perGame} 动</dd></div></dl></header>
${longMatch && (advanceCheck || budgets.after === 10000) ? pairedClockSummary(root,tasks,advanceCheck,baselineDuel) : ''}
<p>${budgetText} · 更新于 ${new Date().toLocaleTimeString('zh-CN')} ·
${stopped ? stoppedReport : ready ? '<a href="index.html">查看完整报告</a>' : '每 2 秒刷新 · 战绩和均分仅计已核验对局'}</p>
${stopped ? `<h2>已停止 · ${done} 局完赛 · ${active.length} 局中断 · ${waiting} 局未开始</h2>` :
  longMatch ? `<h2>${active.length || waiting ? `进行中 ${active.length} 局 · 待开始 ${waiting} 局` : '最近完赛的 10 局'}</h2>` :
    active.length || waiting ? `<h2>进行中 ${active.length} 局 · 待开始 ${waiting} 局</h2>
${!treeValue && active.length ? table(['局', '种子', '衔接版座位', '整动进度', '状态'], active.map(progressRow)) : ''}
<p>预计时间按已完成对局的平均耗时、当前进度和 ${workers} 路并行估算。</p>` : ''}`;
  const scores = `<h2>已完赛对局的七项得分</h2>
<p>纯资源次数按双方已核验的各 ${done * perGame / 2} 动累计。用时包括整次骰子行动内的领取、支付和重新规划，每局双方共用一份回放。</p>
${scoreBatches(tasks, components, labels)}`;
  const charts = showCharts ? treeCharts(root, { tasks: stopped ? tasks.filter(t => t.game) : tasks,
    active: stopped ? [] : active, heading, scores, labels, ready, wide: longMatch }) : '';
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${ready || showCharts ? '' : '<meta http-equiv="refresh" content="2">'}
<title>姬路城 · ${title} · 对战监控</title><style>${style}</style></head>
<body${longMatch ? ' class="wide"' : ''}><div id="heading">${heading}</div>
${charts}
<div id="scores">${scores}</div>
${showCharts ? '' : restore}
</body></html>`;
  const destination = join(root, 'live.html');
  const temporary = destination + '.' + process.pid;
  writeFileSync(temporary, html);
  renameSync(temporary, destination);
  return ready;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2]);
  const update = () => {
    if (!renderMonitor(root, { stopped: process.argv.includes('--stopped') }) &&
        !process.argv.includes('--once')) setTimeout(update, 2000);
  };
  update();
}
