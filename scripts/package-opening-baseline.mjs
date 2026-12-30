// Export a self-contained record of the selected benchmark engines.
// Keep all game histories in the separate replay archive.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {resolve,join} from 'node:path';

const cwd=resolve(process.argv[2]);
const read=f=>readFileSync(join(cwd,f));
const load=f=>JSON.parse(read(f));
const sha=f=>createHash('sha256').update(read(f)).digest('hex');
const choice=load('baseline.json'),summary=load('summary.json'),protocol=load('protocol.json');
assert(protocol.openingPick && summary.openingPick);
assert.equal(summary.gamesVerified,100);
assert.equal(summary.pairCount,50);
assert.equal(summary.verifiedScoreComponents,1400);
assert.equal(sha('long-build.json'),protocol.longBuildHash);
const winner=summary.summaries[0].wins>50 && summary.interval[0]>0 ? 'after':'before';
assert.equal(summary.opening.recommended,winner);
assert.equal(choice.draftAndStartingRewards.wasmSha256,protocol.hashes[winner]);
assert.equal(choice.fromFirstDie.wasmSha256,protocol.dieEngine);
const files=new Set(['baseline.json','long-build.json','coverage-build.json','protocol.json','summary.json','使用说明.txt']);
for(const x of [choice.draftAndStartingRewards,choice.fromFirstDie]){
  assert.equal(sha(x.wasm),x.wasmSha256);
  assert.equal(sha(x.cpp),x.sourceSha256);
  files.add(x.cpp);
  files.add(x.wasm);
}
for(const g of protocol.games){
  const game=load('games/game-'+g.id+'.json');
  assert.equal(game.actionsVerified,load(game.replayPath).actions.length);
  assert.equal(game.moves.length,18);
  for(const d of game.decisions)assert.equal(d.engineHash,
    d.step<game.moves[0].firstStep?protocol.hashes[d.version]:protocol.dieEngine);
}
const docs=[
  choice.name+' · 5 秒对测基线',
  '',
  '选牌与全部起始奖励使用 '+choice.draftAndStartingRewards.wasm+'。',
  '从第一次骰子行动开始，双方都使用 '+choice.fromFirstDie.wasm+'。每个座位使用各自独立的实例。',
  '选择标准档 normal。一次完整行动内的兑换、支付、奖励与重规划共用 5 秒，调用间复用同一实例。',
  '使用项目的 C++ Wasm 桥接层加载。baseline.json 记录版本与哈希，summary.json 记录 100 局换座实测数据。',
  '完整报告和对局存档另存于 chain-100-games.zip。本包不改变游戏默认设置。',
  '',choice.rule
];
writeFileSync(join(cwd,'使用说明.txt'),docs.join('\n')+'\n');
const zip='selected-baseline.'+process.pid+'.zip';
execFileSync('zip',['-q','-X',zip,...files],{cwd});
execFileSync('unzip',['-tq',zip],{cwd});
renameSync(join(cwd,zip),join(cwd,'selected-baseline.zip'));
console.log(choice.name,choice.draftAndStartingRewards.wasm,choice.fromFirstDie.wasm);
