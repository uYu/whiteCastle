// Reopen each app-format save with the production C++ rules, audit the pair,
// and report actual final scores and the complete-die thinking times.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {core, newGame} from './native-runtime.ts';
import {openingStateHash} from './fixed-opening.ts';
import {parseSave} from '../src/game/storage.ts';
import {loadJaipurQCore, terminalWinner} from './jaipur-q-candidates.ts';

const repo = fileURLToPath(new URL('../', import.meta.url));
const dir = resolve(process.argv[2] ?? join(repo, 'outputs/jaipur-outcome-match-5s'));
const read = name => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const write = (name, data) => writeFileSync(join(dir, name), data);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const total = items => items.reduce((a, b) => a + b, 0);
const mean = items => total(items) / items.length;
const components = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const controllers = {model: '胜负价值模型', default: '默认 AI'};
const protocol = read('protocol.json');
const evaluation = existsSync(join(dir,'evaluation.json')) ? read('evaluation.json') : null;
if (evaluation) {
  assert.equal(evaluation.modelSha256,protocol.modelSha256);
  assert.equal(evaluation.defaultCoreSha256,protocol.defaultCoreSha256);
  assert.deepEqual(evaluation.seeds,protocol.seeds);
  assert.ok(['monitor','final'].includes(evaluation.suite));
}
assert.equal(protocol.budgetMs, 5000);
assert.equal(new Set(protocol.seeds).size, 5);
assert.equal(protocol.seeds.length, 5);
const build = read('core-build.json');
assert.equal(sha(readFileSync(join(repo, 'src/game/wasm/white-castle.wasm'))), build.productionWasmSha256);
assert.equal(sha(readFileSync(join(dir, 'core.wasm'))), build.wasmSha256);
assert.equal(protocol.modelSha256, build.modelSha256);
assert.equal(protocol.defaultCoreSha256, build.productionWasmSha256);
assert.equal(protocol.modelCoreSha256, build.wasmSha256);
const judge = await loadJaipurQCore(join(dir, 'core.wasm'));
const games = [];
const macros = {model: [], default: []};
const wallTimes = {model: [], default: []};
const modelSearches = {calls:0, allFirstActionsCovered:0, exhausted:0, exactWin:0, budget:0, forced:0, reserve:0};
const scoreRows = [];
const scoreHeader = ['对局', '开局种子', '座位（1起）', '控制方', '第一轮落骰顺序', ...components, '总分', '结果', '回放'];

