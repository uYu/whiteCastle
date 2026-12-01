import {readFileSync as read,writeFileSync as write,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const src='outputs/opening-select-value-20261118',out='outputs/opening-prefix-paired-20261118';
const build=JSON.parse(read(src+'/build.json')).builds.find(b=>b.name==='audit');
let cpp=read(src+'/cores/audit.cpp','utf8');
assert.equal(createHash('sha256').update(cpp).digest('hex'),build.sourceSha256);
function replace(a,b){assert.equal(cpp.split(a).length,2);cpp=cpp.replace(a,()=>b);}
replace('int count(int limit = 2048) {',read('scripts/opening-prefix-probe.hpp','utf8')+'\nint count(int limit = 2048) {');
replace('(op > 4 && op != 6 && op != 7)','(op > 4 && op != 6 && op != 7 && op != 8 && op != 9)');
replace('  } else if(op==6) {',`  } else if(op==8) {
    auto plan=fixedContinuation(s,difficulty==2);put(plan.size());for(auto a:plan)writeAction(a);
  } else if(op==9) {
    auto reach=inspectReach(s,false);put(reach.truncated);put(reach.expanded);
    put(reach.witness.size());for(auto a:reach.witness)writeAction(a);
  } else if(op==6) {`);
write(out+'/probe.cpp',cpp);
execFileSync('em++',[out+'/probe.cpp',...build.flags,'-o',out+'/probe.wasm'],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
