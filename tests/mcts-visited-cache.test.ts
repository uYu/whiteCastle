import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

for (const variant of ['atomic', 'macro']) {
  test(`${variant} MCTS reroots a leaf without selecting an unvisited edge`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'whitecastle-visited-cache-'));
    try {
      const binary = join(dir, 'check');
      const flags = variant === 'macro' ? ['-DTEST_MACRO_MCTS'] : [];
      const build = spawnSync(process.env.CXX ?? 'c++', ['-std=c++20', '-O1', ...flags,
        'tests/mcts-visited-cache.cpp', '-o', binary], {encoding: 'utf8'});
      assert.equal(build.status, 0, build.stderr);
      const run = spawnSync(binary, [], {encoding: 'utf8', timeout: 10000});
      assert.equal(run.status, 0, run.stderr || run.error?.message);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
}
