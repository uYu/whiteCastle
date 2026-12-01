import {readFileSync,writeFileSync} from 'node:fs';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';
const local=rel=>pathToFileURL(resolve(rel)).href;
const {instantiateCore}=await import(local('src/game/wasm/bridge.ts'));
const {newGame}=await import(local('src/game/engine.ts'));
const data=JSON.parse(readFileSync('outputs/main-action-match-20261116/opening-analysis.json'));
const ref=await instantiateCore(readFileSync('outputs/main-action-match-20261116/after.wasm')), status=[];
for(const g of data.games){let r=JSON.parse(readFileSync('outputs/main-action-match-20261116/'+g.replay));for(let i=0;i<g.macros.length;i++){const m=g.macros[i];if(m.version!=='after'||m.round!==1||m.category!=='只拿资源')continue;
const n=g.macros.slice(i+1).find(n=>n.actor===m.actor), actor=m.actor;let s=newGame(r.config);for(const a of r.actions.slice(0,n.startStep))s=ref.advance(s,a);
const audit=(tag,remove)=>{let q=structuredClone(s);for(const [key,count] of Object.entries(remove)){q.players[actor][key]=Math.max(0,q.players[actor][key]-count);}
for(let t=n.startStep;t<n.endStep;t++){const a=r.actions[t],legal=ref.actions(q);if(!legal.some(x=>JSON.stringify(x)===JSON.stringify(a)))return {tag,remove,blockedAt:t,blockedAction:a,legal};q=ref.advance(q,a);}
return {tag,remove,blockedAt:null,afterSeven:ref.scores(q)[actor]};};
let gains={};for(const [k,key] of ['food','iron','pearl','coin','seal'].entries()){const gained=m.end.res[k]-m.start.res[k];if(gained>0)gains[key]=gained;}
let counterfactual=[audit('observed',{}),...Object.keys(gains).map(k=>audit('single removal',{[k]:gains[k]})),audit('all removal',gains)];
status.push({game:g.number,seed:g.seed,step:m.startStep,round:n.round,turn:n.turn,gains,nextStartStep:n.startStep,nextEndStep:n.endStep,beforeSeven:ref.scores(s)[actor],counterfactual});
}}
writeFileSync(resolve(import.meta.dirname, 'archived-conversions.json'),JSON.stringify(status,null,2)+'\n');
for(const e of status)console.log(e.game,e.gains,e.counterfactual.map(r=>[r.tag,r.remove,r.blockedAt,r.blockedAction]),e.beforeSeven,e.counterfactual[0].afterSeven);
