import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/match'),root=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/performance');
const protocol=JSON.parse(readFileSync(join(parent,'protocol.json'),'utf8')),builds=[];
for(const b of protocol.builds){
 const original=readFileSync(join(parent,'cores',b.name+'.cpp'),'utf8');let source=original;
 const replacements=[
  ['  auto actions = useful(start);','  auto actions = useful(start);\n  beam.reserve(actions.size());'],
  ['    vector<Node> kept;','    vector<Node> kept;\n    kept.reserve(std::min<size_t>(children.size(),size_t(width)));'],
  ['  vector<Node> result;\n  seen.clear();','  vector<Node> result;\n  result.reserve(size_t(count));\n  seen.clear();']
 ];
 for(const [a,c]of replacements){assert.equal(source.split(a).length,2);source=source.replace(a,c);}
 let restored=source;for(const [a,c]of [...replacements].reverse())restored=restored.replace(c,a);assert.equal(restored,original);
 const cpp=join(root,'reserve-'+b.name+'.cpp'),wasm=join(root,'reserve-'+b.name+'.wasm');writeFileSync(cpp,source);
 const p=spawnSync(process.env.EMXX??'em++',[cpp,...b.flags,'-o',wasm],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});if(p.error)throw p.error;assert.equal(p.status,0);
 const hash=x=>createHash('sha256').update(x).digest('hex');builds.push({name:b.name,parentWasmSha256:b.wasmSha256,sourceSha256:hash(source),wasmSha256:hash(readFileSync(wasm))});
}
writeFileSync(join(root,'reserve-build.json'),JSON.stringify({scope:'Only reserve known upper capacities for three temporary Node vectors in planTurn; stable ordering, candidate counts, search, rules, RNG and time checks unchanged',builds},null,2));
console.log('Built isolated reserve prototype');
