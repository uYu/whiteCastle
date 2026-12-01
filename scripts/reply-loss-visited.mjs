import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadReviewContinuation } from './mcts-resource-future.mjs';
import { history, losses, out, read, referee, save, walk, exact } from './reply-loss-confirm.mjs';

const dir=join(out,'visited');mkdirSync(dir,{recursive:true});
const rules=await referee(),evaluate=await loadReviewContinuation('outputs/mcts-resource-review-20261121');
const narrow={width:16,work:2200,detailed:false},wide={width:48,work:12000,detailed:false};
function result(r){return {margin:r.margin,scores:r.scores,totals:r.totals,winner:r.winner};}
for(const id of losses) {
  const h=await history(id,rules);
  for(const m of h.game.moves.filter(m=>m.round>=2&&m.version==='after').reverse()) {
    const step=m.firstStep,file=join(dir,'case-'+id+'-'+step+'.json');
    if(existsSync(file))continue;
    const treeFile=join(out,'tree','g'+id+'-s'+step+'.json');
    if(!existsSync(treeFile))continue;
    const t=read(treeFile);if(!t.verified)continue;
    const actual=h.replay.actions.slice(step,m.endStep),root=h.states[step],seat=m.seat;
    const actualKey=exact(h.states[m.endStep]);
    const unique=new Map();
    for(const b of t.rows){
      if(!b.complete || !b.trajectoryVisits || unique.has(b.exactEndpoint))continue;
      unique.set(b.exactEndpoint,b);
    }
    const baseFast=result(evaluate(root,actual,narrow)),baseWide=result(evaluate(root,actual,wide));
    const all=[];
    for(const [key,b] of unique){
      if(key===actualKey)continue;
      const f=result(evaluate(root,b.path,narrow));
      all.push({id:all.length,path:b.path,endpoint:key,fast:f,trajectoryVisits:b.trajectoryVisits,rootEstimate:b.rootEstimate});
    }
    const keep=new Map();
    const score=(r,comp)=>comp===-1?r.margin:r.scores[seat][comp]-r.scores[1-seat][comp];
    for(const comp of [-1,5,6]){
      const sorted=all.slice().sort((a,b)=>score(b.fast,comp)-score(a.fast,comp)||b.fast.margin-a.fast.margin);
      for(const entry of sorted.slice(0,7))keep.set(entry.id,entry);
    }
    const alternatives=[];
    for(const row of keep.values()){
      const v=walk(h,rules,step,row.path);
      assert.equal(row.endpoint,v.endpoint);
      alternatives.push({...row,labels:v.labels,wide:result(evaluate(root,row.path,wide))});
    }
    alternatives.sort((a,b)=>b.wide.margin-a.wide.margin || b.fast.margin-a.fast.margin);
    save(file,{game:id,step,seat,round:m.round,turn:m.turn,actual:{path:actual,fast:baseFast,wide:baseWide},alternatives,
      coverage:{completeVisitedEndpoints:unique.size,reranked:alternatives.length},scores:all.map(({path,...r})=>r)});
  }
}
