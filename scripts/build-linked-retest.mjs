// Match the 15s experiment's seeds and seats. Reuse the original frozen
// standard core, which assigns exactly 5000 ms when called at normal difficulty.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [out, previous] = process.argv.slice(2);
assert(out && previous,'Usage: node scripts/build-linked-retest.mjs OUTPUT LONG_MATCH');
const sha = b => createHash('sha256').update(b).digest('hex');
const read = name => readFileSync(join(previous,name));
const meta = JSON.parse(read('long-build.json'));
const protocol = JSON.parse(read('protocol.json'));
assert.equal(protocol.longBuildHash,sha(read('long-build.json')));
assert.deepEqual(protocol.budgets,{after:15000,before:5000});
assert.deepEqual(protocol.difficulties,{after:'normal',before:'hard'});
assert.deepEqual(protocol.seeds,meta.seeds);
assert.equal(protocol.games.length,100);
for (const [i,job] of protocol.games.entries()) {
  assert.deepEqual(job,{id:i+1,seed:meta.seeds[Math.floor(i/2)],candidateSeat:i%2});
}
const ref = meta.builds.after;
const archive = JSON.parse(readFileSync(ref.archive+'-build.json','utf8'));
const five = readFileSync(ref.archive+'.cpp','utf8');
const wasm = readFileSync(ref.archive+'.wasm');
assert.equal(sha(five),archive.sourceSha256);
assert.equal(sha(five),ref.originalSha256);
assert.equal(sha(wasm),archive.wasmSha256);
assert.equal(five.split(ref.anchor).length,2);
assert.equal(five.replace(ref.anchor,ref.override),read('after.cpp').toString());
for (const role of ['before','after']) {
  assert.equal(sha(read(role+'.cpp')),meta.builds[role].sourceSha256);
  assert.equal(sha(read(role+'.wasm')),meta.builds[role].wasmSha256);
  assert.equal(meta.builds[role].wasmSha256,protocol.hashes[role]);
}
meta.budgets.after=5000;
meta.versions[1]='72 胜版 5 秒';
meta.builds.after={archive:ref.archive,sourceSha256:sha(five),wasmSha256:sha(wasm)};
meta.comparedProtocol=sha(read('protocol.json'));
meta.method='沿用 15 秒对照的 50 个开局和换座顺序，72 胜版恢复原来的标准档 5 秒程序。进阶基线沿用上一轮的冻结程序。双方均使用两动衔接与对手应手搜索，完整骰子行动及全部连锁选择共享 5 秒。两个 C++ 核心复核全程和七项得分。';
mkdirSync(out,{recursive:false});
const save=(name,data)=>writeFileSync(join(out,name),data,{flag:'wx'});
save('before.wasm',read('before.wasm'));
save('before.cpp',read('before.cpp'));
save('after.wasm',wasm);
save('after.cpp',five);
save('long-build.json',JSON.stringify(meta,null,2)+'\n');
console.log(meta.versions,meta.builds);
