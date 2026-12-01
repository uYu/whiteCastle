import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {newGame} from '../../../src/game/engine.ts';
import {Codec,Reader,decodeAction,encodeAction,instantiateCore} from '../../../src/game/wasm/bridge.ts';
const dir=path.dirname(fileURLToPath(import.meta.url)), archive=path.resolve(dir,'../../main-action-match-20261116');
const read=f=>JSON.parse(fs.readFileSync(path.join(dir,f)));
const hash=x=>createHash('sha256').update(x).digest('hex');
const bytes=fs.readFileSync(path.join(dir,'../before.wasm')), frozenSource=fs.readFileSync(path.join(dir,'../before.cpp'));
const build=read('../before-build.json');
assert.equal(hash(bytes),build.wasmSha256);assert.equal(hash(frozenSource),build.sourceSha256);
const core=await instantiateCore(bytes);
const old=read('baseline.json'),candidate=read('candidate.json'), configs=[],input=[];
const worlds=64, labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
for(const game of [4,10]) {
  const b=old.data.find(x=>x.game===game), c=candidate.data.find(x=>x.game===game);
  assert(b.seed===c.seed && b.step===c.step && b.actor===c.actor);
  const replayFile=path.join(archive,'replays','game-'+game+'.json');
  const replay=JSON.parse(fs.readFileSync(replayFile));
  const start=replay.actions.slice(0,b.step).reduce((s,a)=>core.advance(s,a),newGame(replay.config));
  assert.equal(start.actor,b.actor);
  const encoded=new Codec(start).encode();
  configs.push({game,seed:b.seed,actor:b.actor,step:b.step,paths:[b.actions,c.actions],encodedStart:encoded});
  input.push([game,worlds,encoded.length,...encoded].join(' '));
  for(const p of [b.actions,c.actions])input.push([p.length,...p.flatMap(encodeAction)].join(' '));
}
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'whitecastle-heldout-')),bin=path.join(temp,'probe');
const native=path.join(dir,'heldout-replay.cpp');
execFileSync('c++',['-std=c++20','-O3',native,'-o',bin]);
const raw=execFileSync(bin,[],{input:input.join('\n')+'\n',encoding:'utf8',maxBuffer:64*1024*1024});
const rows=[],replays=[];
for(const line of raw.trim().split('\n')) {
  const a=line.split(' ').map(Number),[game,side,world,salt,prefix,winnerSeat]=a;
  const config=configs.find(x=>x.game===game);
  const own=a.slice(6,13),opponent=a.slice(13,20);
  assert.equal(a.length,21+a[20]*5);
  const r=new Reader(Float64Array.from(a.slice(21)));
  const actions=Array.from({length:a[20]},()=>decodeAction(r));
  const sum=v=>v.reduce((a,b)=>a+b,0),margin=sum(own)-sum(opponent);
  rows.push({game,side,world,salt,prefix,winnerSeat,own,opponent,margin,objective:margin||(winnerSeat===config.actor?.25:-.25)});
  replays.push({game,side,world,salt,actions});
}
assert.equal(rows.length,worlds*4);
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
const summaries=configs.map(c=>{
  const groups=[0,1].map(side=>rows.filter(r=>r.game===c.game&&r.side===side));
  for(let j=0;j<worlds;j++)assert.equal(groups[0][j].salt,groups[1][j].salt);
  const paired=field=>{
    const deltas=groups[1].map((x,i)=>x[field]-groups[0][i][field]);const m=mean(deltas);
    const se=Math.sqrt(deltas.reduce((acc,x)=>acc+(x-m)**2,0)/((worlds-1)*worlds));
    return {mean:m,se,interval95:[m-1.99834*se,m+1.99834*se],positive:deltas.filter(d=>d>0).length,zero:deltas.filter(d=>d===0).length,negative:deltas.filter(d=>d<0).length};
  };
  return {game:c.game,seed:c.seed,actor:c.actor,step:c.step,worlds,variants:groups.map((g,i)=>({variant:i?'candidate':'baseline',fullPrefix:g.filter(r=>r.prefix===c.paths[i].length).length,
  ownSeven:labels.map((_,k)=>mean(g.map(r=>r.own[k]))),opponentSeven:labels.map((_,k)=>mean(g.map(r=>r.opponent[k]))),meanMargin:mean(g.map(r=>r.margin)),wins:g.filter(r=>r.objective>0).length})),pairedMargin:paired('margin'),pairedInitiativeObjective:paired('objective')};
});
const metadata={baselineBuild:build,caseInputs:configs,worlds,saltFormula:'uint32(9000001 + j) * 0x85ebca6b mod 2^32',labels,variantCodes:['baseline','candidate'],method:'Independent common sampled decks/future rolls. Before each fixed atom require exact publicHash match against recorded root continuation; on deviation 48-wide 18,000-node before.cpp continuation. Both sides then use unchanged standard rollout, width 16, per-segment 2,200 nodes. Each trace replays from the sampled state and must equal the frozen uninstrumented rollout at terminal. The paired t(63) interval quantifies Monte Carlo variation on each selected position under that policy. WinnerSeat is initiative for tie resolution.',summaries};
fs.writeFileSync(path.join(dir,'heldout-summary.json'),JSON.stringify(metadata,null,2)+'\n');
fs.writeFileSync(path.join(dir,'heldout-samples.json'),JSON.stringify(rows)+'\n');
fs.writeFileSync(path.join(dir,'heldout-simulation-replays.json.gz'),gzipSync(JSON.stringify(replays)));
console.log(JSON.stringify(summaries));
