import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';

const official=process.argv.includes('--official');
const dir=official?'outputs/default-15v10-20261119':'outputs/plain-15v10-20261119',read=p=>JSON.parse(readFileSync(dir+'/'+p)),p=read('protocol.json');
const hash=b=>createHash('sha256').update(b).digest('hex');
const refBytes=readFileSync('src/game/wasm/white-castle.wasm');
assert.equal(hash(refBytes),p.rules);assert.equal(hash(readFileSync('native/white_castle.cpp')),p.base);
if(official){
 const original=readFileSync('native/white_castle.cpp','utf8');
 assert.deepEqual(p.tasks,JSON.parse(readFileSync('outputs/plain-15v10-20261119/protocol.json')).tasks);
 for(const seconds of [10,15]){
  const src=readFileSync(dir+'/build/dice-'+seconds+'.cpp','utf8');
  const line='const double totalBudget = difficulty == 2 ? 8000 : 5000;';
  assert.equal(src,original.replace(line,`const double totalBudget = cached.diceStarted ? ${seconds*1000} : (difficulty == 2 ? 8000 : 5000);`));
  assert.equal(hash(src),p.builds[seconds].source);
  assert.equal(hash(readFileSync(dir+'/build/dice-'+seconds+'.wasm')),p.builds[seconds].wasm);
 }
}else{
assert.equal(hash(readFileSync(dir+'/build/experiment.wasm')),p.search);
const src=readFileSync(dir+'/build/experiment.cpp','utf8');
assert(!src.includes('best = preferMainActionTrial'));assert(!src.includes('openingSearch('));
}
const ref=await instantiateCore(refBytes),rows=[];
const sum=x=>x.reduce((s,n)=>s+n,0);
for(const game of p.tasks){
 if(!existsSync(dir+'/games/'+game.id+'.json')){assert(process.argv.includes('--partial'));continue;}
 const d=read('games/'+game.id+'.json'),r=read('replays/'+game.id+'.json');let s=newGame(r.config);
 assert.equal(r.config.seed,game.seed);
 let macro=0,round=1;
 for(const [i,a] of r.actions.entries()){
  s=ref.advance(s,a);
  if(s.round!==round){assert.deepEqual(s.bridges,d.dice[s.round]);round=s.round;}
  if(i+1===d.moves[macro]?.last){
   assert.deepEqual(ref.scores(s),d.moves[macro].scores);
   macro++;
  }
 }
 const scores=ref.scores(s),totals=scores.map(sum);
 assert.equal(s.phase,'over');assert.equal(macro,18);
 assert.deepEqual(scores,d.scores);assert.deepEqual(totals,d.totals);
 assert.equal(totals[0]===totals[1]?s.order[0]:Number(totals[1]>totals[0]),d.winner);
 for(const seat of [0,1]){
  const ms=d.moves.filter(m=>m.actor===seat),seconds=seat===game.longSeat?15:10;
  assert.equal(ms.length,9);const coreMs=sum(ms.map(m=>m.coreMs)),cpuMs=sum(ms.map(m=>m.cpuMs));
  rows.push({id:d.id,seed:d.seed,seat,seconds,score:totals[seat],margin:totals[seat]-totals[1-seat],win:d.winner===seat,tied:totals[0]===totals[1],maxMs:Math.max(...ms.map(m=>m.coreMs)),coreMs,cpuMs,main:ms.slice(0,3).filter(m=>m.main).length,resource:ms.slice(0,3).filter(m=>m.resource).length,worlds:sum(ms.map(m=>sum(d.decisions.filter(x=>x.step>=m.first&&x.step<m.last).map(x=>x.worlds||0))))});
 }
}
const arms=[15,10].map(seconds=>{
 const xs=rows.filter(r=>r.seconds===seconds);return {seconds,n:xs.length,wins:xs.filter(x=>x.win).length,tied:xs.filter(x=>x.tied).length,score:sum(xs.map(x=>x.score))/xs.length,net:sum(xs.map(x=>x.margin))/xs.length,resource:sum(xs.map(x=>x.resource)),main:sum(xs.map(x=>x.main)),noMain:xs.filter(x=>x.main===0).length,allResource:xs.filter(x=>x.resource===3).length,maxMs:Math.max(...xs.map(x=>x.maxMs)),cpuRatio:sum(xs.map(x=>x.cpuMs))/sum(xs.map(x=>x.coreMs)),worlds:sum(xs.map(x=>x.worlds))};
});
if(!process.argv.includes('--partial')){
 assert.equal(rows.length,40);const monitor=read('status.json');assert.equal(monitor.n,20);assert.equal(monitor.pairs,10);
 for(const g of monitor.games)assert(g.series.every(v=>v.length===9));
 writeFileSync(dir+'/verification.json',JSON.stringify({verifiedGames:20,verifiedDice:360,verifiedScoreComponents:280,arms,rows},null,2));
}
console.log(JSON.stringify(arms));
