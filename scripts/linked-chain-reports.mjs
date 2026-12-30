import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const reporter = fileURLToPath(new URL('./report-linked-search-match.mjs', import.meta.url));

// Workers finish out of order. Queue only complete prefixes of ten games and
// let one independent reporter replay them without blocking the live monitor.
export function chainReports(root, games) {
  const count = games.length;
  const file = name => join(root, name);
  let next = 10;
  let queue = Promise.resolve();
  const failures = [];

  async function report(n) {
    const args = ['--experimental-strip-types', reporter, root];
    if (n < count) args.push('--through', String(n));
    const log = file('report-' + n + '.log');
    try {
      const { stdout, stderr } = await run(process.execPath, args, { maxBuffer: 4 * 1024 * 1024 });
      writeFileSync(log, stdout + stderr);
      const folder = n === count ? root : file('through-' + n);
      const summary = JSON.parse(readFileSync(join(folder, 'summary.json'), 'utf8'));
      assert.equal(summary.gamesVerified, n);
      assert.equal(summary.verifiedScoreComponents, n * 14);
      console.log('已核验前', n, '局', join(folder, 'index.html'));
    } catch (error) {
      writeFileSync(log, error.stack + '\n' + (error.stderr ?? ''));
      throw error;
    }
  }

  function update() {
    while (next < count && games.slice(next - 10, next).every(({id}) => existsSync(file('games/game-' + id + '.json')))) {
      const n = next;
      next += 10;
      if (existsSync(file('through-' + n + '/index.html'))) continue;
      queue = queue.then(() => report(n)).catch(error => {
        console.error('阶段赛报失败，将在完赛后重试', n, error.message);
        failures.push(n);
      });
    }
  }

  async function finish() {
    await queue;
    await report(count);
    const files = ['live.html', 'monitor-data.js', 'index.html', 'scores.csv', 'moves.csv',
      'protocol.json', 'summary.json', 'long-build.json',
      ...['coverage-build.json', 'chain-build.json', 'paired-5s.json', 'opening.csv', 'opening-pairs.csv', 'baseline.json', 'clocks.csv']
        .filter(name => existsSync(file(name))),
      ...games.flatMap(({id}) => ['games/game-' + id + '.json', 'replays/game-' + id + '.json'])];
    const temp = 'chain-' + count + '-games.' + process.pid + '.zip';
    await run('zip', ['-q', '-X', temp, ...files], { cwd: root });
    await run('unzip', ['-tq', temp], { cwd: root });
    renameSync(file(temp), file('chain-' + count + '-games.zip'));
    for (const n of failures) await report(n);
  }

  return { update, finish };
}
