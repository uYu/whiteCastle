import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
const dir=resolve(process.argv[2]),checkpoint=resolve(process.argv[3]);mkdirSync(dir,{recursive:true});
const sha=b=>createHash('sha256').update(b).digest('hex');
const baseline=JSON.parse(readFileSync(join(checkpoint,'wasm-build.json'),'utf8'));
let source=readFileSync(join(checkpoint,'policy-source.cpp'),'utf8');
assert.equal(sha(source),baseline.sourceSha256);
assert.equal(sha(readFileSync(join(checkpoint,'policy-model.json'))),baseline.policyModelSha256);
const header=readFileSync(new URL('./policy-search.hpp',import.meta.url),'utf8');
const replace=(a,b)=>{assert.equal(source.split(a).length,2,`Unexpected hook ${a}`);source=source.replace(a,b);};
replace('extern "C" {\nint abi_version()',header+'\nextern "C" {\nint abi_version()');
replace('op > 9','op > 10');
replace('  } else if (op == 9) {','  } else if (op == 10) {\n    runPolicySearch(s);\n  } else if (op == 9) {');
const path=join(dir,'policy-search.cpp'),target=join(dir,'after.wasm');writeFileSync(path,source);
const flags=baseline.flags.map(f=>{
 if(!f.startsWith('-sEXPORTED_FUNCTIONS='))return f;
 const names=JSON.parse(f.slice('-sEXPORTED_FUNCTIONS='.length));names.push('_reset_policy_search');return '-sEXPORTED_FUNCTIONS='+JSON.stringify(names);
});
const env={...process.env,EM_CACHE:process.env.EM_CACHE??join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const compiler=process.env.EMXX??'em++';
const result=spawnSync(compiler,[path,...flags,'-o',target],{stdio:'inherit',env});if(result.error)throw result.error;assert.equal(result.status,0);
writeFileSync(join(dir,'manifest.json'),JSON.stringify({schemaVersion:1,source:path,sourceSha256:sha(source),wasmSha256:sha(readFileSync(target)),
 parentPolicyWasmSha256:baseline.wasmSha256,policyModelSha256:baseline.policyModelSha256,policySearchHeaderSha256:sha(header),
 algorithm:'Root PUCT allocation over public legal prefixes, original production terminal rollouts, final choice by actual sampled terminal margin',
 learnedPrior:'Frozen v2 candidate-level softmax; no value network or reward changes',
 control:'Same forward pass and candidate generator, uniform prior replaces learned prior',
 fullActionTimeBudget:'Same shared macro allowance; cached prefix execution does not reset; no top-level rollout or node quota',
 caveat:'Candidate-space search, not full-game MCTS. Production core remains untouched.',flags},null,2)+'\n');
console.log(target);
