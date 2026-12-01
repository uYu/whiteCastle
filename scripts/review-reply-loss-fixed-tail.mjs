import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {Codec,encodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
const archive=resolve('outputs/mcts-reply-ab-v1'),dir=resolve('outputs/mcts-reply-loss-review-v1/screen'),out=join(dir,'original-tail');
mkdirSync(out,{recursive:true});
const read=f=>JSON.parse(readFileSync(f)),sum=a=>a.reduce((t,x)=>t+x,0),serial=path=>[path.length,...path.flatMap(encodeAction)].join(' ');
const ref=await instantiateCore(readFileSync(join(archive,'rules.wasm'))),exe=join(mkdtempSync(join(tmpdir(),'wc-loss-locked-')),'locked');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/reply-loss-fixed-tail.cpp','-o',exe]);
const summary=[];
for(const c of read(join(dir,'coverage.json'))){
 const tag='case-'+c.game+'-'+c.step,g=read(join(archive,'games','game-'+c.game+'.json')),r=read(join(archive,'replays','game-'+c.game+'.json')),
   m=g.moves.find(x=>x.firstStep===c.step),b=read(join(dir,tag+'.json')),s=read(join(dir,'targeted',tag+'.json'));
 const states=[newGame(r.config)];for(const a of r.actions)states.push(ref.advance(states.at(-1),a));
 const root=states[c.step],encoded=new Codec(root).encode(),tail=r.actions.slice(m.endStep),actual=r.actions.slice(c.step,m.endStep);
 const candidates=[{index:-1,source:'actual',path:actual},...b.fastCandidates.map(x=>({source:'screen',index:x.index,path:x.path})),...s.alternatives.map(x=>({source:'targeted',index:x.index,path:x.path}))];
 const input=[encoded.length,encoded.join(' '),serial(actual),serial(tail),candidates.length,...candidates.map((v,i)=>i+' '+serial(v.path))].join('\n')+'\n';
 const records=execFileSync(exe,[],{input,encoding:'utf8'}).trim().split('\n').map(line=>{
   const n=line.split(' ').map(Number),num=n[0],scores=[n.slice(1,8),n.slice(8,15)],totals=scores.map(sum),initiative=n[15];
   return {...candidates[num],scores,totals,margin:totals[m.seat]-totals[1-m.seat],winner:totals[0]===totals[1]?initiative:Number(totals[1]>totals[0])};
 });
 const hist=records[0];assert.deepEqual(hist.scores,g.scores);
 const above=records.filter(x=>x.margin>hist.margin||(x.margin===0&&hist.margin===0&&x.winner===m.seat));
 above.sort((a,b)=>b.margin-a.margin||Number(b.winner===m.seat)-Number(a.winner===m.seat));
 const reps=[];const first=new Set();
 for(const x of above){const firstKey=JSON.stringify(x.path[0]);if(first.has(firstKey)&&reps.length>5)continue;first.add(firstKey);
   let t=root;for(const a of x.path)t=ref.advance(t,a);let sameLabels=true;
   for(const [j,a] of tail.entries()){
     const original=states[m.endStep+j];if(formatAction(original,a).label!==formatAction(t,a).label)sameLabels=false;
     const next=ref.advance(t,a);if(next.round>t.round)assert.deepEqual(next.bridges,states[m.endStep+j+1].bridges);
     t=next;
   }
   assert.deepEqual(ref.scores(t),x.scores);reps.push({...x,sameLabels});
   if(reps.length===15)break;
 }
 writeFileSync(join(out,tag+'.json'),JSON.stringify({game:c.game,step:c.step,historical:hist,examined:candidates.length,valid:records.length,
   strictImprovement:above.length,candidates:reps,continuationFrom:m.endStep,allLegalScores:tag+'-legal.ndjson.gz'})+'\n');
 writeFileSync(join(out,tag+'-legal.ndjson.gz'),gzipSync(records.map(x=>JSON.stringify(x)).join('\n')+'\n'));
 summary.push({game:c.game,step:c.step,actual:hist.margin,maximum:records.reduce((n,x)=>Math.max(n,x.margin),hist.margin),above:above.length,sameLabelsBest:reps.find(x=>x.sameLabels)?.margin});
}
writeFileSync(join(out,'summary.json'),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify(summary.filter(x=>x.above)));
