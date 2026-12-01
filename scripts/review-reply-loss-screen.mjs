import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {newGame} from '../src/game/engine.ts';
import {Codec,Reader,encodeAction,decodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {loadReviewContinuation} from './mcts-resource-future.mjs';

const archive=resolve('outputs/mcts-reply-ab-v1'),out=resolve('outputs/mcts-reply-loss-review-v1/screen');
const frozen=resolve('outputs/mcts-resource-review-20261121');
const read=p=>JSON.parse(readFileSync(p)),write=(p,obj)=>{writeFileSync(p+'.tmp',JSON.stringify(obj)+'\n');renameSync(p+'.tmp',p);};
const sha=data=>createHash('sha256').update(data).digest('hex');
const s=read(join(archive,'summary.json')),ids=s.games.filter(g=>!g.after.win).map(g=>g.id);
assert.deepEqual(ids,[1,5,6,7,8,9,10]);
mkdirSync(join(out,'replays'),{recursive:true});
const stem=(id,step)=>'case-'+id+'-'+step;
const fast={width:16,work:2200},wide={width:48,work:12000};
async function screen(id,step) {
  const bytes=readFileSync(join(archive,'rules.wasm')),manifest=read(join(archive,'mcts-build.json'));
  assert.equal(sha(bytes),manifest.rulesHash);
  assert.equal(sha(readFileSync('native/white_castle.cpp')),manifest.rulesSourceSha256);
  assert.equal(read(join(frozen,'continuation-build.json')).ruleSourceSha256,manifest.rulesSourceSha256);
  const ref=await instantiateCore(bytes), evaluator=await loadReviewContinuation(frozen);
  const replay=read(join(archive,'replays','game-'+id+'.json')),game=read(join(archive,'games','game-'+id+'.json'));
  const m=game.moves.find(m=>m.firstStep===step),seat=m.seat;assert.equal(seat,game.candidateSeat);assert(m.round>1);
  let root=newGame(replay.config);for(const a of replay.actions.slice(0,step))root=ref.advance(root,a);
  const actualPath=replay.actions.slice(step,m.endStep),cc=new Codec(root),input=cc.encode();
  const original=evaluator(root,replay.actions.slice(step));assert.deepEqual(original.scores,game.scores);
  const dice=r=>r.rolls.map(d=>[d.round,d.rng,d.faces]);
  const check=r=>{
    assert.deepEqual(dice(r),dice(original));assert.equal(r.endRng,original.endRng);
    for(let t=0;t<2;t++){
      const drawn=r.draws.filter(d=>d.tier===t).map(d=>d.card);
      assert.equal(drawn.length,root.decks[t].length-r.remainingDecks[t]);
      assert.deepEqual(drawn,root.decks[t].slice(0,drawn.length).map(c=>c.id));
    }
  };
  const groupInput=[input.length,input.join(' '),actualPath.length,actualPath.flatMap(encodeAction).join(' ')].join('\n')+'\n';
  const raw=execFileSync(join(out,'propose'),[],{input:groupInput,encoding:'utf8',maxBuffer:256*1024*1024});
  const groups=[],all=new Map();let historicalId;
  for(const line of raw.trim().split('\n')){
    const r=new Reader(Float64Array.from(line.slice(2).split(' '),Number));
    if(line[0]==='G') {
      const group=r.n();assert.equal(group,groups.length);
      groups.push({generated:r.n(),selected:r.n(),first:decodeAction(r),endpoints:[]});
    }else if(line[0]==='E'){
      const group=r.n(),index=r.n(),path=Array.from({length:r.n()},()=>decodeAction(r));
      assert.deepEqual(path[0],groups[group].first);
      if(!all.has(index))all.set(index,{index,path,first:path[0],group});
      groups[group].endpoints.push(index);
    }else{assert.equal(line[0],'A');historicalId=r.n();}
    assert.equal(r.index,r.values.length);
  }
  const legal=ref.actions(root);assert.deepEqual(groups.map(g=>g.first),legal);assert(groups.every(g=>g.endpoints.length>0));
  const lines=[];const summarize=(r,method,index,path)=>{
    check(r);
    assert.deepEqual(r.actions.slice(0,path.length),path);
    lines.push(JSON.stringify({method,index,actions:r.actions}));
    return {scores:r.scores,totals:r.totals,margin:r.margin,winner:r.winner};
  };
  const actual={path:actualPath,index:historicalId};
  for(const [k,policy] of Object.entries({fast,wide}))actual[k]=summarize(evaluator(root,actualPath,policy),k,'actual',actualPath);
  for(const r of all.values())r.fast=summarize(evaluator(root,r.path,fast),'fast',r.index,r.path);
  if(historicalId>=0)assert.deepEqual(actual.fast.scores,all.get(historicalId).fast.scores);
  const base=[...all.values()],picked=new Set(),ranked=(rows,key)=>[...rows].sort((a,b)=>key(b)-key(a)||b.fast.margin-a.fast.margin||a.index-b.index);
  const picks=(rows,key,n)=>ranked(rows,key).slice(0,n).forEach(r=>picked.add(r.index));
  const margin=r=>r.fast.margin;
  const col=(r,i)=>r.fast.scores[seat][i]-r.fast.scores[1-seat][i];
  picks(base,margin,24);picks(base,r=>r.fast.totals[seat],6);
  for(let i=0;i<7;i++)picks(base,r=>col(r,i),3);
  for(const group of groups)picks(group.endpoints.map(i=>all.get(i)),margin,1);
  if(historicalId>=0)picked.add(historicalId);
  for(const i of picked){
    const r=all.get(i);r.wide=summarize(evaluator(root,r.path,wide),'wide',i,r.path);
  }
  if(historicalId>=0)assert.deepEqual(actual.wide.scores,all.get(historicalId).wide.scores);
  const tag=stem(id,step), candidates=base.filter(x=>x.wide).sort((a,b)=>b.wide.margin-a.wide.margin||b.fast.margin-a.fast.margin||a.index-b.index);
  writeFileSync(join(out,'replays',tag+'.ndjson.gz'),gzipSync(lines.join('\n')+'\n'));
  const coverage={legalFirst:legal.length,coveredFirst:groups.length,perGroupGenerated:groups.reduce((sum,g)=>sum+g.generated,0),
    exactEndpointsFast:base.length,exactEndpointsWide:candidates.length,
    exhaustive:false,equality:'Exact complete serialized C++ state, including steps, RNG and both ordered decks. Per-first-group unique sampled endpoints; shared equivalent endpoints are evaluated once. Every legal first is represented.',
    policy:{fast,wide},futureRolls:dice(original)};
  write(join(out,tag+'.json'),{game:id,step,seat,round:m.round,turn:m.turn,seed:replay.config.seed,actual,groups,coverage,
    alternatives:candidates.filter(r=>r.index!==historicalId),fastCandidates:base.map(({wide,...a})=>a),
    replay:'replays/'+tag+'.ndjson.gz',replayFormat:'Append an indexed actions suffix to the original archive prefix ending at step (exclusive).'});
  const best=candidates.find(r=>r.index!==historicalId);
  console.log(tag,coverage.legalFirst,base.length,candidates.length,'actual',actual.wide.margin,'best',best?.wide.margin);
}
const mode=process.argv[2]??'all';
if(mode==='worker')await screen(+process.argv[3],+process.argv[4]);
else {
  execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/reply-loss-candidates.cpp','-o',join(out,'propose')],{stdio:'inherit'});
  const order={1:[157,133,77],5:[181,167,88],6:[152,95,61],7:[141,120,71],8:[182,158,83],9:[155,92,41],10:[166,141,61]};
  const byGame=ids.map(id=>{
    const game=read(join(archive,'games','game-'+id+'.json'));
    return [...new Set([...order[id],...game.moves.filter(m=>m.round>1&&m.seat===game.candidateSeat).map(m=>m.firstStep)])].map(step=>[id,step]);
  });
  const queue=Array.from({length:6},(_,k)=>byGame.map(g=>g[k])).flat().filter(([id,step])=>!existsSync(join(out,stem(id,step)+'.json')));
  const run=async()=>{while(queue.length){const [id,step]=queue.shift();await new Promise((res,rej)=>{
    const proc=spawn(process.execPath,[fileURLToPath(import.meta.url),'worker',String(id),String(step)],{stdio:'inherit'});
    proc.on('error',rej);proc.on('exit',c=>c===0?res():rej(Error('Case '+id+'/'+step+' failed '+c)));
  });}};
  await Promise.all(Array.from({length:3},run));
  const coverage=byGame.flat().map(([id,step])=>{const p=read(join(out,stem(id,step)+'.json'));return {game:id,step,...p.coverage,actual:p.actual.wide.margin,best:p.alternatives[0]?.wide.margin};});
  write(join(out,'coverage.json'),coverage);
}
