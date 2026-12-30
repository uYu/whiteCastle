// Render offline predictions produced by the native replay evaluator.
const scores = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const terms = {
  secured: '当前实分差', tempo: '剩余行动', stock: '库存溢价', development: '发展潜力',
  engine: '灯笼与庭院', initiative: '行动顺序',
};
const models = { base: '原估值', tree: 'CatBoost', manual: '人工估值' };
const colors = { base: '#54647f', tree: '#ad591a', manual: '#00725b' };
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const sum = values => values.reduce((s, n) => s + n, 0);
const mean = values => sum(values) / values.length;
const fixed = n => n == null ? '—' : n.toFixed(2);
const signed = n => {
  if (n == null) return '—';
  const rounded = Number(n.toFixed(2));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(2);
};

function errors(rows) {
  const byModel = {};
  for (const key of Object.keys(models)) {
    const values = rows.filter(r => r[key] != null).map(r => Math.abs(r[key] - r.actual));
    byModel[key] = values.length ? mean(values) : null;
  }
  return { ...byModel, n: rows.length, trees: rows.filter(r => r.tree != null).length };
}

function errorCells(m) {
  const coverage = m.trees > 0 && m.trees < m.n ? ` <small>(${m.trees}/${m.n})</small>` : '';
  const gain = m.base - m.manual;
  return `<td>${fixed(m.base)}</td><td>${fixed(m.tree)}${coverage}</td>
    <td class="manual">${fixed(m.manual)}</td>
    <td class="${gain < 0 ? 'loss' : 'gain'}">${signed(gain)}</td>`;
}

function table(columns, body, kind = '') {
  const headers = columns.map(label => `<th scope="col">${escape(label)}</th>`).join('');
  return `<div class="scroll"><table class="${kind}"><thead><tr>${headers}</tr></thead>${body}</table></div>`;
}

const errorColumns = ['原 MAE', 'CatBoost MAE', '人工 MAE', '人工改善'];
function errorTable(groups) {
  return table(['数据组', '对局', '行动起点', ...errorColumns], '<tbody>' +
    groups.map(g => `<tr><td><a href="#${g.id}">${escape(g.name)}</a></td>
      <td>${g.games.length}</td><td>${g.all.n}</td>${errorCells(g.all)}</tr>`).join('') + '</tbody>');
}

function roundTable(rows, all) {
  const rounds = [1, 2, 3].map(round => errors(rows.filter(r => Math.ceil(r.ply / 6) === round)));
  const periods = [all, ...rounds, errors(rows.filter(r => r.ply === 18))];
  const labels = ['全局', '第 1 轮', '第 2 轮', '第 3 轮', '第 18 动前'];
  return table(['范围', '节点', ...errorColumns], '<tbody>' + periods.map((m, i) =>
    `<tr><td>${labels[i]}</td><td>${m.n}</td>${errorCells(m)}</tr>`).join('') + '</tbody>');
}

function errorChart(rows) {
  const data = Array.from({ length: 18 }, (_, i) => errors(rows.filter(r => r.ply === i + 1)));
  const keys = Object.keys(models).filter(key => data.some(m => m[key] != null));
  const max = Math.max(1, ...data.flatMap(m => keys.map(k => m[k] ?? 0)));
  const ceiling = Math.ceil(max / 4) * 4;
  const x = i => 53 + 36 * i;
  const y = v => 178 - 148 * v / ceiling;
  const ticks = Array.from({ length: 5 }, (_, i) => {
    const value = i * ceiling / 4;
    return `<text x="28" y="${y(value) + 4}" text-anchor="end">${value}</text>
      <path d="M35 ${y(value)}H683" stroke="#dbe4dd"/>`;
  });
  const labels = data.map((_, i) => `<text x="${x(i)}" y="198">${i + 1}</text>`);
  const lines = keys.map(key => {
    let path = '', points = '';
    data.forEach((m, i) => {
      if (m[key] == null) return;
      // Do not connect across a turn with no observations for this estimator.
      path += (data[i - 1]?.[key] == null ? 'M' : 'L') + x(i) + ' ' + y(m[key]);
      points += `<circle cx="${x(i)}" cy="${y(m[key])}" r="3"><title>第 ${i + 1} 动 · ${models[key]} MAE ${fixed(m[key])} 分</title></circle>`;
    });
    return `<g fill="${colors[key]}"><path d="${path}" fill="none" stroke="${colors[key]}" stroke-width="${key === 'manual' ? 3 : 2}"/>${points}</g>`;
  });
  return `<figure><figcaption>每动开始前的 MAE（分）${keys.map(k =>
    `<span style="color:${colors[k]}">● ${models[k]}</span>`).join('')}</figcaption>
    <svg viewBox="0 0 702 206" role="img" aria-label="各方法从第 1 至 18 动预测终局分差的平均绝对误差"
      text-anchor="middle" font-size="13" fill="#4e6962">
    <rect x="251" y="3" width="216" height="179" fill="#f0f5f1"/>
    ${[1, 2, 3].map(i => `<text x="${143 + 216 * (i - 1)}" y="18">第 ${i} 轮</text>`).join('')}
    ${ticks.join('')}${labels.join('')}${lines.join('')}</svg></figure>`;
}

