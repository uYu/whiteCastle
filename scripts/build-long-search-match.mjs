// Freeze the 72-win version and the latest advanced baseline. The only
// source change for the former is its allowance for a whole die action.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [out, linked='outputs/linked-search-5647a6f-100-v1', hard='outputs/castle-tree-linked-hard-5s-100-v1'] = process.argv.slice(2);
assert(out, 'Usage: node scripts/build-long-search-match.mjs OUTPUT [LINKED_MATCH] [HARD_MATCH]');
const read = (dir,name) => JSON.parse(readFileSync(join(dir,name),'utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');
const prior = read(linked,'protocol.json'), last = read(hard,'protocol.json');
const linkedBuild = read(linked,'after-build.json'), hardBuild = read(hard,'tree-build.json');
const report = read(linked,'summary.json');
assert.equal(report.gamesVerified,100);
assert.equal(report.summaries.find(row => row.role==='after').wins,72);
assert.equal(prior.hashes.after,linkedBuild.wasmSha256);
assert.equal(report.hashes.after,prior.hashes.after);
assert.equal(prior.config.difficulty,'normal');
assert.equal(prior.completeDieBudgetMs,5000);
assert.equal(last.config.difficulty,'hard');
assert.equal(last.completeDieBudgetMs,5000);
assert.equal(hardBuild.production.sourceSha256,linkedBuild.sourceSha256);
const versions = ['进阶基线 5 秒','72 胜版 15 秒'];
const budgets = {before:last.completeDieBudgetMs,after:15000};
const difficulties = {before:last.config.difficulty,after:prior.config.difficulty};
const seeds = Array.from({length:50},(_,i) => 6123701+i);
const used = new Set([...last.seeds,...prior.seeds]);
assert(seeds.every(seed=>!used.has(seed)));
const before = readFileSync(join(hard,'before.cpp'),'utf8');
const binary = readFileSync(join(hard,'before.wasm'));
assert.equal(sha(binary),hardBuild.builds.before.wasmSha256);
assert.equal(sha(binary),last.hashes.before);
assert.equal(sha(before),hardBuild.builds.before.sourceSha256);
const source = readFileSync(join(linked,'after.cpp'),'utf8');
assert.equal(sha(source),linkedBuild.sourceSha256);
assert.equal(sha(readFileSync(join(linked,'after.wasm'))),linkedBuild.wasmSha256);
const anchor = 'const double totalBudget = difficulty == 2 ? 8000 : 5000;';
assert.equal(source.split(anchor).length,2);
assert.equal(source.replace(anchor,'const double totalBudget = 5000; // Advanced equal-time match only.'),before);
const override = 'const double totalBudget = cached.diceStarted ? 15000 : (difficulty == 2 ? 8000 : 5000);';
const after = source.replace(anchor,override);
const env = {...process.env,EM_CACHE:process.env.EM_CACHE || join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const compiler = process.env.EMXX || 'em++';
const version = execFileSync(compiler,['--version'],{env,encoding:'utf8'}).split('\n')[0];
mkdirSync(out,{recursive:false});
const save = (name,data) => writeFileSync(join(out,name),data,{flag:'wx'});
save('before.cpp',before);
save('before.wasm',binary);
save('after.cpp',after);
execFileSync(compiler,['after.cpp',...linkedBuild.flags,'-o','after.wasm'],{cwd:out,env,stdio:'inherit'});
const builds = {
  before:{sourceSha256:sha(before),wasmSha256:sha(binary),archive:join(hard,'before')},
  after:{sourceSha256:sha(after),wasmSha256:sha(readFileSync(join(out,'after.wasm'))),
    archive:join(linked,'after'),originalSha256:sha(source),anchor,override,compiler:version,flags:linkedBuild.flags},
};
const method = '72 胜版保留原对战的标准档和两动衔接搜索，仅把每次完整骰子行动预算改为 15 秒。进阶基线沿用上一轮的 5 秒版本。双方不使用估值模型，整动内兑换、支付和奖励共享预算。每个新开局换座打两局，两个 C++ 核心复核全程和七项得分。';
const meta = {versions,budgets,difficulties,builds,seeds,method};
save('long-build.json',JSON.stringify(meta,null,2)+'\n');
console.log(versions,builds.before.wasmSha256,builds.after.wasmSha256);
