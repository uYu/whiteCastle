// Static evidence report: every game has both players' seven score components.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(process.argv[2]);
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const status = existsSync(resolve(root, "status.json"))
  ? read(resolve(root, "status.json"))
  : {};
const labels = [
  "家族分",
  "钱币与印章",
  "剩余资源",
  "岁时影响力",
  "家臣",
  "武士",
  "园丁",
];
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
const rel = (p) => (p.startsWith(root) ? p.slice(root.length + 1) : p);
function tables(summary, dir, isEval) {
  return summary.games
    .map((g, i) => {
      const seats = isEval ? [1 - g.currentSeat, g.currentSeat] : [0, 1];
      const names = isEval ? ["冻结基线", "候选模型"] : ["玩家 1", "玩家 2"];
      return `<details><summary>第 ${i + 1} 局 · 种子 ${g.seed} · ${seats.map((p) => g.scores[p]).join(" : ")}</summary><p><a href="${esc(rel(isEval ? resolve(dir, g.replay) : g.replay))}">可重放存档</a></p><table><tr><th>项目</th>${names.map((n) => `<th>${n}</th>`).join("")}</tr>${labels.map((l) => `<tr><td>${l}</td>${seats.map((p) => `<td>${g.breakdown[p][l]}</td>`).join("")}</tr>`).join("")}<tr><th>总分</th>${seats.map((p) => `<th>${g.scores[p]}</th>`).join("")}</tr></table></details>`;
    })
    .join("");
}
const sections = [];
for (const group of ["evaluations", "selfplay"]) {
  const base = resolve(root, group);
  if (!existsSync(base)) continue;
  for (const name of readdirSync(base).sort()) {
    const dir = resolve(base, name),
      p = resolve(dir, "summary.json");
    if (!existsSync(p)) continue;
    const s = read(p),
      isEval = group === "evaluations";
    sections.push(
      `<section><h2>${esc(name)} · ${s.completed} 局</h2>${isEval ? `<p>候选胜 ${s.after.wins}/${s.completed}，平均得分 ${s.after.meanScore.toFixed(2)}，基线 ${s.before.meanScore.toFixed(2)}，平均分差 ${s.meanScoreDifference.toFixed(2)}。这些阶段测试用于跟踪，不据此自动替换默认 AI。</p>` : "<p>训练新对局；所有计分与重放均保留。预选十局样本见 summary.json，以下展示全部对局。</p>"}<p><a href="${esc(rel(p))}">完整计分及搜索数据</a></p>${tables(s, dir, isEval)}</section>`,
    );
  }
}
writeFileSync(
  resolve(root, "index.html"),
  `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 20 小时训练</title><style>body{font:16px/1.7 system-ui;max-width:1050px;margin:30px auto;padding:20px;background:#f5f3eb;color:#213c36}section{background:white;padding:20px;margin:24px 0}table{border-collapse:collapse;width:100%}td,th{padding:6px;border-bottom:1px solid #ddd;text-align:right}td:first-child,th:first-child{text-align:left}details{padding:12px;border-bottom:1px solid #ddd}pre{white-space:pre-wrap;overflow-wrap:anywhere}a{color:#176c61}</style><h1>姬路城 · 20 小时自我对弈价值训练</h1><p>每 2 小时冻结模型，与启动时的固定基线交换座位对战 20 局。完整骰子行动共用 5 秒，C++ 核心处理规则、合法动作、转移和计分。无战术特判，不生成截图，默认 AI 保持原样。</p><p>每批预选 10 局样本，同时提供全部对局双方七项得分与重放。阶段对战结果不进入训练，不用于选择检查点；末轮使用预先隔离的新种子。较长训练不保证神经网络必然变强。</p><p>当前为纯学习的 4096→16→7 神经网络；不调用手写资源、灯笼、投资或待领奖励估值。公开字段采用有符号哈希，存在碰撞，非无损序列化。<a href="feature-inventory.json">字段覆盖清单</a> · <a href="feature-audit.json">字段检查</a> · <a href="figures/neural-value-architecture.png">中文模型结构图</a></p><h2>当前状态</h2><pre>${esc(JSON.stringify(status, null, 2))}</pre><p><a href="status.json">实时状态</a> · <a href="config.json">冻结协议</a> · <a href="events.jsonl">训练与评测事件</a> · <a href="run.log">本机日志</a></p>${sections.join("")}</html>`,
);
console.log(
  JSON.stringify({
    report: resolve(root, "index.html"),
    sections: sections.length,
  }),
);