function scoreTable(games) {
  const body = games.map(g => {
    const rows = g.scores.map((items, seat) => {
      const label = seat === 0 ? `<td rowspan="2">第 ${escape(g.id)} 局<br><small>${escape(g.seed)}</small></td>` : '';
      const download = seat === 0 ? `<td rowspan="2"><a href="${escape(g.replay)}" download>存档</a></td>` : '';
      return `<tr>${label}<td>${seat} 席 · ${escape(g.roles[seat])}</td>
        ${items.map(n => `<td>${n}</td>`).join('')}<td><b>${sum(items)}</b></td>${download}</tr>`;
    });
    return '<tbody>' + rows.join('') + '</tbody>';
  });
  return table(['局 / 种子', '席位与版本', ...scores, '总分', '回放'], body.join(''), 'scores');
}

function gameDetails(game) {
  const m = errors(game.rows);
  const body = game.rows.map(r => `<tr>
    <td>${r.ply}</td><td>${r.actor} 席</td>
    ${Object.keys(terms).map(key => `<td>${signed(r[key])}</td>`).join('')}
    <td class="manual">${signed(r.manual)}</td><td>${signed(r.base)}</td>
    <td>${signed(r.tree)}</td><td>${signed(r.actual)}</td><td>${fixed(Math.abs(r.manual - r.actual))}</td></tr>`);
  const coverage = m.trees > 0 && m.trees < m.n ? `（${m.trees}/${m.n}）` : '';
  return `<details><summary><b>第 ${escape(game.id)} 局</b>　终局分差 ${signed(game.rows[0].actual)}
      <span>MAE　原 ${fixed(m.base)}　CatBoost ${fixed(m.tree)}${coverage}　人工 ${fixed(m.manual)}</span></summary>
    <p>0 席 · ${escape(game.roles[0])}　1 席 · ${escape(game.roles[1])}　<small>所有分差均按 0 席减 1 席计算。</small></p>
    ${table(['第几动', '行动方', ...Object.values(terms), '人工估值', '原估值', 'CatBoost', '实际终局', '人工绝对误差'],
      '<tbody>' + body.join('') + '</tbody>', 'nodes')}</details>`;
}

function renderGroup(group) {
  const { id, name, games, rows, all } = group;
  const batches = Array.from({ length: Math.ceil(games.length / 10) }, (_, i) => {
    const part = games.slice(i * 10, i * 10 + 10);
    const range = part.length === 1 ? escape(part[0].id) : `${escape(part[0].id)}–${escape(part.at(-1).id)}`;
    const label = `第 ${range} 局`;
    return { part, label, anchor: id + '-batch-' + (i + 1) };
  });
  return `<section id="${id}"><h2>${escape(name)} <small>共 ${games.length} 局</small></h2>
    <div class="overview">${roundTable(rows, all)}${errorChart(rows)}</div>
    <nav aria-label="分批计分表">${batches.map(b => `<a href="#${b.anchor}">${b.label}</a>`).join('')}</nav>
    ${batches.map(b => `<article id="${b.anchor}"><h3>${escape(name)} · ${b.label}</h3>${scoreTable(b.part)}
      <h4>逐动估值 <small>展开每局的 18 个行动起点</small></h4>
      ${b.part.map(gameDetails).join('')}
      <nav><a href="#${id}">返回本组统计</a><a href="#overview">返回全部数据组</a></nav></article>`).join('')}
    </section>`;
}