for (const [pair, seed] of protocol.seeds.entries()) {
  const opening = read(`openings/${seed}.json`);
  for (const modelSeat of [0, 1]) {
    const gameName = `${seed}-q${modelSeat}`;
    const game = read(`games/${gameName}.json`);
    const replayName = `replays/${gameName}.json`;
    const replayBytes = readFileSync(join(dir, replayName));
    const save = parseSave(replayBytes.toString('utf8'));
    assert.equal(game.decisions.length, save.actions.length);
    assert.equal(game.cppReplayVerified, true);
    assert.equal(game.seed, seed);
    assert.equal(game.modelSeat, modelSeat);
    assert.equal(game.replayPath, replayName);
    assert.equal(game.defaultCoreSha256, protocol.defaultCoreSha256);
    assert.equal(game.modelCoreSha256, protocol.modelCoreSha256);
    assert.equal(game.modelSha256, protocol.modelSha256);
    assert.deepEqual(save.config, opening.config);
    assert.equal(save.config.seed, seed);
    assert.deepEqual(save.actions.slice(0, opening.actions.length), opening.actions);
    let state = newGame(save.config);
    const starts = new Map();
    for (const [i, action] of save.actions.entries()) {
      assert.deepEqual(game.decisions[i].action, action);
      assert.equal(game.decisions[i].step, i);
      assert.equal(game.decisions[i].actor, state.actor);
      if (i === opening.actions.length) {
        assert.equal(state.phase, 'turn');
        assert.equal(state.actor, opening.firstActor);
        assert.equal(openingStateHash(state), opening.stateHash);
        assert.equal(game.openingHash, opening.stateHash);
      }
      if (state.phase === 'turn') {
        const key = `${state.round}/${state.turn}`;
        if (!starts.has(key)) starts.set(key, {step: i, actor: state.actor});
      }
      state = core.advance(state, action);
    }
    assert.equal(state.phase, 'over');
    assert.equal(starts.size, 18);
    assert.equal(game.modelFirst, opening.firstActor === modelSeat);
    assert.deepEqual(game.terminalOrder, state.order);
    assert.equal(game.winner, terminalWinner(judge, state));
    assert.equal(game.winnerController, modelSeat === game.winner ? 'model' : 'default');
    const scores = core.scores(state);
    assert.deepEqual(scores, game.scores);
    assert.deepEqual(scores.map(total), game.totals);
    const seen = new Set();
    const gameClocks = {model: [], default: []};
    for (const m of game.macros) {
      const key = `${m.round}/${m.turn}`;
      assert.ok(!seen.has(key), 'A linked choice cannot start a second die budget');
      seen.add(key);
      assert.equal(m.stepStart, starts.get(key)?.step);
      assert.equal(m.actor, starts.get(key).actor);
      assert.equal(m.controller, m.actor === modelSeat ? 'model' : 'default');
      assert.equal(m.budgetMs, protocol.budgetMs);
      assert.ok(Number.isFinite(m.thinkMs) && m.thinkMs >= 0);
      assert.ok(Number.isFinite(m.elapsedMs) && m.elapsedMs >= 0);
      assert.ok(Math.abs(m.overBudgetMs - Math.max(0, m.thinkMs - m.budgetMs)) < .01);
      const decisions = game.decisions.slice(m.stepStart, m.stepEnd);
      assert.equal(decisions.length, m.calls);
      assert.equal(decisions.filter(d => d.action.type === 'place').length, 1);
      let spent = 0, previousDefaultRemaining = m.budgetMs;
      for (const d of decisions) {
        assert.equal(d.controller, m.controller);
        assert.equal(d.actor, m.actor);
        assert.ok(Math.abs(d.remainingBeforeMs - Math.max(0, m.budgetMs - spent)) < .01);
        if (d.source === 'model-search') {
          const stats = d.diagnostics;
          assert.ok(stats.allowed <= d.remainingBeforeMs);
          ++modelSearches.calls;
          if (stats.covered === stats.roots) ++modelSearches.allFirstActionsCovered;
          const reason = ['budget','exhausted','exactWin','forced','budget','reserve'][stats.reason];
          assert.ok(reason, 'Unknown model stopping reason');
          ++modelSearches[reason];
        }
        if (d.source === 'default-dice' && d.diagnostics?.allowanceMs > 0) {
          assert.ok(d.diagnostics.remainingMs <= previousDefaultRemaining + .01);
          previousDefaultRemaining = d.diagnostics.remainingMs;
        }
        spent += d.thinkMs;
      }
      assert.ok(Math.abs(spent - m.thinkMs) < .01);
      gameClocks[m.controller].push(m.thinkMs);
      macros[m.controller].push(m.thinkMs);
      wallTimes[m.controller].push(m.elapsedMs);
    }
    assert.equal(gameClocks.model.length, 9);
    assert.equal(gameClocks.default.length, 9);
    const number = 2 * pair + modelSeat + 1;
    for (const [seat, s] of scores.entries()) {
      scoreRows.push([number, seed, seat + 1, controllers[seat === modelSeat ? 'model' : 'default'],
        seat === opening.firstActor ? '先手' : '后手', ...s, total(s), seat === game.winner ? '胜' : '负', replayName]);
    }
    games.push({number, seed, modelSeat, modelFirst: game.modelFirst, winner: game.winnerController,
      model: game.totals[modelSeat], default: game.totals[1 - modelSeat],
      margin: game.totals[modelSeat] - game.totals[1 - modelSeat], scores, replay: replayName,
      replaySha256: sha(replayBytes), openingHash: game.openingHash, firstActor: opening.firstActor,
      initiative: state.order, maxThinkMs: Object.fromEntries(Object.entries(gameClocks).map(([k, xs]) => [k, Math.max(...xs)]))});
  }
}
assert.equal(readdirSync(join(dir, 'replays')).filter(f => f.endsWith('.json')).length, 10);
for (const seat of ['model','default']) assert.equal(macros[seat].length, 90);
const wins = list => list.filter(g => g.winner === 'model').length;
const pairs = protocol.seeds.map(seed => {
  const two = games.filter(g => g.seed === seed);
  assert.equal(two.length, 2);
  assert.equal(two[0].openingHash, two[1].openingHash);
  assert.equal(two.filter(g => g.modelFirst).length, 1);
  const first = two.find(g => g.modelFirst), second = two.find(g => !g.modelFirst);
  return {seed, modelWins: wins(two), firstMargin: first.margin, secondMargin: second.margin,
    totalMargin: first.margin + second.margin};
});
const times = Object.fromEntries(Object.entries(macros).map(([side, xs]) => [side, {
  actions: xs.length, averageMs: mean(xs), maximumMs: Math.max(...xs), above5000: xs.filter(x => x > 5000).length,
  maxWallMs: Math.max(...wallTimes[side]), maxOverBudgetMs: Math.max(0, Math.max(...xs) - protocol.budgetMs),
}]));
const summary = {games: games.length, pairedOpenings: pairs.length, modelWins: wins(games), defaultWins: 10 - wins(games),
  modelSha256: build.modelSha256, defaultWasmSha256: build.productionWasmSha256, modelWasmSha256: build.wasmSha256,
  modelFirstWins: wins(games.filter(g => g.modelFirst)), modelSecondWins: wins(games.filter(g => !g.modelFirst)),
  totalMargin: total(games.map(g => g.margin)), meanMargin: mean(games.map(g => g.margin)),
  modelMean: mean(games.map(g => g.model)), defaultMean: mean(games.map(g => g.default)),
  timing: times, modelSearches, pairs, results: games, cppReplayed: 10, ...(evaluation && {suite:evaluation.suite})};
