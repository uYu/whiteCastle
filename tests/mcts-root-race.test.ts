import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('paired terminal differences can overturn a misleading root estimate and preserve an exact value', () => {
  const directory=mkdtempSync(join(tmpdir(),'wc-root-race-unit-'));
  try {
    const binary=join(directory,'check');
    execFileSync(process.env.CXX??'c++',['-std=c++17','tests/mcts-root-race.cpp','-o',binary]);
    assert.equal(execFileSync(binary,{encoding:'utf8'}),'');
  } finally {
    rmSync(directory,{recursive:true,force:true});
  }
});
