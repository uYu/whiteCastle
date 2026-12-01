// Fixed candidate/sample diagnostics, not AI matches or training games.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
import {probeBatch,type ProbePlan} from './pruning-continuation-probe.ts';
const out=resolve('outputs/pruning-continuation-20261117'),src=resolve('outputs/main-action-search-trace-20261116');
const phase=process.argv.find(a=>a.startsWith('--phase='))?.slice(8)??'p0';
const build=JSON.parse(read(join(out,'build.json'),'utf8')),bytes=read(join(out,'core.wasm'));
assert.equal(createHash('sha256').update(bytes).digest('hex'),build.wasmSha256);
const old=JSON.parse(read(join(src,'analysis.json'),'utf8'));
const cases=old.cases.filter((c:any)=>c.reason==='主行动入池后被统计剪枝全部淘汰');assert.deepEqual(cases.map((c:any)=>c.id),[3,4,6,11,24]);
for(const sub of ['roots','chunks','traces'])mkdirSync(join(out,sub),{recursive:true});
const bank=cases.map((c:any)=>{
  copyFileSync(join(src,c.rootFile),join(out,`roots/root-${c.id}.json`));
  const record=JSON.parse(read(join(src,c.searchFile),'utf8'));
  return {...c,plans:record.calls[0].trace.trials.map((t:any)=>({...t,index:t.index})),rootFile:`roots/root-${c.id}.json`};
});
const protocol={rootIds:bank.map((c:any)=>c.id),newGames:0,newTraining:0,p0Worlds:256,selectionWorlds:[0,127],heldoutWorlds:[128,255],
  policies:{0:'original width16 / local2200 for both actors',1:'width48 / local8800 for both actors',2:'deeper only for root actor',3:'deeper only for opponent'},
  prefix:'frozen trial path/key logic and original 18000-node prefix completion, unchanged for every policy',
  scope:'Fixed-work offline terminal rollout diagnostics. More samples/work than the original 5s search; no claim of equal-time playing strength.',
  pruning:'No candidate removed in P0 matrix. Original elimination metadata retained; exact historical prefix sums checked.'};
