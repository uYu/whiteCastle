import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/performance/pooled');
const playerReuse=process.argv.includes('--player-reuse'),leafPosition=process.argv.includes('--leaf-position')||playerReuse;
const root=resolve(process.argv.slice(2).find(x=>!x.startsWith('--'))??'outputs/mcts-draft-r1-vs-r2-20261113-10s/performance/'+(playerReuse?'eval-player':leafPosition?'eval-reuse':'eval-cache'));
assert.ok(!existsSync(join(root,'build.json')),'Preserve previous builds and measurements');mkdirSync(root,{recursive:true});
const hash=x=>createHash('sha256').update(x).digest('hex');
const protocol=JSON.parse(readFileSync(join(parent,'build.json'),'utf8')),builds=[];
for(const b of protocol.builds){
 const original=readFileSync(join(parent,b.name+'.cpp'),'utf8');assert.equal(hash(original),b.sourceSha256);let source=original;
 const begin=source.indexOf('double effectValue(const State &s'),end=source.indexOf('\nvector<Action> useful(',begin);
 assert.ok(begin>0&&end>begin);const reference=source.slice(begin,end);
 const fxEnd=reference.indexOf('// Retain the production rollout evaluator;');assert.ok(fxEnd>0);
 let fx=reference.slice(0,fxEnd);
 fx=fx.replace(/double effectValue\(const State &s, const Effect &e, const Player &p,\s+int depth = 0\) \{/,'double EvaluationContext::raw(const Effect &e,int depth) {');
 fx=fx.replace('return effectValue(s, effects[id], p, depth + 1);','return effect(id,depth+1);');
 fx=fx.replaceAll(/resourceValue\(p, ([a-z0-9.]+)\)/g,'resource($1)');
 fx=fx.replace(/std::any_of\(p.court.begin\(\), p.court.end\(\),\s*\[\]\(const auto &c\) \{ return c.floor < 3; \}\)/,'canClimb()');
 fx=fx.replace(/int inside = 0;\s*for \(const auto &c : p.court\)\s*inside \+= c.floor > 0;/,'const int inside= this->inside();');
 assert.ok(fx.includes('double EvaluationContext::raw'));assert.ok(!fx.includes('effectValue('));
 const evaluateStart=reference.indexOf('double evaluate('),positionStart=reference.indexOf('// Planning balances conversion potential');
 let ev=reference.slice(evaluateStart,positionStart);
 ev=ev.replace('double evaluate(const State &s, int index) {','double evaluateContext(const State &s,int index,EvaluationContext &context) {');
 ev=ev.replaceAll('effectValue(s, effects[id], p)','context.effect(id)');
 ev=ev.replaceAll('effectValue(s, effects[gardens[i].effect], p)','context.effect(gardens[i].effect)');
 assert.ok(!ev.includes('effectValue('));
 const wrappers=`
double effectValue(const State &s,const Effect &e,const Player &p,int depth=0) {
  EvaluationContext context(s,p,&p==&s.players[1]?1:0);return context.raw(e,depth);
}
double evaluate(const State &s,int index) {
  EvaluationContext context(s,s.players[index],index);return evaluateContext(s,index,context);
}
double positionValue(const State &s,int index) {
  EvaluationContext own(s,s.players[index],index),other(s,s.players[1-index],1-index);
  return evaluateContext(s,index,own)-evaluateContext(s,1-index,other);
}
double value(const State &s,int index) {
  EvaluationContext own(s,s.players[index],index),other(s,s.players[1-index],1-index);
  double v=evaluateContext(s,index,own)-evaluateContext(s,1-index,other);
  if(s.actor==index&&s.phase==Resolve)
    for(int i=0;i<std::min(5,int(s.pending.size()));i++)v+=own.raw(s.pending[i])*.65;
  return v;
}
`;
 let body=readFileSync('scripts/eval-context.hpp','utf8')+'\n'+fx+'\n'+ev+wrappers;
 if(leafPosition){
  const start=reference.indexOf('double value(const State &s, int index) {');assert.ok(start>0);
  let cached=reference.slice(start).replace('double value(const State &s, int index) {','double valueWithPosition(const State &s,int index,double &position) {')
    .replace('double v = positionValue(s, index);','position=positionValue(s,index);double v=position;');
  cached+='\ndouble value(const State &s,int index){double position;return valueWithPosition(s,index,position);}\n';
  body=reference.slice(0,start)+cached;
 }
 source=source.slice(0,begin)+'namespace EvaluationReference {\n'+reference+'\n}\n'+body+source.slice(end);
 if(leafPosition){
  source=source.replace('vector<Action> path{};\n};','vector<Action> path{};\n  double position=0;\n};');
  for(const [from,to]of [
   ['n.v=value(n.s,index);n.root=a;','n.v=valueWithPosition(n.s,index,n.position);n.root=a;'],
   ['node.v=positionValue(node.s,index);pool.finished.push_back(parent);continue;','node.v=node.position;pool.finished.push_back(parent);continue;'],
   ['next.v=value(next.s,index)-(depth+1)*.002;next.root=node.root;','next.v=valueWithPosition(next.s,index,next.position)-(depth+1)*.002;next.root=node.root;'],
  ]){assert.ok(source.includes(from),from);source=source.replace(from,to);}
 }
 if(playerReuse){
  source=source.replace('double position=0;\n};','double position=0;\n  std::array<double,2> evaluations{};\n};');
  const start=source.indexOf('// Nonrecursive planner scratch.');assert.ok(start>0);
  source=source.slice(0,start)+readFileSync('scripts/planner-evaluation.hpp','utf8')+'\n'+source.slice(start);
  source=source.replace('n.v=valueWithPosition(n.s,index,n.position);n.root=a;','n.v=plannerValue(n,index);n.root=a;');
  source=source.replace('next.v=valueWithPosition(next.s,index,next.position)-(depth+1)*.002;','next.v=plannerValue(next,index,&node)-(depth+1)*.002;');
 }
 source=source.replace('op != 18 && op != 19)','op != 18 && op != 19 && op != 20)');
 const marker='  } else if(op==19){';assert.ok(source.includes(marker));
 source=source.replace(marker,`  } else if(op==20){
    put(1);
    for(int index=0;index<2;index++){
      put(evaluate(s,index));put(EvaluationReference::evaluate(s,index));
      put(positionValue(s,index));put(EvaluationReference::positionValue(s,index));
      put(value(s,index));put(EvaluationReference::value(s,index));
      ${leafPosition?'':'EvaluationContext context(s,s.players[index],index);'}
      for(int depth=0;depth<5;depth++){
        for(int id=0;id<int(effects.size());id++){
          put(${leafPosition?'effectValue(s,effects[id],s.players[index],depth)':'context.effect(id,depth)'});put(EvaluationReference::effectValue(s,effects[id],s.players[index],depth));
          put(${leafPosition?'effectValue(s,effects[id],s.players[index],depth)':'context.effect(id,depth)'});
        }
        for(const auto &e:s.pending){put(${leafPosition?'effectValue(s,e,s.players[index],depth)':'context.raw(e,depth)'});put(EvaluationReference::effectValue(s,e,s.players[index],depth));}
      }
    }
  } else if(op==19){`);
 const cpp=join(root,b.name+'.cpp'),wasm=join(root,b.name+'.wasm');writeFileSync(cpp,source);
 const compiled=spawnSync(process.env.EMXX??'em++',[cpp,...b.flags,'-o',wasm],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
 if(compiled.error)throw compiled.error;assert.equal(compiled.status,0);
 builds.push({name:b.name,draftEndRound:b.draftEndRound,parentSourceSha256:b.sourceSha256,parentWasmSha256:b.wasmSha256,sourceSha256:hash(source),wasmSha256:hash(readFileSync(wasm)),flags:b.flags});
}
writeFileSync(join(root,'build.json'),JSON.stringify({scope:playerReuse?'Reuse a parent player evaluation only when all player fields and dependent public round/room/favor state match exactly; immutable global definitions stay within the same planner call. Store exact positionValue for completed chains. No hash matching, effect memo table or sampled-world reuse. Arithmetic unchanged; compile-time WC_CHECK_EVALUATION_REUSE validates every intermediate node against the frozen reference.':leafPosition?'Reuse the exact positionValue computed when a planner child is created when the same immutable child later becomes a finished chain. No effect memo tables or cross-state/world reuse; formulas and arithmetic order unchanged. Reference evaluator retained for op20.':'One immutable-state/player evaluation context, memoized by effect ID and recursion depth. New generation on every context; no cross-state/world reuse. Reference evaluator retained only for diagnostic op20. Arithmetic formulas and their accumulation order unchanged.',baselineDirectory:parent,builds},null,2));console.log(root);
