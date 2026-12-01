import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const flags=['-std=c++20','-O3','-Wall','-Wextra','-Wpedantic','-Werror'];
if(process.platform==='darwin'){
 const sdk=spawnSync('xcrun',['--show-sdk-path'],{encoding:'utf8'});assert.equal(sdk.status,0);const headers=join(sdk.stdout.trim(),'usr/include/c++/v1');if(existsSync(headers))flags.push('-isystem',headers);
}
const target=join(tmpdir(),'whitecastle-main-action-tiebreak-test');
const compile=spawnSync(process.env.CXX??'c++',[...flags,'tests/main-action-tiebreak.cpp','-o',target],{stdio:'inherit'});if(compile.error)throw compile.error;assert.equal(compile.status,0);
const result=spawnSync(target,[],{stdio:'inherit'});if(result.error)throw result.error;assert.equal(result.status,0);
