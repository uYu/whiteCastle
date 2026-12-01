import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,realpathSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/opening-link-match-20261117-10s');
assert.ok(!existsSync(join(root,'protocol.json')),'Preserve declared experiment');
mkdirSync(join(root,'cores'),{recursive:true});
const sha=x=>createHash('sha256').update(x).digest('hex');
const parent=JSON.parse(read('native/wasm-build.json','utf8'));
const v2=JSON.parse(read('outputs/opening-link-first-20261117/build.json','utf8'));
const builds=[];
for(const [name,path,manifest] of [['old','native/white_castle.cpp',parent],['new','outputs/opening-link-first-20261117/core.cpp',v2]]){
 const original=read(path,'utf8');assert.equal(sha(original),manifest.sourceSha256);
 let source=original;const replacements=[['const double totalBudget = difficulty == 2 ? 8000 : 5000;','const double totalBudget = 10000;']];
 if(name==='new')replacements.push(['const double budgetTotal=difficulty==2?8000:5000,remaining=','const double budgetTotal=10000,remaining=']);
 for(const [a,b] of replacements){assert.equal(source.split(a).length,2);source=source.replace(a,b);}
 const cpp=join(root,'cores',name+'.cpp'),wasm=join(root,'cores',name+'.wasm');write(cpp,source);
 const r=spawnSync(process.env.EMXX??'em++',[cpp,...parent.flags,'-o',wasm],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
 if(r.error)throw r.error;assert.equal(r.status,0);
 builds.push({name,mode:name==='new'?'opening-link-v2':'default',parentSourceSha256:sha(original),parentWasmSha256:manifest.wasmSha256,sourceSha256:sha(source),wasmSha256:sha(read(wasm)),replacements,flags:parent.flags});
}
const protocol={schema:1,games:50,batchSize:10,budgetMs:10000,workers:2,seedStart:41700,labels:{new:'衔接优先 v2',old:'当前默认版'},
 matchups:Array.from({length:50},(_,i)=>({game:i+1,batch:Math.floor(i/10)+1,seed:41700+Math.floor(i/2),newSeat:i%2})),builds,
 productionSourceSha256:parent.sourceSha256,productionWasmSha256:parent.wasmSha256,
 method:'25 fresh seeds, swapped seats: 50 complete games in five batches of ten. Each side drafts and chooses starting resources itself. v2 op6 only during round1, default op3 from round2 onwards. Normal difficulty with ONLY budget constants changed to 10000ms in both frozen builds. Whole-dice-action linked choices share the native cache and allowance. Two independent worker processes; sequential decisions within each game. CPU/wall ratios logged for contention monitoring. No promotion to production.',
 scoreLabels:['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'],
 resourceDefinition:'Entire dice macro has gross food/iron/pearl/coin/seal gain, no added/promoted personnel, no net point/influence gain, no new card/lantern/favor. Setup and round-end settlement excluded.',
 winnerRule:'Higher terminal total; ties broken by final C++ initiative order. Equal-score games also reported separately.',
 startedDeclarationAt:new Date().toISOString()};
write(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
// Reuse the existing fixed-clock boundary tests with only the declared allowance changed.
let check=read('scripts/check-opening-link.ts','utf8').replace("read(join(out,'core.wasm'))","read(join(out,'cores/new.wasm'))").replace("read('src/game/wasm/white-castle.wasm')","read(join(out,'cores/old.wasm'))").replaceAll('5000.1','10000.1').replaceAll('5001','10001');
write('scripts/check-opening-link-match.generated.ts',check);
console.log(root);
