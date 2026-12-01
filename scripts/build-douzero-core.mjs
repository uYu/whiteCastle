import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/douzero-board-20261108'),dir=join(root,'core');mkdirSync(dir,{recursive:true});
assert.ok(!existsSync(join(dir,'manifest.json')));const sha=x=>createHash('sha256').update(x).digest('hex');
const original=readFileSync('native/white_castle.cpp','utf8'),header=readFileSync('scripts/douzero-core.hpp','utf8');
let tail=original.slice(original.indexOf('int count(int limit = 2048)'));
tail=tail.replace('op > 3 || difficulty','(op > 2 && op != 18 && op != 19) || difficulty');
const start=tail.indexOf('  } else {\n    int nodes = 0;\n    double start = wc_now();'),end=tail.indexOf('  return invalid ? -5 : wi;',start);assert.ok(start>0&&end>start);
tail=tail.slice(0,start)+`  } else if(op==18){runDmc(s);
  } else if(op==19){if(s.phase!=Over)return -3;int v=total(s,0)-total(s,1);put(v>0?0:v<0?1:s.order[0]);}
`+tail.slice(end);
const source=original.slice(0,original.indexOf('double resourceValueAt('))+'\nvoid writeAction(const Action &a);\n'+header+'\n'+tail;
for(const forbidden of ['planTurn(','rollout(','resourceValueAt(','UniformTree','positionValue(','policyLogit('])assert.ok(!source.includes(forbidden),forbidden);
writeFileSync(join(dir,'douzero.cpp'),source);
const flags=JSON.parse(readFileSync('native/wasm-build.json')).flags,env={...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const r=spawnSync('em++',[join(dir,'douzero.cpp'),...flags,'-o',join(dir,'after.wasm')],{env,stdio:'inherit'});assert.equal(r.status,0);
writeFileSync(join(dir,'manifest.json'),JSON.stringify({sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(dir,'after.wasm'))),headerSha256:sha(header),productionSourceSha256:sha(original),productionWasmSha256:sha(readFileSync('src/game/wasm/white-castle.wasm')),entityColumns:20,actionColumns:7,candidates:'All legal first actions plus at most32 extra uniform conditional continuations; only current action; stop at first reveal; no valuation, MCTS, terminal simulation or hidden endpoint features',flags},null,2));console.log(dir);
