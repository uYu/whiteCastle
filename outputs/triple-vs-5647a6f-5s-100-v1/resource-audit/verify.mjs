import {newGame} from '../../../src/game/engine.ts';
import {decodeAction,Reader,instantiateCore} from '../../../src/game/wasm/bridge.ts';
import {formatAction} from '../../../src/game/action-labels.ts';
import {readFileSync as load,writeFileSync as save} from 'node:fs';
import {isDeepStrictEqual as same} from 'node:util';
import assert from 'node:assert/strict';
const read=f=>JSON.parse(load(f));
const [core,other]=await Promise.all(['before','after'].map(x=>instantiateCore(load('../'+x+'.wasm'))));
const rows=[],resources=read('../protocol.json').resources;
function check(s,a){assert(core.actions(s).some(x=>same(x,a)));const n=core.advance(s,a);assert.deepEqual(n,other.advance(s,a));return n;}
const data=load('current.out','utf8').trim().split('\n').map(x=>x.split(' ').map(Number));
for(let id=1;id<=100;id++){
 const game=read('../games/game-'+id+'.json'),r=read('../'+game.replayPath);
 const states=[newGame(r.config)];
 for(const a of r.actions)states.push(core.advance(states.at(-1),a));
 assert.deepEqual(core.scores(states.at(-1)),game.scores);
 for(const [i,seat,ply,mode,nodes,extra,steps,...nums] of data.filter(x=>x[0]===id)){
  const moves=game.moves.filter(m=>m.seat===seat),m=moves[ply-1],role=m.version;
  assert(m.resource);
  const reader=new Reader(Float64Array.from(nums)),choice=Array.from({length:steps},()=>decodeAction(reader)),best=[];
  while(reader.index<nums.length)best.push(decodeAction(reader));
  const labels=[];
  if(mode!==3){
    let s=states[m.firstStep];const p=s.players[seat];
    for(const a of choice){labels.push(formatAction(s,a).label);s=check(s,a);}
    const q=s.players[seat];
    assert(s.phase==='over'||s.phase==='round'||s.turn!==m.turn||s.round!==m.round);
    assert(q.warriors.length>p.warriors.length||q.gardeners.length>p.gardeners.length||q.courtiers.length>p.courtiers.length||p.courtiers.some((c,j)=>c.floor<q.courtiers[j].floor));
    const a=choice.find(a=>a.type==='place'),b=r.actions.slice(m.firstStep,m.endStep).find(a=>a.type==='place');
    assert.equal(mode,same(a,b)?0:a.color===b.color&&a.side===b.side?1:2);
  }
  let alt=null;
  if(extra){
    const actions=[...r.actions.slice(0,m.firstStep),...best,...r.actions.slice(m.endStep)];
    let s=newGame(r.config);
    const trace=[];
    for(let j=0;j<actions.length;j++){
      if(j>=m.firstStep&&j<m.firstStep+best.length)trace.push(formatAction(s,actions[j]).label);
      s=check(s,actions[j]);
    }
    assert.equal(s.phase,'over');const scores=core.scores(s);
    assert.deepEqual(scores,other.scores(s));assert.deepEqual(scores[1-seat],game.scores[1-seat]);
    assert.equal(scores[seat].reduce((a,b)=>a+b)-game.totals[seat],extra);
    const file='alternate-'+id+'-'+seat+'-'+ply+'.json';
    alt={trace,scores,file,extra};save(file,JSON.stringify({...r,actions},null,2));
    console.log({id,ply,role,extra,trace,scores});
  }
  let dep=null,s=structuredClone(states[m.endStep]);
  resources.forEach((k,j)=>s.players[seat][k]-=Math.max(0,m.end.resources[j]-m.start.resources[j]));
  for(let j=m.endStep;j<r.actions.length;j++){
    const a=r.actions[j];
    if(!core.actions(s).some(x=>same(x,a))){
      dep={step:j,label:formatAction(states[j],a).label,delay:moves.filter(x=>x.firstStep<=j).length-ply};break;
    }
    s=core.advance(s,a);
    const t=structuredClone(states[j+1]);delete t.log;
    const z={...s};delete z.log;
    for(const k of resources)t.players[seat][k]=s.players[seat][k];
    assert.deepEqual(z,t);
  }
  if(!dep){assert.equal(s.phase,'over');assert(!same(core.scores(s),game.scores));}
  const by2=ply<9&&dep!==null&&dep.step<moves[Math.min(ply+1,8)].endStep;
  rows.push({id,seat,role,ply,mode,labels,alt,dep,by2});
 }
}
assert.equal(rows.length,237);save('verified.json',JSON.stringify(rows,null,2));
