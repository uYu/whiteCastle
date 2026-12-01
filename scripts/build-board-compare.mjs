import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/board-compare-20261109'),dir=join(root,'core');
mkdirSync(dir,{recursive:true});assert.ok(!existsSync(join(dir,'manifest.json')));
const sha=x=>createHash('sha256').update(x).digest('hex');
const parentDir='outputs/douzero-action-links-20261109/core';
let source=readFileSync(join(parentDir,'douzero.cpp'),'utf8');const manifest=JSON.parse(readFileSync(join(parentDir,'manifest.json')));
assert.equal(sha(source),manifest.sourceSha256);
const hook=`
uint64_t compareEffectHash(const Effect &e){
 uint64_t h=1469598103934665603ull;auto add=[&](int x){h=(h^uint32_t(x))*1099511628211ull;};
 add(e.k);add(e.a);add(e.b);add(e.kids.size());for(int i:e.kids)h=(h^compareEffectHash(effects[i]))*1099511628211ull;return h;
}
uint64_t compareCardHash(int i){const auto &c=cards[i];uint64_t h=uint64_t(c.tier);h=(h^compareEffectHash(effects[c.lantern]))*1099511628211ull;for(int j:c.rows)h=(h^compareEffectHash(effects[j]))*1099511628211ull;return h;}
State compareWorld(const State &source,uint32_t salt){
 State s=source;uint32_t rng=0x9e3779b9u^salt^uint32_t(s.round*113+s.turn*17);if(!rng)rng=1;
 for(auto &deck:s.decks){std::stable_sort(deck.begin(),deck.end(),[](int a,int b){auto x=compareCardHash(a),y=compareCardHash(b);return x!=y?x<y:a<b;});for(int i=int(deck.size())-1;i>0;i--)std::swap(deck[i],deck[dmcRandom(rng)%(i+1)]);}
 s.rng=dmcRandom(rng);return s;
}
void compareBoard(const State &s,int ego){
 State view=s;view.actor=ego;DmcBoard board(view);
 board.rows[0].numbers[5]=s.actor==ego?1.:-1.;
 put(board.rows.size());for(const auto &r:board.rows){put(r.type);put(r.owner);put(r.location);put(r.slot);put(r.code);put(r.arg);put(r.parent);put(r.depth);for(double x:r.numbers)put(x);}
}
void compareAfter(const State &source){
 int ego=get(),worlds=get();uint32_t salt=uint32_t(get());int n=get();
 if(ego<0||ego>1||worlds<1||worlds>2||n<1||n>80){invalid=true;return;}
 vector<Action> path;for(int i=0;i<n;i++)path.push_back({get(),get(),get(),get(),get()});put(worlds);
 for(int w=0;w<worlds;w++){
  State s=compareWorld(source,salt^uint32_t(w+1)*0x85ebca6bu);
  for(const auto &a:path){auto actions=legal(s);if(std::find(actions.begin(),actions.end(),a)==actions.end()){invalid=true;return;}
   auto next=advance(s,a);bool reveal=dmcReveal(s,next);s=std::move(next);if(reveal||dmcBoundary(s,source))break;
  }
  compareBoard(s,ego);
 }
}
`;
source=source.replace('extern "C" {\nint abi_version()',hook+'\nextern "C" {\nint abi_version()');
source=source.replace('op != 19)','op != 19 && op != 20 && op != 21 && op != 22)');
source=source.replace('} else if(op==18){runDmc(s);',`} else if(op==20){auto world=compareWorld(s,uint32_t(get()));writeState(world);put(0);
  } else if(op==21){compareAfter(s);
  } else if(op==22){int ego=get();if(ego<0||ego>1)return -3;compareBoard(s,ego);
  } else if(op==18){runDmc(s);`);
assert.ok(source.includes('compareAfter(s)'));assert.ok(source.includes('op != 22'));
writeFileSync(join(dir,'compare.cpp'),source);
const env={...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const r=spawnSync('em++',[join(dir,'compare.cpp'),...manifest.flags,'-o',join(dir,'after.wasm')],{env,stdio:'inherit'});assert.equal(r.status,0);
writeFileSync(join(dir,'manifest.json'),JSON.stringify({sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(dir,'after.wasm'))),parentSourceSha256:manifest.sourceSha256,flags:manifest.flags,publicOnly:true,currentActionOnly:true,worlds:2,perspective:'fixed original deciding player; explicit public next-actor flag',sampling:'Canonical remaining card multiset; independent sampled RNG; no actual hidden order or RNG in observations'},null,2));
console.log(dir);
