import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,existsSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
const root=resolve(process.argv[2]??'outputs/value-cutoff-e1-20261115');
assert.ok(!existsSync(join(root,'freeze.json')));
const sha=x=>createHash('sha256').update(x).digest('hex');
const qualify=JSON.parse(read(join(root,'qualification.json'),'utf8'));assert.equal(qualify.status,'passed');
const build=JSON.parse(read(join(root,'build.json'),'utf8'));
const plan=JSON.parse(read('docs/experiments/value-cutoff-e1-20261115.plan.json','utf8'));
const seeds=new Set([...Array.from({length:30},(_,i)=>810001+i),...Array.from({length:5},(_,i)=>820001+i)]);
const dataset=read('outputs/uct-value-offline-20261107/dataset-manifest.json');
assert.ok(!JSON.parse(dataset).games.some(g=>seeds.has(g.seed)));
let protocols=0;const overlaps=[];
function walk(dir){for(const ent of readdirSync(dir,{withFileTypes:true})){const path=join(dir,ent.name);if(ent.isDirectory())walk(path);else if(ent.name==='protocol.json'&&!path.startsWith(root+'/')){
 const p=JSON.parse(read(path,'utf8'));protocols++;for(const g of p.matchups??[])if(seeds.has(g.seed))overlaps.push({path,seed:g.seed});
}}}walk(resolve('outputs'));assert.deepEqual(overlaps,[]);
const paths=[join(root,'cores/common.cpp'),join(root,'cores/common.wasm'),join(root,'cores/reference.cpp'),join(root,'cores/reference.wasm'),join(root,'cores/a0.wasm'),join(root,'model.json'),join(root,'encoder.cpp.txt'),join(root,'build.json'),join(root,'qualification.json'),
 'scripts/build-e1-value-cutoff.mjs','scripts/e1-value-cutoff.ts','scripts/qualify-e1-value-cutoff.ts','scripts/run-e1-value-cutoff.ts','scripts/freeze-e1-value-cutoff.mjs','docs/learned-search-data-v1.schema.json','docs/experiments/value-cutoff-e1-20261115.plan.json',
 'src/game/wasm/bridge.ts','src/game/engine.ts','src/game/types.ts','src/game/data.ts','src/game/die-tiles.ts','src/game/yards.ts'];
const files=paths.map(path=>({path:resolve(path),sha256:sha(read(path))}));
const environment={platform:process.platform,arch:process.arch,node:process.version,os:os.release(),cpus:os.cpus().map(c=>c.model),compiler:spawnSync('em++',['--version'],{encoding:'utf8'}).stdout,serial:true};
const protocol={...plan,kind:'frozen_execution_protocol',status:'ready',execution_authorized:true,authorization:'User: 实验一下试试',qualifiedAt:qualify.finishedAt,build,environment,
 seed_audit:{...plan.seed_audit,checkedAt:new Date().toISOString(),model_dataset_manifest_sha256:sha(dataset),checkedPriorProtocols:protocols,overlap_with_model_dataset:0,overlap_with_existing_evaluation_protocols:0,must_recheck_before_freeze:false},
 blocking_freeze_items:{b0_source_sha256:build.builds[0].sourceSha256,common_binary_sha256:build.builds[0].wasmSha256,observation_schema_sha256:sha(read('docs/learned-search-data-v1.schema.json')),feature_adapter_sha256:build.encoderSha256,
 action_schema_sha256:sha(read('src/game/wasm/bridge.ts')),executor_sha256:sha(read('scripts/run-e1-value-cutoff.ts')),qualification_replay_hashes:qualify.replays.map(r=>({id:r.id,sha256:r.sha256})),full_search_config_sha256:sha(JSON.stringify(plan)),compiler_and_host_manifest:environment}};
write(join(root,'protocol.json'),JSON.stringify(protocol,null,2));files.push({path:join(root,'protocol.json'),sha256:sha(read(join(root,'protocol.json')))});
write(join(root,'freeze.json'),JSON.stringify({at:new Date().toISOString(),protocolSha256:sha(read(join(root,'protocol.json'))),files},null,2));console.log(JSON.stringify({frozen:root,files:files.length,source:build.builds[0].sourceSha256,binary:build.builds[0].wasmSha256}));
