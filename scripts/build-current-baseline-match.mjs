import {execFileSync} from 'node:child_process';
import {withDraft} from './compose-opening-pick.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
assert.equal(process.argv.length,3,'node scripts/build-current-baseline-match.mjs OUTPUT');
const dest=resolve(process.argv[2]);
const read=f=>JSON.parse(readFileSync(f));
const sha=b=>createHash('sha256').update(b).digest('hex');
const base='native/baselines';
const benchmark=read(join(base,'current.json'));
const legacy=benchmark.reference;
assert.equal(legacy.wasmSha256,'898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4');
const parent=benchmark.features;
assert(parent.adaptiveReview && benchmark.completeDieBudgetMs===5000 && benchmark.difficulty==='normal');
const used=new Set();
for(const dir of existsSync('outputs')?readdirSync('outputs'):[]){
  const f=join('outputs',dir,'protocol.json');
  if(existsSync(f))for(const seed of read(f).seeds??[])used.add(seed);
}
let start=7125301;
const block=()=>Array.from({length:50},(_,i)=>start+i);
while(block().some(s=>used.has(s)))start+=100;
const seeds=block();
const builds={};
const files={};
function freeze(id,cpp,bytes,expected){
  const sourceSha256=sha(cpp),wasmSha256=sha(bytes);
  assert.equal(sourceSha256,expected.sourceSha256);
  assert.equal(wasmSha256,expected.wasmSha256);
  builds[id]={sourceSha256,wasmSha256};
  files[id+'.cpp']=cpp;
  files[id+'.wasm']=bytes;
}
const snapshot=f=>execFileSync('git',['show',legacy.commit+':'+f]);
freeze('before',snapshot('native/white_castle.cpp'),snapshot('src/game/wasm/white-castle.wasm'),legacy);
const die=benchmark.fromFirstDie, draft=benchmark.draftAndStartingRewards;
const source=readFileSync(die.source);
freeze('die',source,readFileSync(join(base,die.wasm)),die);
freeze('after',withDraft(source.toString(),readFileSync(draft.header,'utf8')),readFileSync(join(base,draft.wasm)),draft);
const budgets={before:5000,after:benchmark.completeDieBudgetMs};
const difficulties={before:'normal',after:benchmark.difficulty};
const spec={...parent,budgets,difficulties,openingPick:false,baselineDuel:true,baselineId:benchmark.id,builds,seeds,
  versions:['老基线 5647a6f · 5 秒','新基线 · 5 秒'],
  method:'新基线使用联动选牌和动态复评，从首个骰子行动起使用冻结的动态复评引擎。老基线沿用最初 72 胜对照的 5647a6f。双方均为标准档，选牌与起始资源共享 5 秒，每次完整骰子行动与全部连锁选择共享 5 秒。50 个全新种子交换座位。'};
mkdirSync(resolve(dest,'..'),{recursive:true});
mkdirSync(dest,{recursive:false});
for(const [file,data] of Object.entries(files))writeFileSync(join(dest,file),data,{flag:'wx'});
writeFileSync(join(dest,'long-build.json'),JSON.stringify(spec,null,2),{flag:'wx'});
writeFileSync(join(dest,'baseline.json'),JSON.stringify({...benchmark,draftAndStartingRewards:{...builds.after,cpp:'after.cpp',wasm:'after.wasm'},
  fromFirstDie:{...builds.die,cpp:'die.cpp',wasm:'die.wasm'},build:'long-build.json'},null,2),{flag:'wx'});
console.log(dest,builds);
