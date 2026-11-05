// Static evidence report: every game has both players' seven score components.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = resolve(process.argv[2]);
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const config = existsSync(resolve(root, "config.json"))
  ? read(resolve(root, "config.json")) : {};
const title = config.name ?? "姬路城强化学习训练";
const protocol = config.reportDescription ?? "自我对弈产生新轨迹，TD(lambda) 更新价值网络，按预定时间与冻结基线对战。完整骰子行动共用 5 秒预算。";
const modelDescription = config.modelDescription ?? "4096→16→7 价值网络，公开字段采用有符号哈希。";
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
let trends = "";
const selfplay = resolve(root, "selfplay");
const hasTrainingGames = existsSync(selfplay) && readdirSync(selfplay).some(name => {
  const dir = resolve(selfplay, name, "games");
  return existsSync(dir) && readdirSync(dir).some(file => file.endsWith(".json"));
});
if (hasTrainingGames) {
  const result = spawnSync(config.python ?? "python3", [
    fileURLToPath(new URL("./plot-value-training.py", import.meta.url)), root,
  ], {
    stdio: "inherit",
    env: {
      ...process.env,
      MPLCONFIGDIR: resolve(root, "runtime/plot-cache"),
      XDG_CACHE_HOME: resolve(root, "runtime/plot-cache"),
    },
  });
  if (result.error || result.status !== 0) {
    console.error("Training curve update failed", result.error ?? result.status);
  }
  if (existsSync(resolve(root, "sampling-trend.json")) && existsSync(resolve(root, "sampling-trend.png"))) {
    const data = read(resolve(root, "sampling-trend.json"));
    trends = `<section><h2>采样得分曲线</h2><p>近 ${data.window} 局滑动均分，采样预算或对手组合变化时重新累计窗口。混合对手、模型和种子随批次变化。</p><img src="sampling-trend.png" alt="学习方与对手的训练采样均分和平均分差曲线" style="width:100%;height:auto"><p><a href="sampling-trend.json">曲线数据与逐局计分索引</a> · <a href="sampling-trend.svg">矢量曲线</a></p></section>`;
  }
}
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
      `<section><h2>${esc(name)} · ${s.completed} 局</h2><p>每次完整骰子行动预算 ${(isEval ? 5000 : s.actionBudgetMs ?? 5000) / 1000} 秒。</p>${isEval ? `<p>候选胜 ${s.after.wins}/${s.completed}，平均得分 ${s.after.meanScore.toFixed(2)}，基线 ${s.before.meanScore.toFixed(2)}，平均分差 ${s.meanScoreDifference.toFixed(2)}。这些阶段测试用于跟踪，不据此自动替换默认 AI。</p>` : "<p>训练新对局；所有计分与重放均保留。预选十局样本见 summary.json，以下展示全部对局。</p>"}<p><a href="${esc(rel(p))}">完整计分及搜索数据</a></p>${tables(s, dir, isEval)}</section>`,
    );
  }
}
writeFileSync(
  resolve(root, "index.html"),
  `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:16px/1.7 system-ui;max-width:1050px;margin:30px auto;padding:20px;background:#f5f3eb;color:#213c36}section{background:white;padding:20px;margin:24px 0}table{border-collapse:collapse;width:100%}td,th{padding:6px;border-bottom:1px solid #ddd;text-align:right}td:first-child,th:first-child{text-align:left}details{padding:12px;border-bottom:1px solid #ddd}pre{white-space:pre-wrap;overflow-wrap:anywhere}a{color:#176c61}</style><h1>${esc(title)}</h1><p>${esc(protocol)}</p><p>${esc(modelDescription)}</p><p>以下展示所有已完成对局的双方七项计分和重放。阶段对战单独保存。</p><h2>当前状态</h2><pre>${esc(JSON.stringify(status, null, 2))}</pre><p><a href="status.json">实时状态</a> · <a href="config.json">冻结协议</a> · <a href="events.jsonl">训练与评测事件</a> · <a href="run.log">本机日志</a></p>${trends}${sections.join("")}</html>`,
);
console.log(
  JSON.stringify({
    report: resolve(root, "index.html"),
    sections: sections.length,
  }),
);
