import assert from 'node:assert/strict';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { reviewDir,matchDir,read } from './mcts-resource-positions.mjs';

const firstOnly=process.argv.includes('--first-only');
const overwrite=process.argv.includes('--overwrite');
const directory=join(reviewDir,'shortlist');
mkdirSync(directory,{recursive:true});
const people=new Set(['garden','gate','climb','warrior']);
for(const m of read(join(matchDir,'resource-audit.json')).filter(x=>x.role===1)) {
  const id='case-'+m.game+'-'+m.firstStep;
  const output=join(directory,id+'.json');
  const existing=existsSync(output)?read(output):[];
  const screenPath=join(reviewDir,'screen',id+'.json');
  if(!existsSync(screenPath))continue;
  const screen=read(screenPath);
  if(!screen.robust?.length)continue;
  const alternatives=read(join(reviewDir,'alternatives',id+'.json'));
  const game=read(join(matchDir,'games','game-'+m.game+'.json'));
  const search=game.decisions.find(x=>x.step===m.firstStep);
  const provenPath=join(reviewDir,'root-coverage',id+'.json');
  const proven=existsSync(provenPath)?read(provenPath).filter(b=>b.boundary===1):[];
  const summaries=screen.robust.filter(row=>row.index!==alternatives.actualEndpoint).map(row=>{
    const c=alternatives.candidates[row.index],group=alternatives.groups[c.firstIndex];
    const observed=search.roots.find(r=>isDeepStrictEqual(r.action,c.path[0]));
    assert(observed && observed.visits>0);
    return {index:row.index,path:c.path,placement:c.path.find(a=>a.type==='place'),
      people:c.path.filter(a=>people.has(a.type)),publicPrefixLength:c.publicPrefixLength,
      margin:row.margin,quickMargin:screen.rows[row.index].margin,actualWideMargin:screen.robustActual.margin,
      own:row.totals[m.seat],rootVisits:observed.visits,rootMean:observed.sum/observed.visits,
      soleEndpoint:group.endpointIds.length===1 && c.publicPrefixLength===c.path.length};
  });
  const sort=(a,b)=>b.margin-a.margin || Number(Boolean(b.people.length))-Number(Boolean(a.people.length)) ||
    b.own-a.own || b.quickMargin-a.quickMargin || a.index-b.index;
  summaries.sort(sort);
  const rankedLow=[...screen.rows].sort((a,b)=>b.margin-a.margin||a.index-b.index);
  const initial=new Set(rankedLow.slice(0,16).map(r=>r.index)),heads=new Set();
  for(const r of rankedLow){
    const head=alternatives.candidates[r.index].firstIndex;
    if(!heads.has(head)){heads.add(head);initial.add(r.index);}
  }
  for(const g of alternatives.groups)if(g.endpointIds.length===1)initial.add(g.endpointIds[0]);
  const first=existing.length&&!overwrite?existing[0]:{...summaries.find(x=>initial.has(x.index)),
    arm:'alternative-1',reason:'初次宽48复评中本方终局净分最高的替代；并列优先人物推进，再比本方总分及宽16净分。'};
  const selected=[first];
  if(!firstOnly) {
    const distinct=x=>x.index!==first.index&&!isDeepStrictEqual(x.placement,first.placement);
    const different=summaries.filter(distinct);
    assert(proven.length,'Missing matched original-work complete branches for '+id);
    const complete=[];
    for(const e of proven){
      const row=summaries.find(x=>x.index===e.index);
      if(!row)continue;
      const placement=e.path.find(a=>a.type==='place');
      if(e.index===first.index||isDeepStrictEqual(placement,first.placement))continue;
      const observed=search.roots[e.group];
      assert(isDeepStrictEqual(observed.action,e.path[0]));
      complete.push({...row,path:e.path,placement,people:e.path.filter(a=>people.has(a.type)),
        publicPrefixLength:e.path.length,rootVisits:observed.visits,rootMean:observed.sum/observed.visits,
        matchedCompleteEdge:{visits:e.visits,sum:e.sum,group:e.group,boundary:e.boundary}});
    }
    complete.sort(sort);
    assert(complete.length && different.length);
    const changedRoute=complete.filter(x=>!isDeepStrictEqual(x.people,first.people));
    const pool=changedRoute.length?changedRoute:complete;
    const withMain=pool.filter(x=>x.people.length);
    const second=(!first.people.length&&withMain.length?withMain:pool)[0];
    const previous=existing.find(x=>x.arm==='alternative-2');
    selected.push(previous&&!overwrite?previous:{...second,arm:'alternative-2',
      reason:'从可复现原搜索工作量且得到历史首动作全部统计的树中，选择访问过的无揭牌完整路径；比较不同落骰，优先与第一条配成不同人物路线，再取宽48终局净分较高者。'});
  }
  const expandedPath=join(reviewDir,'screen','expanded',id+'.json');
  if(!firstOnly && ['case-7-39','case-7-45','case-10-204'].includes(id) && existsSync(expandedPath)) {
    const expanded=read(expandedPath);
    const best=[...expanded.rows].filter(r=>r.index!==alternatives.actualEndpoint).sort((a,b)=>b.margin-a.margin||a.index-b.index)[0];
    if(!selected.some(x=>x.index===best.index)) {
      const c=alternatives.candidates[best.index],g=search.roots[c.firstIndex];
      selected.push({arm:'alternative-3',index:c.id,path:c.path,placement:c.path.find(a=>a.type==='place'),
        people:c.path.filter(a=>people.has(a.type)),publicPrefixLength:c.publicPrefixLength,
        margin:best.margin,quickMargin:screen.rows[c.id].margin,actualWideMargin:screen.robustActual.margin,
        own:best.scores[m.seat].reduce((a,b)=>a+b,0),rootVisits:g.visits,rootMean:g.sum/g.visits,
        reason:'全部'+expanded.rows.length+'个可达整动末状态再用宽48续弈后获得的最高净分路线。'});
    }
  }
  const visitedPath=join(reviewDir,'visited',id+'.json');
  if(!firstOnly&&existsSync(visitedPath)) {
    const visited=read(visitedPath),best=visited.wideVisitedBest;
    if(!selected.some(x=>x.index===best.index) && best.index!==alternatives.actualEndpoint){
      const r=search.roots.find(e=>isDeepStrictEqual(e.action,best.path[0]));
      assert(r && best.afterVisits>0);
      selected.push({arm:'alternative-5',index:best.index,path:best.path,placement:best.path.find(a=>a.type==='place'),
        people:best.path.filter(a=>people.has(a.type)),margin:best.wideMargin,quickMargin:best.margin,actualWideMargin:visited.actualWide,
        own:best.wideScores[m.seat].reduce((a,b)=>a+b,0),rootVisits:r.visits,rootMean:r.sum/r.visits,
        matchedTreeEdge:{visits:best.visits,afterVisits:best.afterVisits,sum:best.sum,rootEdge:best.rootEdge},
        reason:'在固定工作量重建树中已抵达原牌序观察子节点的全部整动末状态，经宽48复算后净分最高；使用树中实访完整动作。'});
    }
  }
  // One final cross-policy benchmark in the two cases where the earlier
  // confirmations did not consistently improve the archived root choice.
  const controls={'case-7-45':8939,'case-10-204':862};
  if(!firstOnly && id in controls){
    const index=controls[id],c=alternatives.candidates[index];
    const expanded=read(expandedPath);
    const wide=expanded.rows.find(r=>r.index===index),low=screen.rows[index];
    assert(wide.margin>expanded.actual.margin && low.margin>screen.actual.margin);
    const g=search.roots[c.firstIndex];
    selected.push({arm:'alternative-6',index,path:c.path,placement:c.path.find(a=>a.type==='place'),
      people:c.path.filter(a=>people.has(a.type)),publicPrefixLength:c.publicPrefixLength,
      margin:wide.margin,quickMargin:low.margin,actualWideMargin:expanded.actual.margin,
      own:wide.scores[m.seat].reduce((a,b)=>a+b,0),rootVisits:g.visits,rootMean:g.sum/g.visits,
      reason:id==='case-7-45'?'两种固定续弈策略均给出高净分，合计居首。':'宽16续弈净分最高，宽48续弈净分也优于实走。'});
  }
  for(const entry of existing)if(!selected.some(x=>x.arm===entry.arm))selected.push(entry);
  if(existing.length>=selected.length&&!overwrite)continue;
  writeFileSync(output+'.tmp',JSON.stringify(selected,null,2)+'\n');
  renameSync(output+'.tmp',output);
  console.log(id,selected.map(x=>[x.index,x.margin,x.rootVisits]));
}
