import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chainRaceCore} from './mcts-chain-race-core.mjs';

const original=resolve('outputs/mcts-reply-ab-v1');
const out=resolve(process.argv[2]??'outputs/mcts-chain-race-current');
const sha=data=>createHash('sha256').update(data).digest('hex');
const manifest=JSON.parse(readFileSync(join(original,'mcts-build.json'),'utf8'));
assert(!existsSync(join(out,'protocol.json')),'Already frozen for the match');
mkdirSync(out,{recursive:true});
const builds={};
for(const stage of ['opening','macro'])for(const side of ['before','after']){
  const from=stage+'-after',stem=stage+'-'+side,parent=manifest.builds[from];
  const old=readFileSync(join(original,from+'.cpp'),'utf8');
  assert.equal(sha(old),parent.sourceSha256);
  assert.equal(sha(readFileSync(join(original,from+'.wasm'))),parent.wasmSha256);
  const cpp=join(out,stem+'.cpp'),wasm=join(out,stem+'.wasm');
  let flags=parent.flags;
  if(stem==='macro-after'){
    writeFileSync(cpp,chainRaceCore(old));
    flags=flags.map(flag=>flag.startsWith('-sEXPORTED_FUNCTIONS=')?flag.replace('"_run"]','"_run","_audit_snapshot"]'):flag);
    const c=spawnSync(process.env.EMXX??'em++',[cpp,...flags,'-o',wasm],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
    if(c.error)throw c.error;assert.equal(c.status,0);
  }else{
    writeFileSync(cpp,old);copyFileSync(join(original,from+'.wasm'),wasm);
  }
  builds[stem]={stage,side,parentWasmSha256:parent.wasmSha256,parentSourceSha256:parent.sourceSha256,
    sourceSha256:sha(readFileSync(cpp)),wasmSha256:sha(readFileSync(wasm)),flags};
}
copyFileSync(join(original,'rules.wasm'),join(out,'rules.wasm'));
assert.equal(sha(readFileSync(join(out,'rules.wasm'))),manifest.rulesHash);
const headers=Object.fromEntries(['mcts-chain-race-core.mjs','mcts-complete-chain-proposals.mjs','mcts-complete-chain-proposals.hpp','mcts-root-race.hpp','mcts-root-audit.hpp'].map(name=>[name,sha(readFileSync(new URL(name,import.meta.url)))]));
const experiment={...manifest,experiment:'chain-race-v2',candidate:'完整行动链与配对终局比较',title:'完整行动链与配对终局比较 · 十局换座',
  versions:[manifest.candidate,'完整行动链与配对终局比较'],builds,headers,
  routing:{...manifest.routing,round2:'上版及新版搜索，整动共享 5000ms',round3:'同第二轮'},
  audit:{snapshot:23,pairedDifferences:24}};
writeFileSync(join(out,'mcts-build.json'),JSON.stringify(experiment,null,2)+'\n');
console.log(out,builds['macro-after'].wasmSha256);
