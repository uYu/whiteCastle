// Replay only. The static candidate-pool check is not a new A0 search or match.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore,Codec,Reader,encodeAction,CAP} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
const root=resolve('outputs/main-action-tiebreak-20261116'),bankRoot=resolve('outputs/opening-layer-diagnostic-20261115');
const bank=JSON.parse(read(join(bankRoot,'bank.json'),'utf8'));
const core=await instantiateCore(read(join(root,'diagnostic.wasm'))),old=await instantiateCore(read(join(root,'baseline/white-castle.wasm')));
const report:any={scope:'Static rescoring of saved public complete candidates; not the original MCTS decisions and not new A0 terminal-mean searches.',newGames:0,newSearches:0,roots:[],games:[],replayTransitions:0};
mkdirSync(join(root,'replays'),{recursive:true});
for(const g of bank.games){
 const save=JSON.parse(read(join(bankRoot,g.replay),'utf8'));let s=newGame(save.config);
 for(const a of save.actions){assert.deepEqual(core.actions(s),old.actions(s));assert.deepEqual(core.scores(s),old.scores(s));const n=core.advance(s,a);assert.deepEqual(n,old.advance(s,a));s=n;report.replayTransitions++;}
 assert.equal(s.phase,'over');assert.deepEqual(core.scores(s),g.scores);write(join(root,'replays',`game-${g.game}.json`),JSON.stringify(save));report.games.push({...g,replay:`replays/game-${g.game}.json`});
}
for(const r of bank.roots){
 const s=JSON.parse(read(join(bankRoot,r.rootFile),'utf8')),cs=r.candidates.filter((c:any)=>c.completeEligible),runs=[];
 for(const margin of [0,.25,.5,1]){
  const input=new Codec(s).encode();input.push(margin,cs.length);for(const c of cs)input.push(c.path.length,...c.path.flatMap(encodeAction));assert.ok(input.length<=CAP);
  new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);const n=core.exports.run(50,input.length,1);assert.ok(n>0&&n<=CAP,`Audit rejected ${r.key}: ${n}`);
  const reader=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice());assert.equal(reader.n(),1);const before=reader.n(),after=reader.n(),count=reader.n();assert.equal(count,cs.length);
  const opts=Array.from({length:count},()=>({score:reader.n(),mainAction:!!reader.n(),terminal:!!reader.n()}));assert.equal(reader.index,reader.values.length);
  opts.forEach((o,i)=>assert.equal(o.mainAction,cs[i].category==='personnel','Actual C++ piece progress, not entering an action menu'));
  assert.ok(opts[after].score>=opts[before].score-margin-1e-12);
  if(after!==before){assert.ok(opts[after].mainAction);assert.ok(!opts[before].mainAction);}
  runs.push({margin,before:cs[before].index,after:cs[after].index,beforeMain:opts[before].mainAction,afterMain:opts[after].mainAction,
   beforeScore:opts[before].score,afterScore:opts[after].score,scoreGap:opts[before].score-opts[after].score,
   beforePath:cs[before].path,afterPath:cs[after].path});
 }
 report.roots.push({key:r.key,game:r.game,seed:r.seed,actor:r.actor,turn:r.turn,actualHistoricalCategory:r.actualCategory,candidates:cs.length,runs});
}
report.summaries=[0,.25,.5,1].map(margin=>{const rows=report.roots.map((r:any)=>r.runs.find((x:any)=>x.margin===margin));return {margin,roots:rows.length,changed:rows.filter((r:any)=>r.before!==r.after).length,
 beforeMain:rows.filter((r:any)=>r.beforeMain).length,afterMain:rows.filter((r:any)=>r.afterMain).length,maxGap:Math.max(...rows.map((r:any)=>r.scoreGap))};});
report.status='passed';report.diagnosticSha256=createHash('sha256').update(read(join(root,'diagnostic.wasm'))).digest('hex');write(join(root,'audit.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({status:report.status,replayTransitions:report.replayTransitions,summaries:report.summaries}));
