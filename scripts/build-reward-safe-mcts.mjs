import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,mkdirSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {applySearchRewardFilter} from './search-reward-filter.mjs';
const parentDir=resolve(process.argv[2]),dir=resolve(process.argv[3]);
const parent=JSON.parse(readFileSync(join(parentDir,'manifest.json'),'utf8'));
const sha=x=>createHash('sha256').update(x).digest('hex');
if(existsSync(join(dir,'manifest.json'))) {
  const previous=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
  assert.ok(process.argv.includes('--refresh')&&previous.parentDir===parentDir&&
    previous.parentSourceSha256===parent.sourceSha256&&
    previous.sourceSha256===sha(readFileSync(join(dir,'reward-safe.cpp')))&&
    previous.wasmSha256===sha(readFileSync(join(dir,'after.wasm'))),
    'Preserve frozen/modified builds; refresh only a verified generated reward-safe copy');
}
const candidates=['uct-uniform.cpp','legacy-mcts.cpp','macro-mcts.cpp','stochastic-mcts.cpp'];
const file=candidates.find(name=>existsSync(join(parentDir,name))&&sha(readFileSync(join(parentDir,name)))===parent.sourceSha256);
assert.ok(file,'No supported, hash-verified MCTS source');
assert.equal(sha(readFileSync(join(parentDir,'after.wasm'))),parent.wasmSha256);
const production=readFileSync('native/white_castle.cpp','utf8');
const source=applySearchRewardFilter(readFileSync(join(parentDir,file),'utf8'),production);
mkdirSync(dir,{recursive:true});const cpp=join(dir,'reward-safe.cpp'),target=join(dir,'after.wasm');writeFileSync(cpp,source);
const env={...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const result=spawnSync(process.env.EMXX??'em++',[cpp,...parent.flags,'-o',target],{env,stdio:'inherit'});
if(result.error)throw result.error;assert.equal(result.status,0);
writeFileSync(join(dir,'manifest.json'),JSON.stringify({parentDir,parentSourceSha256:parent.sourceSha256,parentWasmSha256:parent.wasmSha256,
 sourceSha256:sha(source),wasmSha256:sha(readFileSync(target)),filterSha256:sha(production.slice(production.indexOf('bool rewardHasRoom('),production.indexOf('vector<Action> useful('))),
 flags:parent.flags,change:'Apply production C++ searchActions to every search-side legal() call, including tree expansion, proposal generation and terminal rollouts. Rule/ABI calls and frozen parent unchanged.'},null,2));
console.log(target);
