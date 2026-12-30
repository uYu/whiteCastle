// Extend only the dice-action clock of the completed 5 s pooled-income run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, realpathSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

assert.equal(process.argv.length, 3, 'Usage: node scripts/build-pooled-time-match.mjs OUTPUT');
const root = resolve(process.argv[2]);
const archive = 'outputs/pooled-stock-chain-vs-5647a6f-5s-100-v1';
const original = 'outputs/linked-search-5647a6f-100-v1';
const bytes = file => readFileSync(join(archive,file));
const read = file => JSON.parse(bytes(file));
const hash = data => createHash('sha256').update(data).digest('hex');
const build = read('long-build.json'), coverage = read('coverage-build.json');
const summary = read('summary.json'), protocol = read('protocol.json');
assert(build.pooledStock && build.chain && build.triple && !build.zeroEarlyStock);
assert.deepEqual(build.budgets,{before:5000,after:5000});
assert.deepEqual(build.difficulties,{before:'normal',after:'normal'});
assert.deepEqual(build.seeds,protocol.seeds);
assert.equal(summary.gamesVerified,100);
assert.equal(summary.verifiedScoreComponents,1400);
assert.equal(protocol.hashes.after,'afb6b91d0782723da96ec5c799ebf3f6125ad859b8485f91317796e0b3862bef');
assert.equal(build.builds.after.sourceSha256,'15df9ee6b0a1c3b4572da1d6747852caae983eb03b665f63b41b883f88b2b79d');
for (const role of ['before','after']) {
  assert.equal(hash(bytes(role+'.cpp')),build.builds[role].sourceSha256);
  assert.equal(hash(bytes(role+'.wasm')),protocol.hashes[role]);
  assert.equal(summary.hashes[role],protocol.hashes[role]);
}
for (const file of ['before.cpp','before.wasm'])
  assert(bytes(file).equals(readFileSync(join(original,file))));
const reference = protocol.games.map(({id,seed,candidateSeat: seat}) => {
  const g = read('games/game-'+id+'.json');
  assert.deepEqual([g.id,g.seed,g.candidateSeat,g.hashes],[id,seed,seat,protocol.hashes]);
  assert.equal(g.moves.length,18);
  return {id,seed,seat,won:g.winner===seat,margin:g.totals[seat]-g.totals[1-seat],
    pure:g.moves.filter(m=>m.seat===seat && m.resource).length};
});
assert.equal(reference.length,100);
assert.equal(reference.filter(g=>g.won).length,74);
const source = bytes('after.cpp').toString();
const anchor = 'const double totalBudget = difficulty == 2 ? 8000 : 5000;';
const override = 'const double totalBudget = cached.diceStarted ? 10000 : (difficulty == 2 ? 8000 : 5000);';
assert.equal(source.split(anchor).length,2);
const after = source.replace(anchor,override);
assert.equal(after.replace(override,anchor),source);
mkdirSync(root,{recursive:false});
const save = (name,data) => writeFileSync(join(root,name),data,{flag:'wx'});
const json = (name,data) => save(name,JSON.stringify(data,null,2)+'\n');
for (const file of ['before.cpp','before.wasm']) save(file,bytes(file));
save('after.cpp',after);
const env={...process.env,EM_CACHE:process.env.EM_CACHE || join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
execFileSync(process.env.EMXX || 'em++',['after.cpp',...coverage.flags,'-o','after.wasm'],{env,cwd:root,stdio:'inherit'});
const builds={before:build.builds.before,after:{sourceSha256:hash(after),
  wasmSha256:hash(readFileSync(join(root,'after.wasm'))),archive,originalSha256:hash(source),anchor,override}};
assert.notEqual(builds.after.wasmSha256,protocol.hashes.after);
json('coverage-build.json',{...coverage,builds,parent:build});
json('paired-5s.json',reference);
json('long-build.json',{...build,builds,versions:['初始基线 5 秒','未来收益合并版 10 秒'],
  budgets:{before:5000,after:10000},
  method:'沿用合并版双 5 秒对测的 50 个开局，每个开局交换座位。仅将合并版每次完整骰子行动预算从 5 秒延长至 10 秒，初始基线 5647a6f 保持 5 秒。兑换、领取、支付及重新规划共享同一预算，选牌和轮末结算设置不变。'});
console.log(root,builds.after.wasmSha256);
