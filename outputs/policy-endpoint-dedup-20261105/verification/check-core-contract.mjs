// Independent read-only verification of native key tests and run wiring.
// node outputs/policy-endpoint-dedup-20261105/verification/check-core-contract.mjs
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const destination=dirname(fileURLToPath(import.meta.url)),root=resolve(destination,'..'),repository=resolve(root,'../..');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fileHash=path=>sha(readFileSync(path));
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const branches=['control','candidate'];
const expected=['prefix-v1','root-deterministic-endpoint-v1'];
const configs=branches.map(branch=>read(resolve(root,branch,'config.json')));
const commonConfig=config=>{const {candidatePolicy,createdAt,...rest}=config;return rest;};
assert.deepEqual(commonConfig(configs[0]),commonConfig(configs[1]),'Experimental arms must share every setting except the candidate policy and creation timestamp');
const initialModels=branches.map(branch=>resolve(root,branch,'initial/policy-model.json'));
assert.equal(fileHash(initialModels[0]),fileHash(initialModels[1]),'Initial policy sampling RNG must use the same JSON hash');
assert.deepEqual(configs[0].runtime,configs[1].runtime);
for(const [file,expectedHash] of Object.entries(configs[0].runtime.files))assert.equal(fileHash(resolve(repository,file)),expectedHash);
const buildChecks=[];
for(const [i,branch] of branches.entries()) {
  const config=configs[i],branchRoot=resolve(root,branch);
  assert.equal(config.candidatePolicy,expected[i]);
  const status=read(resolve(branchRoot,'status.json'));
  const folders=['initial',...Array.from({length:status.completedBatches},(_,g)=>`checkpoints/generation-${String(g+1).padStart(4,'0')}`)];
  for(const folder of folders) {
    const dir=resolve(branchRoot,folder),manifest=read(resolve(dir,'wasm-build.json'));
    assert.equal(manifest.candidatePolicy,config.candidatePolicy);
    assert.equal(manifest.policyModelSha256,fileHash(resolve(dir,'policy-model.json')));
    assert.equal(manifest.wasmSha256,fileHash(resolve(dir,'after.wasm')));
    assert.equal(manifest.policySourceSha256,config.runtime.files['scripts/policy-core.hpp']);
    assert.equal(manifest.sourceSha256,fileHash(resolve(dir,'policy-source.cpp')));
    buildChecks.push({branch,folder,candidatePolicy:manifest.candidatePolicy,modelSha256:manifest.policyModelSha256,wasmSha256:manifest.wasmSha256});
  }
}
const runnerFile=resolve(repository,'scripts/run-policy-training.mjs'),runner=readFileSync(runnerFile,'utf8');
const builderCalls=runner.split('\n').filter(line=>line.includes('"scripts/build-policy-core.mjs"'));
assert.equal(builderCalls.length,2,'Review every initial and checkpoint builder invocation');
assert.ok(builderCalls.every(line=>line.includes('`--candidate-policy=${candidatePolicy}`')));
assert.ok(runner.includes('const candidatePolicy = config.candidatePolicy ?? "prefix-v1";'));
assert.ok(runner.includes('if (option("candidate-policy")) assert.equal(config.candidatePolicy ?? "prefix-v1", option("candidate-policy"));'));
const checks=runner.split('\n').filter(line=>line.includes('assertBuiltCore(')&&!line.trim().startsWith('function'));
assert.equal(checks.length,3);assert.ok(checks.every(line=>line.includes('candidatePolicy')));
const source=resolve(root,'candidate/initial/policy-source.cpp'),test=resolve(repository,'tests/policy-endpoint-key.cpp');
assert.ok(existsSync(source));
const scratch=mkdtempSync(join(tmpdir(),'wc-endpoint-core-contract-')),binary=join(scratch,'endpoint-key-test');
let native;
try {
  const compiler=process.env.CXX??'c++';
  const args=['-std=c++20','-O0',`-DWC_POLICY_SOURCE="${source}"`,test,'-o',binary];
  const compiled=spawnSync(compiler,args,{encoding:'utf8'});
  if(compiled.error)throw compiled.error;
  assert.equal(compiled.status,0,compiled.stderr);
  const executed=spawnSync(binary,[],{encoding:'utf8'});
  if(executed.error)throw executed.error;
  assert.equal(executed.status,0,executed.stderr);
  native={passed:true,compiler,arguments:args,sourceSha256:fileHash(source),testFile:test,testSha256:fileHash(test),stdout:executed.stdout.trim(),
    checks:['All mutable public rules fields in the endpoint key','64-bit hash collision requires exact data equality',
      'Steps excluded only in same-call no-chance mode','Boundary 0 and 2 never produce endpoint keys','Reward-confirmation threshold mode skips endpoint merging']};
} finally {rmSync(scratch,{recursive:true,force:true});}
for(const [file,expectedHash] of Object.entries(configs[0].runtime.files))assert.equal(fileHash(resolve(repository,file)),expectedHash);
const result={passed:true,nativeExactKeyTest:native,
  onlyCandidatePolicyDiffersBetweenFrozenConfigurations:true,
  initialModelsByteIdentical:true,initialModelSha256:fileHash(initialModels[0]),candidatePolicyStoredInInitialModel:Object.hasOwn(read(initialModels[0]),'candidatePolicy'),
  initialPolicyRngInputsIdentical:{firstSeed:configs[0].trainFirstSeed,modelSha256:fileHash(initialModels[0])},
  runtimeFilesUnchanged:Object.keys(configs[0].runtime.files).length,
  runnerSourceSha256:fileHash(runnerFile),initialAndCheckpointBuildersPassFrozenConfigCandidatePolicy:true,
  resumeExplicitCandidatePolicyMustMatchFrozenConfig:true,allBuiltCoreChecksVerifyCandidatePolicy:true,
  reviewMethod:'Read-only runner source plus actual initial/completed-checkpoint manifests. No resume process was launched and no run data or frozen runtime was modified.',
  buildChecks,completedAt:new Date().toISOString()};
writeFileSync(resolve(destination,'core-contract.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
