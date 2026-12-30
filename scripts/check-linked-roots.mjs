import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { core, newGame } from './native-runtime.ts';
import { formatAction } from '../src/game/action-labels.ts';
import { Codec } from '../src/game/wasm/bridge.ts';
const [src,match]=process.argv.slice(2);
assert(src && match,'Usage: node --experimental-strip-types scripts/check-linked-roots.mjs BUILD MATCH');
const dir=resolve(src);
const read=f=>JSON.parse(readFileSync(join(match,f),'utf8'));
const protocol=read('protocol.json');
assert.equal(protocol.difficulties.after,'normal');
const rows=[],data=[];
for(const {id,candidateSeat} of protocol.games) {
  const game=read('games/game-'+id+'.json');
  const save=read(game.replayPath);
  const steps=new Set(game.moves.filter(m=>m.version==='after').map(m=>m.firstStep));
  let s=newGame({...save.config,difficulty:'normal'}),ply=0;
  for(const action of save.actions) {
    if(steps.has(s.steps)) {
      assert.equal(s.phase,'turn');
      assert.equal(s.actor,candidateSeat);
      const a=new Codec(s).encode();
      rows.push([id,++ply,a.length,...a].join(' '));
      data.push({id,ply,step:s.steps,labels:core.actions(s).map(a=>formatAction(s,a).label)});
    }
    s=core.advance(s,action);
  }
  assert.equal(ply,9);
  assert.equal(s.phase,'over');
  assert.deepEqual(core.scores(s),game.scores);
}
const flags=['-std=c++20','-O3','-Wall','-Wextra','-Wpedantic','-Werror'];
if(process.platform==='darwin') {
  const headers=join(execFileSync('xcrun',['--show-sdk-path'],{encoding:'utf8'}).trim(),'usr/include/c++/v1');
  if(existsSync(headers))flags.push('-isystem',headers);
}
for (const key of ['before','after']) {
  const exe=join(dir,'check-roots-'+key);
  execFileSync(process.env.CXX || 'c++',[...flags,'-DCORE_FILE="'+join(dir,key+'.cpp')+'"','scripts/check-linked-roots.cpp','-o',exe],{stdio:'inherit'});
  const answers=execFileSync(exe,{encoding:'utf8',input:rows.join('\n')+'\n'}).trim().split('\n');
  assert.equal(answers.length,data.length);
  answers.forEach((line,i)=>{
    const [id,ply,n,nodes,...miss]=line.split(' ').map(Number);
    const r=data[i];
    assert.deepEqual([id,ply,n],[r.id,r.ply,r.labels.length]);
    r[key]={nodes,miss};
  });
  console.log(key,data.length,'turns',data.reduce((s,r)=>s+r.labels.length,0),'roots, missing',
    data.reduce((s,r)=>s+r[key].miss.length,0),'in',data.filter(r=>r[key].miss.length).length,'turns',
    data.reduce((s,r)=>s+r[key].nodes,0),'nodes');
}
const improvements=data.filter(r=>r.before.miss.some(k=>!r.after.miss.includes(k)));
const regressions=data.filter(r=>r.after.miss.some(k=>!r.before.miss.includes(k)));
console.log('Recovered roots in',improvements.length,'positions, lost roots in',regressions.length);
writeFileSync(join(dir,'root-coverage.json'),JSON.stringify(data,null,2)+'\n');
