import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {chooseOpeningLink} from './opening-link.ts';
const out='outputs/first-die-match-20261119', base='outputs/opening-select-value-20261118';
const read=p=>JSON.parse(readFileSync(p)), hash=x=>createHash('sha256').update(x).digest('hex');
const seeds=[54101,54102,54103,54104,54105], seatFor=i=>i%2;
const candidate=readFileSync(base+'/cores/new.wasm'), frozen=readFileSync('outputs/opening-link-match-20261117-10s/cores/old.wasm');
const probe=await instantiateCore(readFileSync('outputs/opening-prefix-paired-20261118/probe.wasm'));
const ref=await instantiateCore(readFileSync(base+'/cores/audit.wasm'));
for(const dir of ['pairs','games','live'])mkdirSync(out+'/'+dir,{recursive:true});
function save(path,data){const file=out+'/'+path+'.json';writeFileSync(file+'.tmp',JSON.stringify(data));renameSync(file+'.tmp',file);}
const sum=v=>v.reduce((a,b)=>a+b,0);
const signature=p=>p.courtiers.length+p.warriors.length+p.gardeners.length+sum(p.courtiers.map(c=>c.floor));
const resources=p=>[p.food,p.iron,p.pearl,p.coin,p.seal];
const other=(s,i)=>{const p=s.players[i];return [p.point,p.influence,p.card.id,p.lanterns.length,s.daimyo.taken.filter(x=>x===i).length]};
const [arm, laneStr, strideStr]=process.argv.slice(2);
const stride=Number(strideStr??1),lane=Number(laneStr??0);
if(arm==='protocol'){
 save('match-protocol',{seeds,actors:seeds.map((_,i)=>seatFor(i)),budgetMs:10000,primary:'paired change in terminal own minus opponent total',advance:'at least 3/5 wins in paired margin and positive mean change',candidate:hash(candidate),opponent:hash(frozen),scoreLabels:['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']});process.exit(0);
}
for(let i=lane;i<seeds.length;i+=stride){
 const seed=seeds[i],self=seatFor(i),id=seed+'-'+arm,rootFile=out+'/pairs/'+seed+'.json';
 if(existsSync(out+'/games/'+id+'.json'))continue;
 let agent=await instantiateCore(candidate),opp=await instantiateCore(frozen);
 const config={seed,difficulty:'normal',humanFirst:true,yardSetup:'random'};
 let s=newGame(config),actions=[];
 if(!existsSync(rootFile)){
  assert.equal(arm,'A');
  while(!(s.phase==='turn'&&s.actor===self)){
   const a=s.actor===self?chooseOpeningLink(agent,s).action:opp.choose(s).action;
   s=ref.advance(s,a);actions.push(a);
  }
  save('pairs/'+seed,{config,self,s,actions,hash:hash(JSON.stringify(s))});
 }
 const snap=read(rootFile);s=snap.s;actions=[...snap.actions];
 agent=await instantiateCore(arm==='B'?readFileSync(out+'/match-b.wasm'):candidate);opp=await instantiateCore(frozen);
 let treated=false,macro=null,opening=null,rootInfo=null;const moves=[],scoreCurve=[],diceByRound={1:s.bridges};
 while(s.phase!=='over'){
  if(!macro&&s.phase==='turn'){
   const p=s.players[s.actor];macro={round:s.round,turn:s.turn,actor:s.actor,signature:signature(p),other:other(s,s.actor),gains:false,labels:[],coreMs:0};
   if(s.round===1&&s.actor===self&&moves.filter(m=>m.round===1&&m.actor===self).length===2){const r=probe.run(s,9).reader;const trunc=r.n(),expanded=r.n();macro.reach={status:r.n()?'yes':trunc?'unknown':'no',expanded};}
  }
  let a,d;
  if(s.phase==='round')a={type:'next'};
  else if(s.actor===self&&s.round===1){
   if(!treated){
    treated=true;
    if(arm==='B'){
     const r=agent.run(s,11).reader;a=decodeAction(r);const nodes=r.n(),elapsedMs=r.n(),code=r.n();assert.equal(code,77);const before=r.n(),after=r.n(),sets=r.n(),n=r.n(),rows=[];
     for(let j=0;j<n;j++){const index=r.n(),visits=r.n(),linked=r.n(),estimate=r.n(),trials=r.n(),success=r.n(),path=Array.from({length:r.n()},()=>decodeAction(r));rows.push({index,visits,linked,estimate,trials,success,path});}
     assert.equal(r.index,r.values.length);d={elapsedMs};rootInfo={before,after,sets,nodes,elapsedMs,rows};
    }else{d=chooseOpeningLink(agent,s);a=d.action;rootInfo={before:d.diagnostics.chosen,after:d.diagnostics.chosen,rows:d.candidates.map(c=>({index:c.index,visits:c.visits,linked:c.linkedVisits[self],estimate:c.mean,path:c.path}))};}
   }else{d=chooseOpeningLink(agent,s);a=d.action;}
  }else{d=(s.actor===self?agent:opp).choose(s);a=d.action;}
  const next=ref.advance(s,a);
  if(macro){
   const p=next.players[macro.actor];macro.coreMs+=d?.elapsedMs??0;macro.labels.push(formatAction(s,a).label);
   macro.gains||=resources(p).some((v,j)=>v>resources(s.players[macro.actor])[j]);
   if(next.turn!==s.turn||next.round!==s.round||next.phase==='round'||next.phase==='over'){
    macro.main=signature(p)>macro.signature;macro.resource=!macro.main&&macro.gains&&other(next,macro.actor).every((v,j)=>v===macro.other[j]);
    assert(macro.coreMs<=10100,'shared budget '+macro.coreMs);
    moves.push(macro);scoreCurve.push(ref.scores(next).map(sum));macro=null;
    save('live/'+id,{id,round:s.round,turn:s.turn,scoreCurve,completed:moves.length});
   }
  }
  if(next.round!==s.round){diceByRound[next.round]=next.bridges;if(next.round===2)opening=ref.scores(next);}
  actions.push(a);s=next;assert(actions.length<1600);
 }
 let replay=newGame(config);for(const a of actions)replay=ref.advance(replay,a);// Archive serialization omits optional undefined fields in card effects.
 assert.deepEqual(JSON.parse(JSON.stringify(replay)),JSON.parse(JSON.stringify(s)));
 const scores=ref.scores(s);assert.deepEqual(scores,opp.scores(s));
 const totals=scores.map(sum),margin=totals[self]-totals[1-self],win=margin?margin>0:s.order[0]===self;
 save('games/'+id,{seed,self,arm,rootHash:snap.hash,scores,opening,totals,margin,win,moves,scoreCurve,diceByRound,rootInfo,replay:{version:1,rulesVersion:2,config,actions}});
 console.log(id,totals,margin);
}
