import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('C++ main-action preference respects score, terminal, visibility and paired-sample boundaries',()=>{
 const result=spawnSync(process.execPath,['scripts/test-main-action-tiebreak.mjs'],{cwd:fileURLToPath(new URL('..',import.meta.url)),encoding:'utf8',timeout:30000});
 if(result.error)throw result.error;assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
 assert.match(result.stdout,/main-action|Main-action/);
});
