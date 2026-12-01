// Identical public test roots only; no search or training.
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {offlineFeatures} from './uct-value-offline.ts';
const root=resolve('outputs/completed-chain-policy-20261116'),meta=JSON.parse(read(join(root,'root-metadata.json'),'utf8'));
const core=await instantiateCore(read('outputs/value-cutoff-e1-20261115/cores/common.wasm')),groups=new Map<string,any[]>();
for(const r of meta.roots.filter((r:any)=>r.split==='test'&&r.fitEligible)){
 const state=JSON.parse(read(join(root,'roots',r.key+'.json'),'utf8')),f=offlineFeatures(core,state).features,ordered=r.actor===0?f:[f[1],f[0]];
 const h=createHash('sha256').update(JSON.stringify(ordered)).digest('hex');groups.set(h,[...(groups.get(h)??[]),r]);
}
const pairs:any[]=[];
for(const [hash,rs] of groups)for(let i=0;i<rs.length;i++)for(let j=i+1;j<rs.length;j++){
 const a=rs[i],b=rs[j],ca=a.classes[a.conditionalTeacherClass],cb=b.classes[b.conditionalTeacherClass];
 const aOther=a.classes.find((c:any)=>c.featureSha256===cb.featureSha256),bOther=b.classes.find((c:any)=>c.featureSha256===ca.featureSha256);
 const same=ca.featureSha256===cb.featureSha256,conflict=!same&&aOther&&bOther&&ca.visits>aOther.visits&&cb.visits>bOther.visits;
 pairs.push({hash,rootA:a.key,rootB:b.key,controllerA:a.controller,controllerB:b.controller,sameWinner:same,mutualSupport:!!(aOther&&bOther),strictOppositeVisitRanking:!!conflict,
  visitsA:[ca.visits,aOther?.visits??null],visitsB:[cb.visits,bOther?.visits??null]});
}
const result={scope:'Retrospective same-public-root teacher-coherence check, not proof of optimal action or a general ceiling.',identicalPublicRootPairs:pairs.length,differentConditionalTeacherWinners:pairs.filter(p=>!p.sameWinner).length,
 strictMutuallySupportedConflicts:pairs.filter(p=>p.strictOppositeVisitRanking).length,pairs};
write(join(root,'teacher-coherence.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({...result,pairs:undefined}));
