// Replay existing games only. JS prepares the initial board and archive format.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { newGame } from '../src/game/engine.ts';
import { Codec, encodeAction } from '../src/game/wasm/bridge.ts';
import { renderManualReport } from './manual-value-report.mjs';

const [out, model, extra] = process.argv.slice(2);
assert(out,'Usage: node --experimental-strip-types scripts/check-castle-manual.mjs OUTPUT [TREE_DIRECTORY] [LONG_MATCH]');
const load = p => JSON.parse(readFileSync(p,'utf8'));
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const save = (p,value) => writeFileSync(join(out,p),value);
const sum = a => a.reduce((acc,v)=>acc+v,0);
const mean = a => sum(a)/a.length;
const flags = ['-std=c++20','-O3','-Wall','-Wextra','-Wpedantic','-Werror'];
if (process.platform==='darwin') {
  const headers = join(execFileSync('xcrun',['--show-sdk-path'],{encoding:'utf8'}).trim(),'usr/include/c++/v1');
  if(existsSync(headers))flags.push('-isystem',headers);
}
if (model) {
  const metrics = load(join(model,'metrics.json'));
  assert.equal(sha(join(model,'castle-tree-weights.hpp')),metrics.weightsSha256);
  for (const file of ['native/white_castle.cpp','scripts/castle-tree-value.hpp','scripts/castle-tree-features.hpp'])
    assert.equal(sha(file),metrics.sources[file]);
  flags.push('-DWC_COMPARE_TREE','-I',resolve(model));
}
mkdirSync(join(out,'replays'),{recursive:true});
const exe=resolve(out,'check');
execFileSync(process.env.CXX || 'c++',[...flags,'scripts/castle-manual-replay.cpp','-o',exe],{stdio:'inherit'});

const fixtures = [
  ['linked','标准档 5 秒 · 原换座对照','outputs/linked-search-5647a6f-100-v1',100],
  ['advanced','进阶档 5 秒 · 停赛前完赛局','outputs/castle-tree-linked-hard-5s-100-v1',40],
  ['default','旧默认版 15 秒对 10 秒','outputs/default-15v10-20261119',20],
  ['plain','普通收益搜索 15 秒对 10 秒','outputs/plain-15v10-20261119',20],
];
if (extra) {
  const protocol = load(join(extra,'protocol.json'));
  assert(protocol.longMatch && protocol.games.length===100);
  assert.equal(load(join(extra,'summary.json')).gamesVerified,100);
  fixtures.push(['long',protocol.versions[1]+' 对 '+protocol.versions[0]+' · 新开局复核',extra,100]);
}
const fields=['ply','actor','actual','base','tree','manual','secured','tempo','stock','development','engine','initiative'];
const positions=[['组','局','种子',...fields]];
const scores=[['组','局','种子','席位','版本','家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','总分','回放']];
const summary=[];
const groups = fixtures.map(([key,name,path,n])=>{
  const protocol=load(join(path,'protocol.json'));
  const entries=(protocol.games ?? protocol.tasks).slice(0,n);
  assert.equal(entries.length,n);
  const stream=[];
  const games=entries.map((task,i)=>{
    const {id,seed}=task;
    assert.equal(id,i+1);
    const legacy=task.longSeat!==undefined;
    const game=load(join(path,'games',legacy?id+'.json':'game-'+id+'.json'));
    if (!legacy) {
      assert.equal(game.candidateSeat,task.candidateSeat);
      assert.deepEqual(game.hashes,protocol.hashes);
    } else {
      assert.equal(game.longSeat,task.longSeat);
    }
    const raw=readFileSync(join(path,game.replayPath??'replays/'+id+'.json'));
    const replay=JSON.parse(raw);
    assert.equal(replay.rulesVersion,2);
    assert.equal(replay.config.seed,seed);
    assert.equal(game.seed,seed);
    assert.equal(game.moves.length,18);
    const file='replays/'+key+'-'+id+'.json';
    const roles=[0,1].map(seat=>legacy?(seat===task.longSeat?'15 秒':'10 秒'):protocol.versions[Number(seat===task.candidateSeat)]);
    const values=[...new Codec(newGame(replay.config)).encode(),replay.actions.length,...replay.actions.flatMap(encodeAction),
      ...game.moves.map(m=>m.firstStep??m.first),...game.scores.flat()];
    stream.push(values.length+' '+values.join(' '));
    return {id,seed,replay:file,roles,scores:game.scores,raw,rows:[]};
  });
  const result=execFileSync(exe,{input:stream.join('\n')+'\n',encoding:'utf8',maxBuffer:8*1024**2}).trim().split('\n');
  assert.equal(result.length,n*18);
  for (const g of games) {
    save(g.replay,g.raw);
    delete g.raw;
    g.roles.forEach((role,seat)=>scores.push([key,g.id,g.seed,seat,role,...g.scores[seat],sum(g.scores[seat]),g.replay]));
    const actual=sum(g.scores[0])-sum(g.scores[1]);
    for (let ply=1;ply<=18;ply++) {
      const a=result[(g.id-1)*18+ply-1].split(' ').map(Number);
      assert(a.length===(model?10:9)&&a.every(Number.isFinite));
      const [actor,base,manual,secured,tempo,stock,development,engine,initiative,tree=null]=a;
      assert(Math.abs(manual-(secured+tempo+stock+development+engine+initiative))<1e-9);
      const r={ply,actor,actual,base,tree,manual,secured,tempo,stock,development,engine,initiative};
      g.rows.push(r);
      positions.push([key,g.id,g.seed,...fields.map(k=>r[k])]);
    }
  }
  const rows=games.flatMap(g=>g.rows);
  const errors=part=>Object.fromEntries(['base',...(model?['tree']:[]),'manual'].map(k=>[k,mean(part.map(r=>Math.abs(r.actual-r[k])))]));
  const last=rows.filter(r=>r.ply===18);
  const stats={key,n,all:errors(rows),rounds:[1,2,3].map(t=>errors(rows.filter(r=>Math.ceil(r.ply/6)===t))),
    last:errors(last),netLast:Object.fromEntries(['actual','base',...(model?['tree']:[]),'manual'].map(k=>[k,mean(last.map(r=>(r[k]-r.secured)*(1-2*r.actor)))]))};
  summary.push(stats);
  console.log(key, JSON.stringify(stats));
  return {name,games};
});
for(const [file,table] of [['positions.csv',positions],['scores.csv',scores]])
  save(file,'\uFEFF'+table.map(row=>row.join(',')).join('\n')+'\n');
save('index.html',renderManualReport(groups));
save('summary.json',JSON.stringify({sources:{rules:sha('native/white_castle.cpp'),manual:sha('scripts/castle-manual-value.hpp'),
  tree:model?sha(join(model,'castle-tree-weights.hpp')):null},summary},null,2)+'\n');
