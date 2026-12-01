import assert from 'node:assert/strict';
import {createWriteStream,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {createGzip,gunzipSync} from 'node:zlib';
import {once} from 'node:events';
import {pipeline} from 'node:stream/promises';
import {join,resolve} from 'node:path';
const out=resolve('outputs/mcts-reply-loss-review-v1/screen');
const read=f=>JSON.parse(readFileSync(f)),sum=a=>a.reduce((a,b)=>a+b,0);
const coverage=read(join(out,'coverage.json')),csv=v=>v.map(x=>'"'+String(x??'').replaceAll('"','""')+'"').join(',')+'\n';
const zip=createGzip(),write=pipeline(zip,createWriteStream(join(out,'all-screen-scores.csv.gz')));let rowCount=0;
async function row(x){if(!zip.write(csv(x)))await once(zip,'drain');rowCount++;}
const exact=[],summary=[];
const header=['局','根步(0起)','方法','候选编号','行动方首动作','计分方','家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','合计','行动方净分','重放索引文件'];
await row(header);
async function scores(id,step,method,index,first,seat,res,file){
 for(const [p,v] of res.scores.entries())await row([id,step,method,index,JSON.stringify(first),p===seat?'行动方':'对手',...v,sum(v),res.margin,file]);
}
for(const c of coverage){
 const tag='case-'+c.game+'-'+c.step,p=read(join(out,tag+'.json')),target=read(join(out,'targeted',tag+'.json')),census=read(join(out,'census',tag+'.json'));
 const scoredFast=p.fastCandidates,scoredWide=p.alternatives;
 for(const mode of ['fast','wide'])await scores(c.game,c.step,mode,'actual',p.actual.path[0],p.seat,p.actual[mode],p.replay);
 for(const v of scoredFast)await scores(c.game,c.step,'fast',v.index,v.first,p.seat,v.fast,p.replay);
 for(const v of scoredWide)await scores(c.game,c.step,'wide',v.index,v.first,p.seat,v.wide,p.replay);
 if(p.actual.index>=0)await scores(c.game,c.step,'wide',p.actual.index,p.fastCandidates.find(v=>v.index===p.actual.index).first,p.seat,p.actual.wide,p.replay);
 for(const t of target.alternatives)for(const mode of ['fast','wide'])await scores(c.game,c.step,'局部强制 '+mode,t.index,t.first,p.seat,t[mode],'targeted/'+tag+'-replays.ndjson.gz');
 summary.push({game:c.game,step:c.step,legalFirst:c.legalFirst,fast:c.exactEndpointsFast,wide:c.exactEndpointsWide,exactCensus:census.exhaustive,knownEndpoints:census.distinctEndpoints,localChecks:target.alternatives.length});
}
for(const name of readdirSync(join(out,'exact-final')).filter(s=>/^game-\d+-s\d+\.json$/.test(s))){
 const p=read(join(out,'exact-final',name)),file='exact-final/'+p.outcomes,nd=gunzipSync(readFileSync(join(out,file))).toString('utf8').trim().split('\n');
 assert.equal(p.exactEndStates,nd.length);
 for(const line of nd){const x=JSON.parse(line);await scores(p.game,p.step,'末动精确终分',x.id,x.path[0],p.seat,x,file);}
 exact.push({game:p.game,step:p.step,method:'末动全枚举',coverage:nd.length,historical:p.historical.margin,best:p.best.margin,bestWins:p.best.winner===p.seat});
}
for(const name of readdirSync(join(out,'two-die')).filter(s=>/^case-\d+-\d+\.json$/.test(s))){
 const p=read(join(out,'two-die',name)),file='two-die/'+p.otherBounds,nd=gunzipSync(readFileSync(join(out,file))).toString('utf8').trim().split('\n');
 assert.equal(p.summary.testedRootEndpoints,nd.length);
 for(const line of nd){const x=JSON.parse(line);await scores(p.game,p.step,x.status==='exact'?'两动/精确应手':'两动/合法应手上界',x.index,x.path[0],p.seat,x,file);}
 exact.push({game:p.game,step:p.step,method:'两动对抗极值',coverage:nd.length,historical:p.actual.margin,best:p.best.margin,bestWins:p.best.grade>0,
   solvedAll:p.summary.untested===0});
}
zip.end();await write;
exact.sort((a,b)=>a.game-b.game);
const info={cases:summary.length,legalFirst:sum(summary.map(r=>r.legalFirst)),fastEndpoints:sum(summary.map(r=>r.fast)),wideEndpoints:sum(summary.map(r=>r.wide)),
  exactCensusRoots:summary.filter(r=>r.exactCensus).length,knownEndpointsAtLeast:sum(summary.map(r=>r.knownEndpoints)),localCounterfactuals:sum(summary.map(r=>r.localChecks)),
  savedScoreRows:rowCount-1,scoreFile:'all-screen-scores.csv.gz',exactEndings:exact,positions:summary,
  replayNote:'All referenced NDJSON records include the legal action suffix or root+reply paths. Prefix from the original replay through step (exclusive). Losses 1,7,10 use point-margin-first best replies and the official initiative tiebreak at zero.'};
writeFileSync(join(out,'summary.json'),JSON.stringify(info,null,2)+'\n');
console.log(JSON.stringify({...info,positions:undefined}));
