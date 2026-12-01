import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/match'),root=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/performance');
const protocol=JSON.parse(readFileSync(join(parent,'protocol.json'),'utf8')),builds=[];
for(const b of protocol.builds){
 const source=join(parent,'cores',b.name+'.cpp'),wasm=join(root,'dlmalloc-'+b.name+'.wasm');
 assert.equal(b.flags.filter(f=>f==='-sMALLOC=emmalloc').length,1);
 const flags=b.flags.map(f=>f==='-sMALLOC=emmalloc'?'-sMALLOC=dlmalloc':f);
 const p=spawnSync(process.env.EMXX??'em++',[source,...flags,'-o',wasm],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
 if(p.error)throw p.error;assert.equal(p.status,0);
 builds.push({name:b.name,parentSourceSha256:b.sourceSha256,parentWasmSha256:b.wasmSha256,wasmSha256:createHash('sha256').update(readFileSync(wasm)).digest('hex'),flags});
}
writeFileSync(join(root,'dlmalloc-build.json'),JSON.stringify({scope:'Frozen C++ source unchanged; only linker allocator selection emmalloc -> dlmalloc',builds},null,2));
console.log('Built isolated allocator comparison');
