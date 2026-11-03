import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Workbook, SpreadsheetFile } from "@oai/artifact-tool";

const directory = path.resolve(process.argv[2]);
const outputDir = path.resolve(process.argv[3]);
const dataset = JSON.parse(
  await fs.readFile(path.join(directory, "data/data.json"), "utf8"),
);
await fs.mkdir(outputDir, { recursive: true });
const wb = Workbook.create();
const overview = wb.worksheets.add("Overview");
const cols = (n) => {
  let s = "";
  for (n++; n; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const ranges = {};
const csv = (value) => {
  const s = value === null ? "" : String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};
for (const [name, rows] of Object.entries(dataset.tables)) {
  const sh = wb.worksheets.add(name);
  const headers = Object.keys(rows[0]);
  const matrix = [
    headers,
    ...rows.map((r) => headers.map((h) => r[h] ?? null)),
  ];
  const range = sh.getRangeByIndexes(0, 0, matrix.length, headers.length);
  range.values = matrix;
  range.format.font = { name: "Arial", size: 10, color: "#263544" };
  range.format.rowHeight = 19;
  range.format.columnWidth = 18;
  range.format.verticalAlignment = "center";
  range.format.wrapText = false;
  range.format.numberFormat = "#,##0";
  const head = sh.getRangeByIndexes(0, 0, 1, headers.length);
  head.format.fill = "#294B68";
  head.format.font = { name: "Arial", size: 10, bold: true, color: "#FFFFFF" };
  head.format.horizontalAlignment = "center";
  head.format.rowHeight = 28;
  for (let i = 0; i < headers.length; i++) {
    const column = sh.getRangeByIndexes(0, i, matrix.length, 1);
    const numeric = typeof rows[0][headers[i]] === "number";
    column.format.columnWidth = Math.max(
      14,
      Math.min(
        36,
        Math.max(
          headers[i].length + 3,
          ...rows.map((r) =>
            typeof r[headers[i]] === "string"
              ? String(r[headers[i]]).length + 2
              : 0,
          ),
        ),
      ),
    );
    if (numeric) {
      const body = sh.getRangeByIndexes(1, i, rows.length, 1);
      body.format.horizontalAlignment = "right";
      body.format.numberFormat = headers[i].endsWith("_ms")
        ? "#,##0.000"
        : headers[i] === "seed"
          ? "0"
          : "#,##0";
    }
  }
  sh.freezePanes.freezeRows(1);
  sh.freezePanes.freezeColumns(name === "Games" ? 1 : 3);
  sh.showGridLines = false;
  const table = sh.tables.add(
    `A1:${cols(headers.length - 1)}${matrix.length}`,
    true,
    `${name}Data`,
  );
  table.showFilterButton = true;
  // CSVs are exported from the same typed cells that feed the workbook.
  const readback = range.values;
  assert.deepEqual(readback, matrix);
  await fs.writeFile(
    path.join(directory, "data", `${name.toLowerCase()}.csv`),
    "\ufeff" +
      readback.map((row) => row.map(csv).join(",")).join("\r\n") +
      "\r\n",
  );
  ranges[name] = { headers, last: matrix.length };
}
const ref = (sheet, column) => {
  const t = ranges[sheet],
    c = cols(t.headers.indexOf(column));
  return `'${sheet}'!${c}2:${c}${t.last}`;
};
overview.showGridLines = false;
overview.tabColor = "#294B68";
overview.getRange("A1:H25").format.font = {
  name: "Arial",
  size: 10,
  color: "#263544",
};
overview.getRange("A1:H25").format.rowHeight = 23;
overview.getRange("A1:A25").format.columnWidth = 30;
overview.getRange("B1:B25").format.columnWidth = 18;
overview.getRange("C1:C25").format.columnWidth = 3;
overview.getRange("D1:D25").format.columnWidth = 65;
overview.getRange("A2").values = [["姬路城 · 默认 AI Self-play"]];
overview.getRange("A2").format.font = { name: "Arial", size: 14, bold: true };
overview.getRange("A3:D3").format.borders = {
  bottom: { style: "thin", color: "#294B68" },
};
overview.getRange("A4:B4").values = [["指标", "数值"]];
overview.getRange("A4:B4").format.fill = "#294B68";
overview.getRange("A4:B4").format.font = { color: "#FFFFFF", bold: true };
overview.getRange("A4:B4").format.horizontalAlignment = "center";
const scores = ref("Players", "total_score"),
  winner = ref("Games", "winner_player");
const metrics = [
  ["对局数", `=COUNTA(${ref("Games", "game_id")})`, dataset.summary.games],
  ["玩家记录数", `=COUNT(${scores})`, dataset.summary.player_records],
  [
    "完整骰子行动数",
    `=COUNTA(${ref("Turns", "macro_id")})`,
    dataset.summary.dice_actions,
  ],
  [
    "决策数",
    `=COUNTA(${ref("Decisions", "action_type")})`,
    dataset.summary.decisions,
  ],
  ["平均得分（玩家记录）", `=AVERAGE(${scores})`, dataset.summary.scores.mean],
  [
    "中位数得分（玩家记录）",
    `=MEDIAN(${scores})`,
    dataset.summary.scores.median,
  ],
  ["最低得分", `=MIN(${scores})`, dataset.summary.scores.min],
  ["最高得分", `=MAX(${scores})`, dataset.summary.scores.max],
  ["得分样本标准差", `=STDEV(${scores})`, dataset.summary.scores.sample_stddev],
  [
    "玩家 0 胜局（含等分裁定）",
    `=COUNTIF(${winner},0)`,
    dataset.summary.wins_player0,
  ],
  [
    "玩家 1 胜局（含等分裁定）",
    `=COUNTIF(${winner},1)`,
    dataset.summary.wins_player1,
  ],
  [
    "初始先手胜局",
    `=SUM(${Array.from({ length: dataset.tables.Games.length }, (_, i) => `IF('Games'!${cols(ranges.Games.headers.indexOf("initial_first_won"))}${i + 2},1,0)`).join(",")})`,
    dataset.summary.initial_first_wins,
  ],
  [
    "等分局数",
    `=SUM(${Array.from({ length: dataset.tables.Games.length }, (_, i) => `IF('Games'!${cols(ranges.Games.headers.indexOf("score_tied"))}${i + 2},1,0)`).join(",")})`,
    dataset.summary.tied_score_games,
  ],
  [
    "完整行动平均核心耗时 (ms)",
    `=AVERAGE(${ref("Turns", "core_ms")})`,
    dataset.summary.dice_core_ms.mean,
  ],
  [
    "完整行动最大核心耗时 (ms)",
    `=MAX(${ref("Turns", "core_ms")})`,
    dataset.summary.dice_core_ms.max,
  ],
];
overview.getRangeByIndexes(4, 0, metrics.length, 1).values = metrics.map(
  (m) => [m[0]],
);
overview.getRangeByIndexes(4, 1, metrics.length, 1).formulas = metrics.map(
  (m) => [m[1]],
);
overview.getRange("B5:B19").format.numberFormat = "#,##0.000";
overview.getRange("B5:B8").format.numberFormat = "#,##0";
overview.getRange("B11:B12").format.numberFormat = "#,##0";
overview.getRange("B14:B17").format.numberFormat = "#,##0";
overview.getRange("D4:D14").values = [
  ["统计口径与来源"],
  ["normal；正式默认策略；双方使用相同 Wasm。"],
  ["种子 33000–33019，初始先手两侧各 10 局。"],
  ["20 局为采样单位；同局双方记录存在相关性。"],
  ["5,000 ms 为整次骰子行动预算上限，允许提前结束。"],
  ["等分按最终行动顺序裁定胜者；score_tied 另行标记。"],
  ["Games / Players / Turns / Decisions 分别为四种数据粒度。"],
  ["时间、节点与动作来源：games/game-*.json。"],
  ["得分和盘面字段由 replays/game-*.json 重放核验。"],
  ["完整字段与单位：data/schema.json。"],
  [`Wasm: ${dataset.metadata.wasm_sha256.slice(0, 12)}`],
];
overview.getRange("D4").format.font = { bold: true };
overview.getRange("D5:D14").format.font = { italic: true, color: "#596674" };
overview.getRange("A22:B35").format.font = {
  name: "Arial",
  size: 10,
  color: "#263544",
};
overview.getRange("A22:B35").format.rowHeight = 23;
overview.getRange("A22:A35").format.columnWidth = 30;
overview.getRange("B22:B35").format.columnWidth = 18;
overview.getRange("A22:B22").values = [["每位玩家的终局平均", "均值"]];
overview.getRange("A22:B22").format.fill = "#294B68";
overview.getRange("A22:B22").format.font = { color: "#FFFFFF", bold: true };
overview.getRange("A22:B22").format.horizontalAlignment = "center";
const averages = [
  ["家臣派出数（含城门）", "courtiers"],
  ["武士派出数", "warriors"],
  ["园丁派出数", "gardeners"],
  ["家臣 · 城门人数", "courtier_floor0"],
  ["家臣 · 城内人数", "inside_courtiers"],
  ...Object.entries(dataset.metadata.score_columns).map(([en, zh]) => [
    zh + "得分",
    en,
  ]),
  ["总分", "total_score"],
];
overview.getRange("A23:A35").values = averages.map((x) => [x[0]]);
overview.getRange("B23:B35").formulas = averages.map((x) => [
  `=AVERAGE(${ref("Players", x[1])})`,
]);
overview.getRange("B23:B35").format.numberFormat = "0.000";
await wb.recalculate();
for (let i = 0; i < averages.length; i++) {
  const column = averages[i][1];
  const expected =
    dataset.tables.Players.reduce((a, p) => a + p[column], 0) /
    dataset.tables.Players.length;
  assert.ok(
    Math.abs(overview.getCell(22 + i, 1).values[0][0] - expected) < 0.00001,
  );
}
for (let i = 0; i < metrics.length; i++) {
  const actual = overview.getCell(i + 4, 1).values[0][0];
  assert.ok(typeof actual === "number", `${metrics[i][0]}: ${actual}`);
  assert.ok(
    Math.abs(actual - metrics[i][2]) < 0.00001,
    `${metrics[i][0]}: ${actual} != ${metrics[i][2]}`,
  );
}
console.log(
  (
    await wb.inspect({
      kind: "region",
      sheetId: "Overview",
      range: "A4:B19",
      maxChars: 3500,
      tableMaxRows: 16,
      tableMaxCols: 2,
    })
  ).ndjson,
);
for (const name of ["Overview", ...Object.keys(dataset.tables)]) {
  const preview = await wb.render({
    sheetName: name,
    range: name === "Overview" ? "A1:D35" : "A1:H9",
    scale: 1.4,
    format: "png",
  });
  await fs.writeFile(
    path.join(outputDir, `${name.toLowerCase()}-preview.png`),
    new Uint8Array(await preview.arrayBuffer()),
  );
}
const file = await SpreadsheetFile.exportXlsx(wb);
await file.save(path.join(outputDir, "selfplay.xlsx"));
await fs.copyFile(
  path.join(outputDir, "selfplay.xlsx"),
  path.join(directory, "data/selfplay.xlsx"),
);
console.log(
  JSON.stringify({
    output: path.join(outputDir, "selfplay.xlsx"),
    csvs: Object.keys(dataset.tables),
    formulaChecks: metrics.length,
  }),
);
