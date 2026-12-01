import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const flags=['-std=c++20','-O3','-Wall','-Wextra','-Wpedantic','-Werror'];
if(process.platform==='darwin'){const r=spawnSync('xcrun',['--show-sdk-path'],{encoding:'utf8'});assert.equal(r.status,0);const h=join(r.stdout.trim(),'usr/include/c++/v1');if(existsSync(h))flags.push('-isystem',h);}
for(const name of ['opening-link-priority','opening-select-value']){
 const target=join(tmpdir(),'whitecastle-'+name);
 for(const [cmd,args] of [[process.env.CXX??'c++',[...flags,'tests/'+name+'.cpp','-o',target]],[target,[]]]){const r=spawnSync(cmd,args,{stdio:'inherit'});if(r.error)throw r.error;assert.equal(r.status,0);}
}