write(join(out,'protocol.json'),JSON.stringify(protocol,null,2));write(join(out,'bank.json'),JSON.stringify(bank,null,2));
const core=await instantiateCore(bytes,()=>0);
const readRows=(id:number,policy:number,first:number,end:number)=>{
  const rows:any[]=[];for(let w=first;w<end;w+=8){const p=join(out,'chunks',`r${id}-p${policy}-w${w}.json`);assert.ok(existsSync(p),p);rows.push(...JSON.parse(read(p,'utf8')).rows);}return rows;
};
const prefixChecks:any[]=[];
if(phase==='p0'){
  for(const c of bank){
    const state:Game=JSON.parse(read(join(out,c.rootFile),'utf8'));assert.throws(()=>core.run(state,3),/拒绝操作（-9）/);
    const rows:any[]=[];
    for(let first=0;first<256;first+=8){
      const path=join(out,'chunks',`r${c.id}-p0-w${first}.json`);let data;
      if(existsSync(path))data=JSON.parse(read(path,'utf8'));
      else{const start=performance.now();data={root:c.id,policy:0,firstWorld:first,rows:probeBatch(core,state,c.plans,0,first,8),wallMs:performance.now()-start};write(path,JSON.stringify(data));}
      rows.push(...data.rows);
      for(const p of c.plans as ProbePlan[])if(p.samples>first&&p.samples<=first+8){
        const sum=rows.slice(0,p.samples).reduce((n,row)=>n+row.candidates[p.index].value,0);
        const check={root:c.id,candidate:p.index,main:p.publicMain,samples:p.samples,expected:p.sum,actual:sum,exact:sum===p.sum};prefixChecks.push(check);
        if(p.publicMain)assert.equal(sum,p.sum,`Main historical prefix differs: ${c.id}/${p.index}`);
      }
      write(join(out,'prefix-checks.json'),JSON.stringify(prefixChecks,null,2));
      console.log(JSON.stringify({phase:'p0',root:c.id,worlds:first+8,total:256,prefixMainExact:prefixChecks.filter(x=>x.main&&x.exact).length}));
      await new Promise<void>(done=>setImmediate(done));
    }
  }
}else if(phase==='policies'){
  const anchors:any[]=[];
  for(const c of bank){
    const rows=readRows(c.id,0,0,128);
    const ranked=(main:boolean)=>(c.plans as ProbePlan[]).filter(p=>p.publicMain===main).map(p=>({index:p.index,mean:rows.reduce((n,row)=>n+row.candidates[p.index].value,0)/128})).sort((a,b)=>b.mean-a.mean||a.index-b.index)[0];
    anchors.push({root:c.id,main:ranked(true),other:ranked(false)});
  }
  write(join(out,'anchors.json'),JSON.stringify(anchors,null,2));
  for(const c of bank){
    const state:Game=JSON.parse(read(join(out,c.rootFile),'utf8')),anchor=anchors.find(a=>a.root===c.id);
    const plans=[c.plans[anchor.main.index],c.plans[anchor.other.index]];
    for(const policy of [1,2,3])for(let first=128;first<256;first+=8){
      const path=join(out,'chunks',`r${c.id}-p${policy}-w${first}.json`);
      if(!existsSync(path)){const start=performance.now(),rows=probeBatch(core,state,plans,policy,first,8);write(path,JSON.stringify({root:c.id,policy,firstWorld:first,rows,wallMs:performance.now()-start}));}
      console.log(JSON.stringify({phase:'policies',root:c.id,policy,worlds:first+8,total:256}));
      await new Promise<void>(done=>setImmediate(done));
    }
  }
}else if(phase==='fullmain'){
  const anchors=JSON.parse(read(join(out,'anchors.json'),'utf8'));
  for(const c of bank){
    const state:Game=JSON.parse(read(join(out,c.rootFile),'utf8')),anchor=anchors.find((a:any)=>a.root===c.id);
    const plans=c.plans.filter((p:ProbePlan)=>p.publicMain&&p.index!==anchor.main.index);
    if(!plans.length)continue; // The preselected anchor already covers this pool.
    for(let first=128;first<256;first+=8){
      const path=join(out,'chunks',`r${c.id}-p1all-w${first}.json`);
      if(!existsSync(path)){const start=performance.now(),rows=probeBatch(core,state,plans,1,first,8);write(path,JSON.stringify({root:c.id,policy:1,firstWorld:first,rows,wallMs:performance.now()-start}));}
      console.log(JSON.stringify({phase:'fullmain',root:c.id,worlds:first+8,total:256,additionalMainCandidates:plans.length}));
      await new Promise<void>(done=>setImmediate(done));
    }
  }
}else if(phase==='traces'){
  const anchors=JSON.parse(read(join(out,'anchors.json'),'utf8'));
  // Predeclared eight heldout world indices; no score-based cherry-picking.
  for(const c of bank){
    const state:Game=JSON.parse(read(join(out,c.rootFile),'utf8')),anchor=anchors.find((a:any)=>a.root===c.id);
    for(const policy of [0,1])for(const candidate of [anchor.main.index,anchor.other.index])for(const world of [128,144,160,176,192,208,224,240]){
      const path=join(out,'traces',`r${c.id}-p${policy}-c${candidate}-w${world}.json`);if(existsSync(path))continue;
      const row=probeBatch(core,state,[c.plans[candidate]],policy,world,1,true)[0];
      const expected=readRows(c.id,policy,world-world%8,world-world%8+8)[world%8].candidates.find((p:any)=>p.candidate===candidate);
      const actual=row.candidates[0];assert.deepEqual({...actual,steps:[]},expected,'Tracing must not change terminal outcomes');
      write(path,JSON.stringify({root:c.id,policy,candidate,world,row}));
    }
    console.log(JSON.stringify({phase:'traces',root:c.id,completed:true}));
  }
}else throw Error(`Unknown phase: ${phase}`);
