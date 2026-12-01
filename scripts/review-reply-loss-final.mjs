import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {Codec,Reader,encodeAction,decodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';

const archive=resolve('outputs/mcts-reply-ab-v1'),out=resolve('outputs/mcts-reply-loss-review-v1/screen/exact-final');
mkdirSync(out,{recursive:true});
const read=f=>JSON.parse(readFileSync(f)),sum=a=>a.reduce((a,b)=>a+b,0);
const core=await instantiateCore(readFileSync(join(archive,'rules.wasm')));
const binary=join(mkdtempSync(join(tmpdir(),'wc-final-enum-')),'enum');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/mcts-resource-alternatives.cpp','-o',binary],{stdio:'inherit'});
const games=read(join(archive,'summary.json')).games.filter(x=>!x.after.win);
for(const g of games){
  const record=read(join(archive,'games','game-'+g.id+'.json')),replay=read(join(archive,'replays','game-'+g.id+'.json')),
    m=record.moves.find(m=>m.round===3&&m.turn===5);
  if(m.seat!==record.candidateSeat)continue;
  let s=newGame(replay.config);
  for(const a of replay.actions.slice(0,m.firstStep))s=core.advance(s,a);
  const encoded=new Codec(s).encode(),actual=replay.actions.slice(m.firstStep,m.endStep);
  const data=[encoded.length,encoded.join(' '),actual.length,actual.flatMap(encodeAction).join(' ')].join('\n')+'\n';
  const rows=execFileSync(binary,['--all-scores'],{input:data,encoding:'utf8',maxBuffer:1024*1024*512}).trimEnd().split('\n');
  const groups=[],entries=[];let actualId;
  for(const line of rows){const r=new Reader(Float64Array.from(line.slice(2).split(' '),Number));
    if(line[0]==='G'){
      const id=r.n(),first=decodeAction(r),expanded=r.n(),revisits=r.n(),leaves=r.n(),
        endpoints=Array.from({length:r.n()},()=>r.n());groups.push({id,first,expanded,revisits,leaves,endpoints});
    }else if(line[0]==='E'){
      const id=r.n(),group=r.n(),staticValue=r.n(),margin=r.n(),prefixLength=r.n(),path=Array.from({length:r.n()},()=>decodeAction(r));
      const scores=Array.from({length:2},()=>Array.from({length:7},()=>r.n())),initiative=r.n(),totals=scores.map(sum);
      assert.equal(margin,totals[m.seat]-totals[1-m.seat]);
      entries.push({id,group,margin,prefixLength,path,scores,totals,winner:totals[0]===totals[1]?initiative:Number(totals[1]>totals[0])});assert.equal(entries.length-1,id);assert.equal(r.index,r.values.length);
    }else {assert.equal(r.n(),entries.length);actualId=r.n();}
  }
  assert(groups.length===core.actions(s).length);
  const representative=(row)=>{
    let t=s;for(const a of row.path){assert(core.actions(t).some(b=>JSON.stringify(a)===JSON.stringify(b)));t=core.advance(t,a);}
    assert.equal(t.phase,'over');const scores=core.scores(t),totals=scores.map(sum),margin=totals[m.seat]-totals[1-m.seat];
    assert.equal(margin,row.margin);return {...row,scores,totals,winner:totals[0]===totals[1]?t.order[0]:Number(totals[1]>totals[0])};
  };
  const hist=representative({...entries[actualId],path:actual});
  assert.deepEqual(hist.scores,record.scores);
  const best=entries.reduce((a,b)=>Math.max(a,b.margin),-Infinity),bestRows=entries.filter(r=>r.margin===best);
  bestRows.sort((a,b)=>Number(b.winner===m.seat)-Number(a.winner===m.seat));
  const pick=representative(bestRows[0]);
  const name='game-'+g.id+'-s'+m.firstStep;
  writeFileSync(join(out,name+'-endpoints.ndjson.gz'),gzipSync(entries.map(r=>JSON.stringify(r)).join('\n')+'\n'));
  writeFileSync(join(out,name+'-best-replay.json'),JSON.stringify({...replay,actions:[...replay.actions.slice(0,m.firstStep),...pick.path]})+'\n');
  const payload={game:g.id,seat:m.seat,step:m.firstStep,legalFirst:groups.length,groups:groups.map(({endpoints,...r})=>({...r,endpoints:endpoints.length})),
    exactEndStates:entries.length,bestCount:bestRows.length,historical:hist,best:pick,outcomes:name+'-endpoints.ndjson.gz',replay:name+'-best-replay.json'};
  writeFileSync(join(out,name+'.json'),JSON.stringify(payload)+'\n');
  console.log(name,entries.length,hist.margin,best);
}
