import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const root=process.cwd(),local=rel=>pathToFileURL(resolve(root,rel)).href;
const {newGame}=await import(local('src/game/engine.ts'));
const {instantiateCore}=await import(local('src/game/wasm/bridge.ts'));
const [wasm,out]=process.argv.slice(2);
const bytes=readFileSync(wasm),hash=createHash('sha256').update(bytes).digest('hex');
const folder=join(root,'outputs/main-action-match-20261116');
const rules=await instantiateCore(readFileSync(join(folder,'after.wasm')));
const archive=JSON.parse(readFileSync(join(folder,'opening-analysis.json'))).games;
const stats=(s,seat)=>{const p=s.players[seat];return {food:p.food,iron:p.iron,pearl:p.pearl,coin:p.coin,seal:p.seal,point:p.point,influence:p.influence,court:p.courtiers.map(c=>c.floor),warriors:p.warriors.length,gardeners:p.gardeners.length,scores:rules.scores(s)[seat]};};
const matches= (a,b)=>JSON.stringify(a)===JSON.stringify(b);
const isLegal=(s,a)=>rules.actions(s).some(x=>matches(x,a));
const data=[];
for(const g of archive){
  for(const [idx,m] of g.macros.entries()){
    if(!(m.version==='after'&&m.round===1&&m.category==='只拿资源'))continue;
    const replay=JSON.parse(readFileSync(join(folder,g.replay)));
    const core=await instantiateCore(bytes);
    let s=newGame(replay.config);
    for(const a of replay.actions.slice(0,m.startStep))s=rules.advance(s,a);
    const origin=stats(s,m.actor),actions=[],calls=[];
    while(s.actor===m.actor&&s.round===m.round&&s.turn===m.turn&&s.phase!=='round'&&s.phase!=='over'){
      const d=core.choose(s);assert(isLegal(s,d.action));calls.push({spentMs:d.elapsedMs,diagnostics:d.diagnostics});
      actions.push(d.action);s=rules.advance(s,d.action);assert(actions.length<100);
    }
    const end=stats(s,m.actor),next=g.macros.slice(idx+1).find(x=>x.actor===m.actor);let blockedStep;
    for(let i=m.endStep;i<next.endStep;i++){if(!isLegal(s,replay.actions[i])){blockedStep=i;break;}s=rules.advance(s,replay.actions[i]);}
    const result={game:g.number,seed:g.seed,actor:m.actor,step:m.startStep,recordedRoot:m.actions[0],recordedEnd:m.end,nextRecordedActions:next.actions,origin,actions,calls,end,recordedSuffixLegal:blockedStep===undefined,firstBlockedStep:blockedStep,afterSuffix:stats(s,m.actor)};
    data.push(result);writeFileSync(out,JSON.stringify({wasm,hash,data},null,2)+'\n');console.log(g.number,m.startStep,JSON.stringify(actions[0]),JSON.stringify({end,cost:calls.reduce((t,c)=>t+c.spentMs,0),blockedStep}));
  }
}
assert.equal(data.length,4);
