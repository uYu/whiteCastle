import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {gzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {Codec,decodeAction,instantiateCore,Reader} from '../src/game/wasm/bridge.ts';
import {loadReviewContinuation} from './mcts-resource-future.mjs';
import {exactPositionKey} from './audit-mcts-resource-traces.mjs';

const out=resolve('outputs/mcts-reply-loss-review-v1/screen/settlement'),src=resolve('outputs/mcts-reply-ab-v1');
const read=f=>JSON.parse(readFileSync(f,'utf8'));
const evaluator=await loadReviewContinuation(),rules=await instantiateCore(readFileSync(join(src,'rules.wasm')));
mkdirSync(join(out,'replays'),{recursive:true});
const bin=join(out,'enumerate');execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/reply-loss-settlement.cpp','-o',bin]);
for(const [game,step] of [[8,145],[9,108],[1,97],[5,117]]){
  const g=read(join(src,'games','game-'+game+'.json')),replay=read(join(src,g.replayPath)),root=replay.actions.slice(0,step).reduce((s,a)=>rules.advance(s,a),newGame(replay.config));
  assert.equal(root.actor,g.candidateSeat);
  const seat=root.actor,encoded=new Codec(root).encode(),tag='case-'+game+'-'+step;
  const input=encoded.length+'\n'+encoded.join(' ')+'\n';
  const lines=execFileSync(bin,[],{input,encoding:'utf8',maxBuffer:64*1024*1024}).trim().split('\n');
  const paths=lines.map(line=>{const r=new Reader(Float64Array.from(line.split(' '),Number));const index=r.n(),path=Array.from({length:r.n()},()=>decodeAction(r));assert.equal(r.index,r.values.length);return {index,path};});
  const actualPath=[];let actualEnd=root;
  do{const a=replay.actions[step+actualPath.length];actualPath.push(a);actualEnd=rules.advance(actualEnd,a);}
  while(root.round===actualEnd.round&&root.turn===actualEnd.turn&&root.actor===actualEnd.actor&&actualEnd.phase!=='round'&&actualEnd.phase!=='over');
  const original=evaluator(root,replay.actions.slice(step));assert.deepEqual(original.scores,g.scores);
  const log=[],result=(p,method)=>{
    const r=evaluator(root,p.path,method==='fast'?{width:16,work:2200}:{width:48,work:12000});
    assert.deepEqual(r.actions.slice(0,p.path.length),p.path);assert.equal(r.endRng,original.endRng);
    assert.deepEqual(r.rolls.map(v=>[v.round,v.rng,v.faces]),original.rolls.map(v=>[v.round,v.rng,v.faces]));
    for(let t=0;t<2;t++){const cards=r.draws.filter(x=>x.tier===t).map(x=>x.card);assert.deepEqual(cards,root.decks[t].slice(0,cards.length).map(x=>x.id));}
    log.push(JSON.stringify({method,index:p.index,actions:r.actions}));
    return {scores:r.scores,totals:r.totals,margin:r.margin,winner:r.winner};
  };
  const actual={index:'actual',path:actualPath};actual.fast=result(actual,'fast');actual.wide=result(actual,'wide');
  const actualKey=exactPositionKey(actualEnd);
  const summarize=p=>{const end=p.path.reduce((s,a)=>rules.advance(s,a),root);return {end:exactPositionKey(end),first:p.path[0],route:p.path.some(a=>a.type==='warrior')?'warrior':p.path.some(a=>a.type==='garden')?'gardener':p.path.some(a=>['gate','climb'].includes(a.type))?'courtier':'other'}};
  const all=paths.map(p=>({...p,...summarize(p)}));const groups=new Map();
  for(const p of all){const k=JSON.stringify(p.first)+'/'+p.route;(groups.get(k)??groups.set(k,[]).get(k)).push(p);}
  let shortlist=all;
  if(all.length>500){shortlist=[];const perGroup=Math.ceil(500/groups.size);
    for(const pool of groups.values())for(let i=0;i<Math.min(perGroup,pool.length);i++)shortlist.push(pool[Math.floor(i*pool.length/Math.min(perGroup,pool.length))]);}
  for(const p of shortlist)p.fast=result(p,'fast');
  const sort=(a,b)=>b.fast.margin-a.fast.margin||a.index-b.index;const wide=new Set(shortlist.slice().sort(sort).slice(0,24));
  for(const key of new Set(shortlist.map(p=>p.route))){
    const pool=shortlist.filter(p=>p.route===key).sort(sort);
    for(const p of pool.slice(0,10))wide.add(p);
    const pts=key==='warrior'?5:6;
    for(const p of pool.slice().sort((a,b)=>b.fast.scores[seat][pts]-a.fast.scores[seat][pts]||sort(a,b)).slice(0,2))wide.add(p);
  }
  for(const p of wide)p.wide=result(p,'wide');
  const alternatives=[...wide].filter(p=>p.end!==actualKey).sort((a,b)=>b.wide.margin-a.wide.margin||sort(a,b));
  const coverage={exactEndpoints:all.length,exactEndpointsFast:shortlist.length,exactEndpointsWide:wide.size,exhaustiveEnumeration:true,screenedAll:all.length===shortlist.length};
  const pack={game,step,seat,round:root.round,turn:root.turn,seed:g.seed,actual,coverage,alternatives,fastCandidates:shortlist.map(({wide,...p})=>p),
    replay:'replays/'+tag+'.ndjson.gz',replayFormat:'Prepend original game actions before step to the indexed continuation.'};
  writeFileSync(join(out,'replays',tag+'.ndjson.gz'),gzipSync(log.join('\n')+'\n'));
  writeFileSync(join(out,tag+'.json'),JSON.stringify(pack)+'\n');
  console.log(tag,coverage,'actual',actual.fast.margin,actual.wide.margin,'routes',Object.fromEntries([...new Set(alternatives.map(p=>p.route))].map(k=>{const p=alternatives.find(p=>p.route===k);return[k,[p.index,p.fast.margin,p.wide.margin]];})));
}
