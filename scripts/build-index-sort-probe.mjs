import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {realpathSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/match'),root=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/performance');
const protocol=JSON.parse(readFileSync(join(parent,'protocol.json'),'utf8'));
const before=`void rankNodes(vector<Node> &v) {
  std::stable_sort(v.begin(), v.end(),
                   [](const auto &a, const auto &b) { return a.v > b.v; });
}`;
const after=`void rankNodes(vector<Node> &v) {
  // Preserve stable ranking exactly; avoid O(n log n) moves of full States.
  static vector<size_t> order;
  order.resize(v.size());
  for(size_t i=0;i<order.size();i++)order[i]=i;
  std::stable_sort(order.begin(),order.end(),[&](size_t a,size_t b){return v[a].v>v[b].v;});
  for(size_t i=0;i<order.size();i++) {
    if(order[i]==i)continue;
    Node held=std::move(v[i]);size_t current=i;
    while(order[current]!=i) {
      const size_t next=order[current];v[current]=std::move(v[next]);
      order[current]=current;current=next;
    }
    v[current]=std::move(held);order[current]=current;
  }
}`;
const builds=[];
for(const build of protocol.builds){
 const original=readFileSync(join(parent,'cores',build.name+'.cpp'),'utf8');assert.equal(original.split(before).length,2);
 const source=original.replace(before,after);assert.equal(source.replace(after,before),original);
 const cpp=join(root,'index-'+build.name+'.cpp'),wasm=join(root,'index-'+build.name+'.wasm');writeFileSync(cpp,source);
 const p=spawnSync(process.env.EMXX??'em++',[cpp,...build.flags,'-o',wasm],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
 if(p.error)throw p.error;assert.equal(p.status,0);
 builds.push({name:build.name,sourceSha256:createHash('sha256').update(source).digest('hex'),wasmSha256:createHash('sha256').update(readFileSync(wasm)).digest('hex'),parentWasmSha256:build.wasmSha256});
}
writeFileSync(join(root,'index-sort-build.json'),JSON.stringify({scope:'Isolated stable-index-sort prototype only; no rule, valuation, search budget, candidate retention or hidden-world reuse changes',builds},null,2));
console.log('Built isolated stable index sort prototype');
