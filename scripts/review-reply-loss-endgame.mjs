import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {Codec,Reader,encodeAction,decodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
const archive=resolve('outputs/mcts-reply-ab-v1'),dir=resolve('outputs/mcts-reply-loss-review-v1/screen'),out=join(dir,'two-die');
mkdirSync(out,{recursive:true});
const read=f=>JSON.parse(readFileSync(f));const ref=await instantiateCore(readFileSync(join(archive,'rules.wasm')));
const exe=join(mkdtempSync(join(tmpdir(),'wc-loss-replies-')),'solve');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/reply-loss-endgame.cpp','-o',exe]);
const serial=path=>[path.length,...path.flatMap(encodeAction)].join(' ');
for(const [id,step] of [[7,179],[1,157],[10,166]]){
  const tag='case-'+id+'-'+step,replay=read(join(archive,'replays','game-'+id+'.json')),g=read(join(archive,'games','game-'+id+'.json')),
    p=read(join(dir,tag+'.json')),m=g.moves.find(m=>m.firstStep===step);
  let root=newGame(replay.config);for(const a of replay.actions.slice(0,step))root=ref.advance(root,a);
  const first=new Codec(root).encode(),strongest=p.alternatives.slice(0,1);
  const secRoot=new Set(strongest.map(x=>JSON.stringify(x.first)));
  for(const a of p.alternatives){const key=JSON.stringify(a.first);if(secRoot.has(key))continue;strongest.push(a);secRoot.add(key);if(strongest.length>=4)break;}
  const forced=[p.actual.path,...strongest.map(a=>a.path)],opp=replay.actions.slice(m.endStep);
  const input=[first.length,first.join(' '),forced.length,...forced.map(serial),serial(opp)].join('\n')+'\n';
  const raw=execFileSync(exe,[],{input,encoding:'utf8',maxBuffer:512*1024*1024});const rows=[];let summary;
  for(const line of raw.trim().split('\n')){
    const r=new Reader(Float64Array.from(line.slice(2).split(' '),Number));
    if(line[0]==='R'){
      const index=r.n(),priority=!!r.n(),cut=r.n(),expanded=r.n(),distinctFinals=r.n(),grade=r.n(),scores=Array.from({length:2},()=>Array.from({length:7},()=>r.n()));
      const path=Array.from({length:r.n()},()=>decodeAction(r)),reply=Array.from({length:r.n()},()=>decodeAction(r));
      const totals=scores.map(row=>row.reduce((a,b)=>a+b,0));
      rows.push({index,priority,status:['exact','dominatedByKnownLegalReply','dominatedByNewLegalReply'][cut],expanded,distinctFinals,grade,scores,totals,margin:totals[p.seat]-totals[1-p.seat],path,reply});
    }else{
      assert.equal(line[0],'S');
      const keys=['rootEndpoints','rootIntermediates','legalFirst','testedRootEndpoints','existingWitnessCuts','newWitnessCuts','exactResponses','untested','bestGrade','bestIndex','actualIndex','opponentExpanded'];
      summary=Object.fromEntries(keys.map(k=>[k,r.n()]));
    }
    assert.equal(r.index,r.values.length);
  }
  assert.equal(summary.testedRootEndpoints,rows.length);assert.equal(summary.rootEndpoints,rows.length+summary.untested);
  const priorities=rows.filter(x=>x.priority),actual=rows.find(x=>x.index===summary.actualIndex),best=rows.find(x=>x.index===summary.bestIndex);
  assert.equal(actual.status,'exact');assert.equal(best.status,'exact');
  for(const r of new Set([...priorities,best])){
    let s=root;for(const a of [...r.path,...r.reply]){assert(ref.actions(s).some(x=>JSON.stringify(x)===JSON.stringify(a)));s=ref.advance(s,a);}
    assert.equal(s.phase,'over');assert.deepEqual(ref.scores(s),r.scores);
    assert.equal(r.grade,r.margin?4*r.margin:s.order[0]===p.seat?1:-1);
    writeFileSync(join(out,tag+'-endpoint-'+r.index+'.replay.json'),JSON.stringify({...replay,actions:[...replay.actions.slice(0,step),...r.path,...r.reply]})+'\n');
  }
  writeFileSync(join(out,tag+'-bounds.ndjson.gz'),gzipSync(rows.map(x=>JSON.stringify(x)).join('\n')+'\n'));
  writeFileSync(join(out,tag+'.json'),JSON.stringify({game:id,step,seat:p.seat,world:'Exact archived future cards, final dice fixed. Both players may optimize with hindsight on that physical world. Net margin optimized, turn order breaks score ties.',
    summary,actual,best,priorities,otherBounds:tag+'-bounds.ndjson.gz'})+'\n');
  console.log(tag,summary,'grades',actual.grade,best.grade);
}
