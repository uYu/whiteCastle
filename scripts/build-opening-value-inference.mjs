// Only replace the frozen head weights in the qualified current-rule diagnostic core.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/value-opening-retrain-20261115-v2');
const dir=join(root,'model-core');assert.ok(!existsSync(join(dir,'manifest.json')));mkdirSync(dir,{recursive:true});
const sha=x=>createHash('sha256').update(x).digest('hex');
const sourceParent=read('outputs/value-cutoff-e1-20261115/cores/common.cpp','utf8');
assert.equal(sha(sourceParent),'987cd066172b102f0c4dd0014d6b069259c25e1e89696406d15846aed0cda7b6');
const bytes=read(join(root,'model.json')),model=JSON.parse(bytes);
assert.deepEqual(model.architecture,[4096,16,1]);assert.equal(model.featureVersion,3);assert.equal(model.objective,'antisymmetric-terminal-margin-residual-v1');assert.equal(model.scale,50);
const vec=(row,n)=>{assert.equal(row.length,n);return row.map(v=>{assert.ok(Number.isFinite(v));return v.toExponential(8)+'f';}).join(',');};
assert.equal(model.w1.length,4096);
const weights=`static constexpr float VW1[4096][16]={${model.w1.map(row=>'{'+vec(row,16)+'}').join(',')}};\nstatic constexpr float VB1[16]={${vec(model.b1,16)}};\nstatic constexpr float VW2[16]={${vec(model.w2,16)}};\n`;
const start=sourceParent.indexOf('static constexpr float VW1['),end=sourceParent.indexOf('double offlineFuture(',start);assert.ok(start>0&&end>start);
const source=sourceParent.slice(0,start)+weights+sourceParent.slice(end);
const path=join(dir,'opening-value.cpp'),target=join(dir,'opening-value.wasm');write(path,source);
const flags=JSON.parse(read('native/wasm-build.json','utf8')).flags;
const proc=spawnSync(process.env.EMXX??'em++',[path,...flags,'-o',target],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});if(proc.error)throw proc.error;assert.equal(proc.status,0);
write(join(dir,'manifest.json'),JSON.stringify({sourceSha256:sha(source),wasmSha256:sha(read(target)),modelSha256:sha(bytes),parentSourceSha256:sha(sourceParent),onlyWeightsReplaced:true,
 architecture:[4096,16,1],featureVersion:3,operationsUsed:[0,1,2,16,17,30],noSearchOrNewGames:true,flags},null,2));console.log(target);
