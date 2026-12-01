import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {newGame, DEFAULT_CONFIG} from '../src/game/engine.ts';
import {Codec} from '../src/game/wasm/bridge.ts';

for(const variant of ['opening-link','opening-joint']) {
  test(variant+' completes a promoted root without losing its old edge evidence',()=>{
    const dir=mkdtempSync(join(tmpdir(),'whitecastle-root-reuse-'));
    try {
      const exe=join(dir,'probe');
      const flags=['-std=c++20','-O1','-Wall','-Wextra','-Wpedantic','-Werror'];
      if(variant==='opening-joint')flags.push('-DOPENING_JOINT');
      const build=spawnSync(process.env.CXX??'c++',[...flags,'tests/opening-root-reuse.cpp','-o',exe],{encoding:'utf8'});
      assert.equal(build.status,0,build.stderr);
      const input=new Codec(newGame({...DEFAULT_CONFIG,seed:41708})).encode();
      const run=spawnSync(exe,[],{input:input.length+'\n'+input.join(' '),encoding:'utf8'});
      assert.equal(run.status,0,run.stderr);
    } finally {
      rmSync(dir,{recursive:true,force:true});
    }
  });
}
