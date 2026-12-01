import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('MCTS explores distinct complete outcomes per first action up to the reveal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'whitecastle-continuations-'));
  try {
    const binary = join(dir, 'check');
    const build = spawnSync(process.env.CXX ?? 'c++', ['-std=c++20', '-O1',
      'tests/mcts-continuation-proposals.cpp', '-o', binary], {encoding: 'utf8'});
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(binary, [], {encoding: 'utf8', timeout: 10000});
    assert.equal(run.status, 0, run.stderr || run.error?.message);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
