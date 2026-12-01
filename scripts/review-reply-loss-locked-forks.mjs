import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';
import {Codec,Reader,encodeAction,decodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
const original=resolve('outputs/mcts-reply-ab-v1'),out=resolve('outputs/mcts-reply-loss-review-v1/screen/original-tail/full-forks');
mkdirSync(out,{recursive:true});const read=f=>JSON.parse(readFileSync(f)),exe=join(mkdtempSync(join(tmpdir(),'wc-forks-')),'forks');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/reply-loss-locked-forks.cpp','-o',exe]);
const core=await instantiateCore(readFileSync(join(original,'rules.wasm'))),enc=p=>[p.length,...p.flatMap(encodeAction)].join(' '),sum=a=>a.reduce((a,b)=>a+b,0);
for(const [game,step] of [[9,155],[9,64],[9,92],[9,41],[9,118],[1,65],[1,108],[5,88],[5,136]]){
 let data=read(join(original,'games','game-'+game+'.json')),replay=read(join(original,'replays','game-'+game+'.json')),m=data.moves.find(m=>m.firstStep===step);
 let states=[newGame(replay.config)];for(const a of replay.actions)states.push(core.advance(states.at(-1),a));
 let root=states[step],code=new Codec(root).encode(),tail=replay.actions.slice(m.endStep);
 let input=[code.length,code.join(' '),enc(replay.actions.slice(step,m.endStep)),enc(tail)].join('\n')+'\n';
 let lines=execFileSync(exe,[],{input,encoding:'utf8',maxBuffer:256*1024*1024}).trim().split('\n'),all=[],summary;
 for(const line of lines){const r=new Reader(Float64Array.from(line.slice(2).split(' '),Number));if(line[0]==='S'){summary={visited:r.n(),distinctEndpoints:r.n(),legalTails:r.n(),improved:r.n(),capped:!!r.n()};}else{
   const grade=r.n(),scores=Array.from({length:2},()=>Array.from({length:7},()=>r.n())),path=Array.from({length:r.n()},()=>decodeAction(r));const totals=scores.map(sum);
   all.push({grade,scores,totals,margin:totals[m.seat]-totals[1-m.seat],path});
 }assert.equal(r.index,r.values.length);}
 assert.equal(all.length,summary.improved);all.sort((a,b)=>b.grade-a.grade);
 const best=all.slice(0,12).map((r,index)=>{let s=root;for(const a of r.path)s=core.advance(s,a);let sameLabels=true;
   for(const [i,a] of tail.entries()){if(formatAction(states[m.endStep+i],a).label!==formatAction(s,a).label)sameLabels=false;s=core.advance(s,a);}
   assert.deepEqual(core.scores(s),r.scores);return {...r,sameLabels,index};
 });
 const name='case-'+game+'-'+step;
 writeFileSync(join(out,name+'.json'),JSON.stringify({game,step,summary,alternatives:best,allBetter:name+'.ndjson.gz',replayTail:m.endStep})+'\n');
 writeFileSync(join(out,name+'.ndjson.gz'),gzipSync(all.map(a=>JSON.stringify(a)).join('\n')+'\n'));
 console.log(game,step,summary.legalTails,summary.improved,best[0]?.margin,best[0]?.sameLabels);
}
