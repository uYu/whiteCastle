import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {Worker,workerData,isMainThread} from 'node:worker_threads';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';

const root=resolve(process.argv[2]),out=join(root,'validation');
const original=resolve('outputs/adaptive-chain-vs-5647a6f-5s-100-v1');
const read=(...p)=>JSON.parse(readFileSync(join(...p)));
if(isMainThread){
  mkdirSync(out,{recursive:true});
  await Promise.all(Array.from({length:10},(_,i)=>new Promise((ok,no)=>{
    const worker=new Worker(new URL(import.meta.url),{argv:[root],workerData:2*i+1});
    worker.on('error',no);
    worker.on('exit',code=>code===0?ok():no(Error('worker '+code)));
  })));
  const results=Array.from({length:10},(_,i)=>read(out,(2*i+1)+'.json')).flat();
  const header=['源局','种子','选牌次序','旧牌','新牌','起始方案','对手选项','初筛','探索','独立验证','毫秒','身份','家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','合计','行动','记录'];
  const rows=results.flatMap(r=>[r.actor,1-r.actor].map(i=>[r.id,r.config.seed,r.order,r.old,r.pick,...r.stats.slice(1,6),Math.round(r.time),i===r.actor?'己方':'对手',...r.scores[i],r.scores[i].reduce((a,b)=>a+b),r.labels.join(' → '),r.id+'.json']));
  writeFileSync(join(out,'draft.csv'),'\uFEFF'+[header,...rows].map(row=>row.map(x=>'"'+String(x).replaceAll('"','""')+'"').join(',')).join('\n'));
  console.log('compared',results.length,'changed cards',results.filter(x=>x.old!==x.pick).length);
}else{
  const id=workerData;
  const game=read(original,'games','game-'+id+'.json'),r=read(original,game.replayPath);
  const referee=await instantiateCore(readFileSync(join(root,'before.wasm')));
  const saved=[];
  for(const d of game.decisions.filter(x=>x.phase==='draft')){
    const ai=await instantiateCore(readFileSync(join(root,'after.wasm')));
    let s=newGame(r.config);
    const history=r.actions.slice(0,d.step);
    for(const a of history)s=referee.advance(s,a);
    assert(s.phase==='draft'&&s.actor===d.seat);
    const actor=s.actor,old=s.starts[d.action.index].name;
    const calls=[],labels=[];
    let time=0,stats,pick;
    do {
      const answer=ai.choose(s);
      const {action,diagnostics:q}=answer;
      if(!calls.length){
        stats=Array.from({length:10},(_,i)=>ai.exports.draft_stat(i));
        assert.equal(stats[0],s.starts.length);
        assert.equal(q.legalActions,q.comparedRoots);
        assert.equal(stats[2],s.draftOrder.length===2?2:1);
        assert(stats[3]>0 && stats[4]>0 && stats[5]>=3);
        assert.equal(stats[9],action.index);
        pick=s.starts[action.index].name;
      }else assert(q.cacheHit || q.legalActions===1);
      assert(q.allowanceMs<=q.remainingMs && q.remainingMs<=5000);
      calls.push(answer);time+=answer.elapsedMs;
      labels.push(formatAction(s,action).label);
      assert(referee.actions(s).some(a=>equal(a,action)));
      const next=referee.advance(s,action);
      assert.deepEqual(ai.advance(s,action),next);
      s=next;
    }while(s.phase==='resolve');
    assert(time<=5020);
    assert.deepEqual(ai.scores(s),referee.scores(s));
    saved.push({id,config:r.config,order:saved.length+1,history,actor,old,pick,calls,labels,stats,time,scores:referee.scores(s)});
    console.log(id,actor,old,pick,stats.join('/'),Math.round(time));
  }
  writeFileSync(join(out,id+'.json'),JSON.stringify(saved,null,2));
}