write('match-report.json', JSON.stringify(summary, null, 2) + '\n');
function csv(rows) {
  const cell = x => '"' + String(x).replaceAll('"', '""') + '"';
  return '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
write('scores.csv', csv([scoreHeader, ...scoreRows]));
function escape(value) {
  return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
}
function table(headers, rows) {
  return '<div class="scroll"><table><thead><tr>' + headers.map(h => '<th>' + escape(h) + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map(x => '<td>' + escape(x) + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>';
}
const signed = n => n > 0 ? '+' + n : String(n);
let html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白城 · 胜负价值模型对默认 AI</title>
<style>body{max-width:68rem;margin:2rem auto 4rem;padding:0 1rem;color:#252a27;font:16px/1.65 system-ui,sans-serif}h1,h2{line-height:1.3}section{margin:2rem 0}a{color:#245e4c}.scroll{overflow-x:auto}table{border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{white-space:nowrap;padding:.24rem .65rem;border-bottom:1px solid #d2ddd5;text-align:right}th{color:#315446}td:first-child,th:first-child{text-align:left}.game{border-top:1px solid #aab9ae;margin:1.5rem 0}footer{font-size:.9rem;color:#525e56}</style></head><body>
<h1>白城 · 胜负价值模型对默认 AI</h1>
${evaluation ? '<p>' + (evaluation.suite === 'monitor' ? '阶段评测复用训练前对阵默认 AI 的五个开局。' : '最终评测使用预留的五个新开局。') + '模型 SHA-256 为 <code>' + escape(evaluation.modelSha256) + '</code>。</p>' : ''}
<p><strong>价值模型 ${summary.modelWins} 胜 ${summary.defaultWins} 负</strong>。模型执先 ${summary.modelFirstWins} 胜 ${5-summary.modelFirstWins} 负，执后 ${summary.modelSecondWins} 胜 ${5-summary.modelSecondWins} 负。双方场均得分分别为 ${summary.modelMean.toFixed(1)} 和 ${summary.defaultMean.toFixed(1)}。模型十局总分差 ${signed(summary.totalMargin)}，场均分差 ${signed(summary.meanMargin)}。</p>
<p>五个种子各生成一个固定开局，每组两局使用同一开局配置和开局动作，交换双方控制的座位。先后手按第一轮首次落骰的顺序确定。每局回放均已用正式 C++ 核心从开局重放至终局，双方七项得分与比赛记录一致。同分时采用终局顺位。</p>
<p>双方的开局选卡与初始奖励均由默认 AI 完成，并在同一开局的两场中复用。独立轮末结算也由默认 AI 控制。进入骰子行动后，价值模型按整局胜负价值选择公开行动链，默认 AI 使用生产版普通难度搜索。</p>
<p><a href="scores.csv">下载十局逐项得分 CSV</a></p><h2>逐开局对照</h2>`;
html += table(['开局种子','模型先手分差','模型后手分差','两局模型胜–负','两局总分差'], pairs.map(p =>
  [p.seed,signed(p.firstMargin),signed(p.secondMargin),`${p.modelWins}–${2-p.modelWins}`,signed(p.totalMargin)]));
html += '<h2>思考时间</h2><p>每次完整骰子行动共享 5,000 毫秒上限。思考耗时累加该行动下的选招调用。墙钟时长还包含规则推进与记录开销。所有时间均为毫秒。</p>';
html += table(['控制方','完整骰子行动','平均思考','最大思考','思考超过 5,000 的行动数','最大超额','最大墙钟时长'], Object.entries(times).map(([k,v]) =>
  [controllers[k],v.actions,v.averageMs.toFixed(1),v.maximumMs.toFixed(1),v.above5000,v.maxOverBudgetMs.toFixed(1),v.maxWallMs.toFixed(1)]));
html += `<p>模型调用行动链搜索 ${modelSearches.calls} 次，其中 ${modelSearches.allFirstActionsCovered} 次覆盖全部合法首动作，${modelSearches.exhausted} 次遍历完当前行动链候选，${modelSearches.exactWin} 次找到确定获胜的终局。模型遇到随机揭示即结束当前计划，之后的选择使用同一次骰子行动的剩余时间。</p>`;
html += '<h2>十局逐项得分与回放</h2><p>下载对应的 JSON 文件后，可在游戏中导入回放。</p>';
for (const g of games) {
  html += `<section class="game"><h3>第 ${g.number} 局 · 种子 ${g.seed} · 模型${g.modelFirst ? '先' : '后'}手</h3><p>${controllers[g.winner]} 获胜。模型分差 ${signed(g.margin)}。<a href="${g.replay}" download>下载本局回放</a></p>`;
  html += table(['控制方','座位', ...components,'总分'], [g.modelSeat,1-g.modelSeat].map(seat =>
    [controllers[seat === g.modelSeat ? 'model' : 'default'], seat+1, ...g.scores[seat],total(g.scores[seat])])) + '</section>';
}
write('report.html', html + '</body></html>\n');
execFileSync('python3', ['-m','zipfile','-c','match.zip','report.html','scores.csv','match-report.json','protocol.json','replays'], {cwd:dir});
// Add the bundle link only to the standalone copy. Extracted reports need only sibling files.
write('report.html', html.replace('</a></p><h2>逐开局对照', '</a> · <a href="match.zip">下载报告、得分与全部回放</a></p><h2>逐开局对照') + '</body></html>\n');
console.log(JSON.stringify({directory:dir, modelWins:summary.modelWins, defaultWins:summary.defaultWins,
  modelMean:summary.modelMean,defaultMean:summary.defaultMean, modelMeanMargin:summary.meanMargin, timing:times}));
