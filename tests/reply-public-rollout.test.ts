import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

test('leaf decisions use public observations and expire on a real reveal', () => {
  const dir=mkdtempSync(join(tmpdir(),'whitecastle-public-rollout-'));
  try {
    const exe=join(dir,'test');
    execFileSync(process.env.CXX??'c++',['-std=c++20','-O1','tests/reply-public-rollout.cpp','-o',exe]);
    assert.doesNotThrow(()=>execFileSync(exe,[],{timeout:10000}));
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
