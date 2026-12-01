import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {isDeepStrictEqual as same} from 'node:util';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from './uct-uniform.ts';
import {macroTrace} from './macro-mcts.ts';
import {positionKey,exactPositionKey} from './audit-mcts-resource-traces.mjs';

const src=resolve('outputs/mcts-reuse-ab-20261121'),out=resolve('outputs/mcts-resource-review-20261121');
const read=p=>JSON.parse(readFileSync(p)),save=(p,x)=>writeFileSync(p,JSON.stringify(x)+'\n');
const sha=x=>createHash('sha256').update(x).digest('hex');
const meta=read(join(src,'mcts-build.json')).builds['macro-after'];
let source=readFileSync(join(src,'macro-after.cpp'),'utf8');
assert.equal(sha(source),meta.sourceSha256);
const replace=(a,b)=>{assert.equal(source.split(a).length,2,a);source=source.replace(a,()=>b);};
replace('using std::vector;', 'static double auditClock();\n#define wc_now() auditClock()\nusing std::vector;');
replace('op != 20) || difficulty','op != 20 && op != 21 && op != 22) || difficulty');
replace('int count(int limit = 2048)',readFileSync('scripts/mcts-resource-tree-audit.hpp','utf8')+'\nint count(int limit = 2048)');
replace('} else if(op==20){','} else if(op==21){writeAuditTree(s,s,uniformTrace.root);\n  } else if(op==22){const auto choices=searchActions(s);put(choices.size());for(const auto &a:choices)writeAction(a);\n  } else if(op==20){');
source+='\nstatic int targetIterations,targetTreeSize;\nextern "C" void audit_setup(int i,int n){targetIterations=i;targetTreeSize=n;}\nstatic double auditClock(){if(uniformTrace.iterations>targetIterations||(uniformTrace.iterations==targetIterations&&int(uniformTree.nodes.size())>=targetTreeSize))return 5001;return 0;}\n';
const dir=join(out,'reconstructed'),trees=join(out,'fixed-tree');mkdirSync(dir,{recursive:true});mkdirSync(trees,{recursive:true});
const cpp=join(dir,'audit.cpp'),binary=join(dir,'audit.wasm');
writeFileSync(cpp,source);
const flags=meta.flags.map(f=>f.startsWith('-sEXPORTED_FUNCTIONS=')?f.replace('"_run"]','"_run","_audit_setup"]'):f);
const compile=spawnSync(process.env.EMXX??'em++',[cpp,...flags,'-o',binary],{stdio:'inherit',
  env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
assert.equal(compile.status,0,compile.error);
const rules=await instantiateCore(readFileSync(join(src,'rules.wasm')));
const cases=read(join(src,'resource-audit.json')).filter(c=>c.role===1);
for(const m of cases) {
  const id='g'+m.game+'-s'+m.firstStep,game=read(join(src,'games','game-'+m.game+'.json'));
  const d=game.decisions.find(d=>d.step===m.firstStep),replay=read(join(src,game.replayPath));
  let state=newGame(replay.config);
  for(const a of replay.actions.slice(0,m.firstStep))state=rules.advance(state,a);
  const core=await instantiateCore(readFileSync(binary));
  core.exports.audit_setup(d.iterations,d.treeNodes);
  const r=uniformDecision(core,state,5000),t=macroTrace(core,state);
  const excluded=['nodes','elapsedMs','remainingAfterMs','spentAfterMs'];
  const expected=Object.keys(r).filter(k=>!excluded.includes(k));
  const differences=expected.filter(k=>!same(r[k],d[k]));
  // No finer diagnostic is used unless the archived selection and ALL group data match.
  assert.deepEqual(differences,[],id+' failed archived-field cross-check');
  const chosen=t.branches.reduce((b,e)=>e.visits>b.visits||(e.visits===b.visits&&e.visits>0&&e.sum/e.visits>b.sum/b.visits)?e:b);
  assert.deepEqual(chosen.path,replay.actions.slice(m.firstStep,m.endStep));
  const bad=r.roots.filter((v,i)=>!same(v,d.roots[i])).length;
  save(join(dir,id+'.json'),{r,t,bad,verified:expected,excluded,archivedNodes:d.nodes,rootSelection:chosen});
  const rd=core.run(state,21).reader;
  const branches=[];
  function visit(before,prefix,parent) {
    for(let i=0,n=rd.n();i<n;i++) {
      const group=rd.n(),visits=rd.n(),valueSum=rd.n(),prepared=!!rd.n(),boundary=rd.n();
      const leg=Array.from({length:rd.n()},()=>decodeAction(rd));
      const afterVisits=rd.n(),descend=!!rd.n(),path=[...prefix,...leg];
      let after=before;
      for(const a of leg)after=rules.advance(after,a);
      const complete=after.turn!==state.turn||after.round!==state.round||after.actor!==state.actor||after.phase==='over'||after.phase==='round';
      const row={parent,group,visits,sum:valueSum,prepared,boundary,leg,path,afterVisits,complete,
        endpoint:complete?positionKey(after):null,exactEndpoint:complete?exactPositionKey(after):null};
      const index=branches.push(row)-1;
      if(descend){assert(!complete&&prepared);visit(after,path,index);}
    }
  }
  visit(state,[],-1);assert.equal(rd.index,rd.values.length);
  const roots=branches.filter(b=>b.parent===-1);
  assert.equal(roots.length,t.branches.length);
  roots.forEach((b,i)=>{assert.deepEqual(b.path,t.branches[i].path);assert.equal(b.visits,t.branches[i].visits);assert.equal(b.sum,t.branches[i].sum);});
  save(join(trees,id+'.json'),{id,verified:expected,excluded,iterations:r.iterations,treeNodes:r.treeNodes,branches});
  console.log(id,r.iterations,r.roots.length,branches.length,'verified');
}
