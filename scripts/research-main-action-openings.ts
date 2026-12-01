// Replay archived roots, then search exactly ONE complete dice action per unique root.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {Codec,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import type {Game} from '../src/game/types.ts';
import {tracedChoice} from './main-action-search-trace.ts';
const out=resolve('outputs/main-action-search-trace-20261116'),src=resolve('outputs/main-action-match-20261116');
mkdirSync(join(out,'roots'),{recursive:true});mkdirSync(join(out,'searches'),{recursive:true});
const bank=JSON.parse(read(join(src,'opening-analysis.json'),'utf8')),build=JSON.parse(read(join(out,'build.json'),'utf8'));
const bytes=read(join(out,'core.wasm')),parentBytes=read(join(src,'after.wasm'));
const sha=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');assert.equal(sha(bytes),build.wasmSha256);
assert.equal(sha(parentBytes),build.parentWasmSha256);
const referee=await instantiateCore(parentBytes,()=>{throw Error('Replay attempted to search');});
const roots:any[]=[],byKey=new Map<string,any>();let transitions=0;
for(const g of bank.games){
  const save=JSON.parse(read(join(src,g.replay),'utf8'));let s:Game=newGame(save.config);
  const starts=new Map<number,any>(g.macros.filter((m:any)=>m.round===1).map((m:any)=>[m.startStep,m]));
  for(let step=0;step<save.actions.length;step++){
    const m=starts.get(step);
    if(m){
      const key=sha(JSON.stringify(new Codec(s).encode()));let root=byKey.get(key);
      if(!root){root={id:roots.length+1,key,seed:g.seed,turn:m.turn,actor:m.actor,rootFile:`roots/root-${roots.length+1}.json`,sources:[]};roots.push(root);byKey.set(key,root);write(join(out,root.rootFile),JSON.stringify(s));}
      root.sources.push({game:g.number,version:m.version,startStep:step,category:m.category,actions:m.actions});
    }
    s=referee.advance(s,save.actions[step]);transitions++;
  }
  assert.equal(s.phase,'over');
  assert.deepEqual(referee.scores(s),g.players.map((p:any)=>p.score));
}
assert.equal(roots.reduce((n,r)=>n+r.sources.length,0),60);assert.equal(roots.length,30);
write(join(out,'bank.json'),JSON.stringify({scope:'10 archived games / 60 first-round roots, deduplicated to 30 exact encoded states; search one complete dice chain only',roots,replayTransitions:transitions},null,2));
if(process.argv.includes('--check')){
  const checks=[];
  for(const root of [roots[0],roots[2],roots[5]]){
    const s:Game=JSON.parse(read(join(out,root.rootFile),'utf8'));let ticks1=0,ticks2=0;
    const plain=await instantiateCore(parentBytes,()=>ticks1+=.005),traced=await instantiateCore(bytes,()=>ticks2+=.005);
    const a=plain.choose(s),b=tracedChoice(traced,s);
    assert.deepEqual(a.action,b.action);assert.equal(a.nodes,b.nodes);assert.deepEqual(a.diagnostics,b.diagnostics);assert.equal(ticks1,ticks2);
    checks.push({root:root.id,nodes:a.nodes,worlds:b.diagnostics.worlds,sameAction:true,sameDiagnostics:true,sameClockCalls:true});
  }
  assert.ok(checks.some(c=>c.worlds>0),'Parity check must exercise committed candidate samples');
  write(join(out,'fixed-work-checks.json'),JSON.stringify(checks,null,2));console.log(JSON.stringify({fixedWorkChecks:checks}));
}else{
  assert.ok(existsSync(join(out,'fixed-work-checks.json')),'Check instrumentation before real-clock searches');
  for(const root of roots){
    const dest=join(out,'searches',`root-${root.id}.json`);if(existsSync(dest)){console.log(JSON.stringify({resumed:root.id}));continue;}
    const core=await instantiateCore(bytes),start:Game=JSON.parse(read(join(out,root.rootFile),'utf8'));
    let s=start;const calls:any[]=[];const wallStart=performance.now();
    for(let step=0;step<120;step++){
      const cpu=process.cpuUsage(),begin=performance.now(),result=tracedChoice(core,s),wallMs=performance.now()-begin,cpuUsed=process.cpuUsage(cpu);
      const n=core.advance(s,result.action);assert.deepEqual(n,referee.advance(s,result.action));
      calls.push({step,phase:s.phase,...result,wallMs,cpuMs:(cpuUsed.user+cpuUsed.system)/1000});s=n;
      if(s.round!==start.round||s.turn!==start.turn||s.actor!==start.actor||s.phase==='round'||s.phase==='over')break;
      assert.ok(step<119,'Action chain did not finish');
    }
    assert.equal(calls.filter(c=>c.action.type==='place').length,1);
    const record={...root,calls,endState:s,totalCoreMs:calls.reduce((n,c)=>n+c.elapsedMs,0),totalWallMs:performance.now()-wallStart,newGames:0};
    write(dest,JSON.stringify(record,null,2));console.log(JSON.stringify({completed:root.id,total:roots.length,seed:root.seed,turn:root.turn,calls:calls.length,guard:calls[0].trace.guard,worlds:calls[0].diagnostics.worlds,coreMs:record.totalCoreMs}));
    await new Promise<void>(done=>setImmediate(done));
  }
}