const style = `
*{box-sizing:border-box}
body{margin:auto;padding:32px 22px 64px;max-width:1270px;background:#f6f7f1;color:#193e36;
font:15px/1.65 system-ui,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums}
header{padding:22px 28px;background:#183f37;color:#fafbf1;border-radius:10px}header p{margin:7px 0 0;color:#dfeee6}
h1,h2,h3,h4{line-height:1.4}h1{font-size:clamp(24px,4vw,36px);margin:0}h2{font-size:23px;margin:32px 0 14px}
h3{font-size:18px;margin:18px 0 8px}h4{margin:14px 0 8px}small{font-size:13px;color:#526c64;font-weight:400}
p{max-width:1020px;margin:10px 0}a{color:#10604f;text-underline-offset:3px}
nav{display:flex;flex-wrap:wrap;gap:6px 22px;margin:12px 0;font-size:14px}
.overview{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}
figure{margin:0;border:1px solid #d1ded6;border-radius:8px;padding:8px 12px;background:white}
figcaption{display:flex;flex-wrap:wrap;gap:3px 13px;font-size:13px;font-weight:600}svg{width:100%;display:block}
.scroll{overflow:auto;border-radius:8px;border:1px solid #d1ded6;background:white}
table{width:100%;height:100%;border-collapse:collapse;font-size:14px;white-space:nowrap}
td,th{text-align:right;padding:7px 10px;border-bottom:1px solid #e0e8e3}
th{background:#ddeae1;font-weight:600}td:first-child,th:first-child,.scores tr:first-child td:nth-child(2),.scores th:nth-child(2){text-align:left}
tbody:last-child tr:last-child td{border-bottom:0}.manual{color:#005945;background:#eaf5ee;font-weight:650}
.gain{color:#006348}.loss{color:#9c4227}.scores tbody:nth-of-type(even){background:#f2f6f2}
.scores td{padding-block:4px}.scores tbody:hover,tr:hover td{background:#fff6d8}
.nodes td,.nodes th{font-size:13px;padding:5px 8px}.nodes tr:nth-child(6n+1) td{border-top:2px solid #b7cec2}
details{border-top:1px solid #d1ded6}summary{padding:7px 4px;cursor:pointer}summary:hover{background:#edf3ed}
summary span{float:right;font-size:14px}details[open]{padding-bottom:15px}details[open] summary{color:#006348}
article{border-top:2px solid #b9cec2;scroll-margin-top:12px}
@media(max-width:1080px){.overview{grid-template-columns:1fr}figure svg{max-width:720px;margin:auto}}
@media(max-width:680px){body{padding:15px 10px}header{padding:16px}summary span{float:none;display:block}td,th{padding:6px 8px}}
@media print{body{padding:0}nav{display:none}.scroll{overflow:visible}table,.nodes td,.nodes th{font-size:9px}td,th,.nodes td,.nodes th{padding:2px}}
`;

export function renderManualReport(groups) {
  const data = groups.map((group, i) => {
    const rows = group.games.flatMap(game => game.rows);
    return { ...group, id: 'group-' + (i + 1), rows, all: errors(rows) };
  });
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>姬路城 · 人工局面估值</title><style>${style}</style></head>
    <body><header><h1>人工局面估值能否预测终局分差？</h1>
    <p>在每次完整骰子行动开始前预测一次。分差始终按 0 席减 1 席计算，正数表示 0 席领先。</p></header>
    <nav><a href="positions.csv" download>逐动估值 CSV</a><a href="scores.csv" download>逐局计分 CSV</a></nav>
    <h2 id="overview">各组预测误差 <small>点击组名查看分轮结果和逐局回放</small></h2>
    ${errorTable(data)}
    <p>平均绝对误差（MAE）越小越好，单位为分。人工改善等于原 MAE 减去人工 MAE，正数表示误差下降。
    “—”表示没有预测。CatBoost 缺测时只统计有效节点，括号内为有效数与总数。</p>
    <p>每轮有 6 动。第 18 动前的误差也计入第 3 轮和全局。同一局的 18 次预测共用一个终局分差。
    两组长思考对局复用同一批种子，不能合并视作独立样本。回放中分差预测更准，不能直接推断实战胜率更高。</p>
    <p><b>人工估值</b>取六项之和，分别为${Object.values(terms).join('、')}。各项带正负号，表中先求和再四舍五入。</p>
    <details><summary>怎样估算剩余行动和库存？</summary>
      <p>每方有 r 次完整行动时，行动本身估为 4r² / (r + 1) 分，给兑现手头资源留出一部分时间。
      库存先扣掉按当前局面结算已有的分数，再按剩余行动折减。越接近终局，囤货能带来的额外分数越少。</p>
      <p>发展潜力估算公开的人物行动和领地收益。灯笼按剩余触发机会估算，庭院按桥上仍有骰子的概率估算。
      行动顺序考虑当前行动权和后续轮次的影响力差。终局只取实际七项分差。</p>
      <p>系数由人工设定，前四组回放用于检查和调整公式。这些误差属于回顾性结果。只要双方剩余行动数相同，行动项就会相消。</p>
    </details>
    ${data.map(renderGroup).join('')}</body></html>`;
}
