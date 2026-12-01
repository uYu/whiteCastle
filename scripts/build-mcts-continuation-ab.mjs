import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {continuationCore,continuationDiagnostics} from './mcts-continuation-core.mjs';

const input='outputs/mcts-reuse-ab-20261121';
const out=resolve(process.argv[2]??'outputs/mcts-continuation-ab-20261121');
assert(!existsSync(join(out,'protocol.json')),'Preserve the declared experiment');
mkdirSync(out,{recursive:true});
const hash=data=>createHash('sha256').update(data).digest('hex');
const hashFile=file=>hash(readFileSync(file));
const parent=JSON.parse(readFileSync(join(input,'mcts-build.json'),'utf8'));
const env={...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const currentRules=readFileSync('native/white_castle.cpp','utf8');
assert.equal(hash(currentRules),parent.rulesSourceSha256,'Rule version differs from the frozen A/B protocol');
const rulePrefix=currentRules.slice(0,currentRules.indexOf('double resourceValueAt('));
const codec=currentRules.slice(currentRules.indexOf('int count(int limit'),currentRules.indexOf('int run(int op'));
const builds={};
for(const stage of ['opening','macro']) {
  const name=stage+'-after';
  const source=join(input,name+'.cpp'),wasm=join(input,name+'.wasm');
  const entry=parent.builds[name];
  assert.equal(hashFile(source),entry.sourceSha256);
  assert.equal(hashFile(wasm),entry.wasmSha256);
  for(const side of ['before','after']) {
    const stem=stage+'-'+side;
    const cpp=join(out,stem+'.cpp'),bin=join(out,stem+'.wasm');
    if(stage==='macro'&&side==='after') {
      const frozen=readFileSync(source,'utf8');
      assert(frozen.includes(rulePrefix)&&frozen.includes(codec),'Both search cores must use the current C++ rules and codec');
      assert(frozen.includes('if(rootNode.visits>rootNode.leafVisits)')&&frozen.includes('\n  uniformTree.rootPlans(root,source,deadline,transitions);'));
      const modified=continuationDiagnostics(continuationCore(frozen));
      writeFileSync(cpp,modified);
      const build=spawnSync(process.env.EMXX??'em++',[cpp,...entry.flags,'-o',bin],{env,stdio:'inherit'});
      if(build.error)throw build.error;
      assert.equal(build.status,0);
    } else {
      copyFileSync(source,cpp);
      copyFileSync(wasm,bin);
    }
    builds[stem]={stage,side,parent:input,parentSourceSha256:entry.sourceSha256,parentWasmSha256:entry.wasmSha256,
      sourceSha256:hashFile(cpp),wasmSha256:hashFile(bin),flags:entry.flags};
  }
}
assert.equal(hashFile(join(input,'rules.wasm')),parent.rulesHash);
copyFileSync(join(input,'rules.wasm'),join(out,'rules.wasm'));
const sources=['mcts-continuation-proposals.hpp','mcts-paired-choice.hpp','mcts-continuation-core.mjs','mcts-paired-choice.mjs'];
const manifest={builds,rulesHash:parent.rulesHash,rulesSourceSha256:parent.rulesSourceSha256,
  sources:Object.fromEntries(sources.map(name=>[name,hashFile(join('scripts',name))])),
  sharedOpening:true,candidate:'完整行动链候选与配对终局比较',budgetMs:5000,workers:4,
  seeds:[6112301,6112302,6112303,6112304,6112305],routing:parent.routing,
  review:{op:21,treeBudgetFraction:.65,initialFinalists:8,reservedDistinctFirstActions:4,minMatchedWorlds:3,
    prior:'capped square root of smaller UCT visit count',comparison:'matched terminal margin minus one standard error with tree prior',
    remainingBudget:'same action-wide deadline; cached chain steps share its balance'}};
writeFileSync(join(out,'mcts-build.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(out);
