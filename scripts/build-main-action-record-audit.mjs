// Replay-only diagnostic build from the exact match snapshot. AI choose is disabled.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const match=resolve('outputs/main-action-match-20261116');
const out=resolve('outputs/main-action-record-audit-20261116');mkdirSync(out,{recursive:true});
const sha=b=>createHash('sha256').update(b).digest('hex');
const parent=read(join(match,'after.cpp'),'utf8'), manifest=JSON.parse(read(join(match,'after-build.json')));
assert.equal(sha(parent),manifest.sourceSha256);
assert.equal(sha(read(join(match,'after.wasm'))),manifest.wasmSha256);
let source=parent.replace('op > 4 || difficulty','(op > 4 && op != 51) || difficulty');assert.notEqual(source,parent);
const marker='  } else {\n    int nodes = 0;\n    double start = wc_now();';assert.equal(source.split(marker).length,2);
source=source.replace(marker,`  } else if (op == 51) {
    if(s.phase != Turn) return -7;
    const int actor=s.actor; const auto baseline=mainActionSignature(s,actor);
    const State start=s;const int length=get();if(length<1||length>200)return -7;
    bool known=true,mainAction=false;int firstMain=-1,firstReveal=-1;
    vector<std::array<int,4>> steps;
    for(int j=0;j<length;j++){
      const Action a{get(),get(),get(),get(),get()};const auto acts=legal(s);
      if(invalid||std::find(acts.begin(),acts.end(),a)==acts.end())return -4;
      const uint32_t rng=s.rng;const std::array<size_t,2> sizes{s.decks[0].size(),s.decks[1].size()};
      s=advance(std::move(s),a);
      const bool progress=completedMainAction(baseline,s,actor);
      if(progress&&firstMain<0)firstMain=j;
      observePublicMainAction(baseline,s,actor,rng,sizes,known,mainAction);
      if(!known&&firstReveal<0)firstReveal=j;
      steps.push_back({int(progress),int(mainAction),int(known),s.phase});
    }
    if(invalid||ri!=ilen||!turnDone(s,start))return -7;
    put(1);put(completedMainAction(baseline,s,actor));put(mainAction);put(!known);put(firstMain);put(firstReveal);
    for(int n:baseline)put(n);for(int n:mainActionSignature(s,actor))put(n);
    put(steps.size());for(const auto &step:steps)for(int n:step)put(n);
  } else {
    return -8; // Never generate a new AI decision in this audit.
    int nodes = 0;
    double start = wc_now();`);
write(join(out,'diagnostic.cpp'),source);
const flags=manifest.flags;
const r=spawnSync(process.env.EMXX??'em++',[join(out,'diagnostic.cpp'),...flags,'-o',join(out,'diagnostic.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
if(r.error)throw r.error;assert.equal(r.status,0);
write(join(out,'build.json'),JSON.stringify({scope:'Replay actual saved action chains only; op3 rejects; no counterfactual search or rollout',parentSha256:sha(parent),parentWasmSha256:manifest.wasmSha256,diagnosticSourceSha256:sha(source),diagnosticWasmSha256:sha(read(join(out,'diagnostic.wasm'))),flags},null,2));
console.log(out);
