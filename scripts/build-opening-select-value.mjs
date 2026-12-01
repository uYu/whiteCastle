import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,copyFileSync as copy,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const out=resolve(process.argv[2]??'outputs/opening-select-value-20261118');
const source=resolve('outputs/opening-link-match-20261117-10s');
assert.ok(!existsSync(join(out,'build.json')),'Preserve frozen builds');mkdirSync(join(out,'cores'),{recursive:true});
const sha=x=>createHash('sha256').update(x).digest('hex');
const prior=JSON.parse(read(join(source,'protocol.json'),'utf8')),manifest=prior.builds.find(b=>b.name==='new');
const original=read(join(source,'cores/new.cpp'),'utf8'),oldBytes=read(join(source,'cores/new.wasm'));assert.equal(sha(original),manifest.sourceSha256);assert.equal(sha(oldBytes),manifest.wasmSha256);
const select=s=>{const a=s.indexOf('int openingSelect(int id) {'),b=s.indexOf('\nint openingBest(int id)',a);assert.ok(a>=0&&b>a);return {a,b,body:s.slice(a,b)};};
const oldSelect=select(original),newSelect=select(read('scripts/opening-link-search.hpp','utf8'));
const candidate=original.slice(0,oldSelect.a)+newSelect.body+original.slice(oldSelect.b);
assert.equal(candidate.replace(newSelect.body,oldSelect.body),original,'Only openingSelect may change');
const audit=original.replace('if(length<1||length>1000)return -7;','if(length<0||length>1000)return -7;').replace('if(!openingEnd(n)||!n.pending.empty()||ri!=ilen)return -7;','if(ri!=ilen)return -7;');
assert.notEqual(audit,original);
const builds=[];
for(const [name,cpp]of [['old',original],['new',candidate],['audit',audit]]){
 const cppPath=join(out,'cores',name+'.cpp'),wasmPath=join(out,'cores',name+'.wasm');write(cppPath,cpp);
 if(name==='old')copy(join(source,'cores/new.wasm'),wasmPath);
 else{const r=spawnSync(process.env.EMXX??'em++',[cppPath,...manifest.flags,'-o',wasmPath],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});if(r.error)throw r.error;assert.equal(r.status,0);}
 builds.push({name,sourceSha256:sha(cpp),wasmSha256:sha(read(wasmPath)),flags:manifest.flags});
}
write(join(out,'build.json'),JSON.stringify({parent:source,parentSourceSha256:sha(original),parentWasmSha256:sha(oldBytes),productionSourceSha256:prior.productionSourceSha256,productionWasmSha256:prior.productionWasmSha256,onlySearchChange:'openingSelect hierarchical linkage-tier UCT then value UCT within an equal empirical linkage tier; unchanged openingAllowed/openingBest/rules/score/proposals/clock/cache/op6 ABI.',valueScale:'Acting-player conditional terminal profit, min/max scaled within the eligible tier. Original sqrt(2 log N/n) exploration. No score bonus or route-specific weight.',auditCore:'Separate score/transition-only helper: op7 accepts an empty sampled prefix or an intermediate prefix for replay. Never used for a search.',builds},null,2));
console.log(out);
