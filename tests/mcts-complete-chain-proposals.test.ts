import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {applyCompleteChainProposals} from '../scripts/mcts-complete-chain-proposals.mjs';

const frozen='outputs/mcts-reply-ab-v1/macro-after.cpp';
test('completed continuations retain deep legal alternatives, cut at a reveal and share the deadline',
  {skip:!existsSync(frozen)},()=>{
    const dir=mkdtempSync(join(tmpdir(),'wc-public-chain-'));
    try {
      const core=join(dir,'core.cpp'),binary=join(dir,'check');
      writeFileSync(core,applyCompleteChainProposals(readFileSync(frozen,'utf8')));
      execFileSync(process.env.CXX??'c++',['-std=c++20','-O1','-Wall','-Wextra','-Wpedantic','-Werror',
        '-DWC_COMPLETE_CHAIN_CORE="'+core+'"','tests/mcts-complete-chain-proposals.cpp','-o',binary]);
      execFileSync(binary,[],{timeout:10000});
    } finally {
      rmSync(dir,{recursive:true,force:true});
    }
  });
