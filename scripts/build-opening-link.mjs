import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const out=resolve(process.argv[2]??'outputs/opening-link-first-20261117');mkdirSync(out,{recursive:true});assert.ok(!existsSync(join(out,'protocol.json')),'Preserve a declared/running experiment; use a fresh directory');
const source=read('native/white_castle.cpp','utf8'),manifest=JSON.parse(read('native/wasm-build.json'));
const sha=b=>createHash('sha256').update(b).digest('hex');assert.equal(sha(source),manifest.sourceSha256);
assert.equal(sha(source),'ce3d5f75999c80e824f115b3e9421fc8a2b48de2cfde42d5d9bc44ad1c713310');
let cpp=source;function replace(a,b){assert.equal(cpp.split(a).length,2,`Hook not unique ${a}`);cpp=cpp.replace(a,b);}
replace('int count(int limit = 2048) {',read('scripts/opening-link-search.hpp','utf8')+'\nint count(int limit = 2048) {');
replace('op > 4 || difficulty','(op > 4 && op != 6 && op != 7) || difficulty');
replace('  } else {\n    int nodes = 0;\n    double start = wc_now();',`  } else if(op==6) {
    int nodes=0;const double start=wc_now();const Action a=openingSearch(s,difficulty,nodes);
    writeAction(a);put(nodes);put(wc_now()-start);writeOpeningTrace();
  } else if(op==7) {
    const uint32_t salt=uint32_t(get());const int length=get();if(length<1||length>1000)return -7;
    State n=sampleHidden(s,salt);
    for(int i=0;i<length;i++){
      const Action a{get(),get(),get(),get(),get()};const auto acts=legal(n);
      if(invalid||std::find(acts.begin(),acts.end(),a)==acts.end())return -4;
      n=advance(std::move(n),a);
    }
    if(!openingEnd(n)||!n.pending.empty()||ri!=ilen)return -7;
    writeState(n);put(0);
  } else {
    int nodes = 0;
    double start = wc_now();`);
write(join(out,'core.cpp'),cpp);
const r=spawnSync(process.env.EMXX??'em++',[join(out,'core.cpp'),...manifest.flags,'-o',join(out,'core.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});if(r.error)throw r.error;assert.equal(r.status,0);
write(join(out,'build.json'),JSON.stringify({parentSourceSha256:sha(source),parentWasmSha256:manifest.wasmSha256,controlV1WasmSha256:sha(read('outputs/opening-joint-20261117/core.wasm')),sourceSha256:sha(cpp),wasmSha256:sha(read(join(out,'core.wasm'))),flags:manifest.flags,mode:'Link-first v2: hard eligibility for a known public main-action prefix during unfinished dice actions; separate feasibility statistics before conditional terminal profit in draft and remaining-round planning. Each actor pursues its own linkage. No main-action point bonus; op3/rules unchanged.'},null,2));
console.log(out);
