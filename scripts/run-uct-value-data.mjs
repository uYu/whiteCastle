import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,copyFileSync,openSync,closeSync,readdirSync} from 'node:fs';
import {resolve,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {gunzipSync} from 'node:zlib';
const root=resolve(process.argv[2]??'outputs/uct-value-offline-20261107'),sha=x=>createHash('sha256').update(x).digest('hex');
// Refresh the final tested extractor before freezing any execution files.
copyFileSync('scripts/extract-uct-value-offline.mjs',resolve(root,'executor/scripts/extract-uct-value-offline.mjs'));
const files={};function walk(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){
 const path=resolve(dir,entry.name);if(entry.isDirectory())walk(path);else files[relative(root,path)]=sha(readFileSync(path));
}}
for(const dir of ['executor','extract-core','frozen'])walk(resolve(root,dir));
for(const file of ['data-plan.json','experiment-protocol.json'])files[file]=sha(readFileSync(resolve(root,file)));
writeFileSync(resolve(root,'extraction-runtime-manifest.json'),JSON.stringify({files},null,2)+'\n');
const jobs=Array.from({length:4},(_,worker)=>new Promise((done,reject)=>{
 const log=openSync(resolve(root,`extract-worker-${worker}.log`),'a');
 const child=spawn(process.execPath,['--experimental-strip-types',resolve(root,'executor/scripts/extract-uct-value-offline.mjs'),root,String(worker),'4'],{stdio:['ignore',log,log]});closeSync(log);
 child.on('error',reject);child.on('exit',code=>{console.log(JSON.stringify({worker,code}));done(code);});
}));
assert.ok((await Promise.all(jobs)).every(code=>code===0),'An extraction worker failed');
const games=Array.from({length:4},(_,worker)=>JSON.parse(readFileSync(resolve(root,`extracted-worker-${worker}.json`))).games).flat().sort((a,b)=>a.index-b.index);
const plan=JSON.parse(readFileSync(resolve(root,'data-plan.json')));assert.equal(games.length,plan.records.length);
for(const [i,game]of games.entries()){
 const source=plan.records[i];assert.equal(game.index,i);assert.equal(game.id,source.id);assert.equal(game.seed,source.seed);assert.equal(game.split,source.split);
 const dataBytes=readFileSync(resolve(root,game.data));assert.equal(sha(dataBytes),game.dataSha256);
 assert.equal(sha(readFileSync(resolve(root,game.replay))),game.replaySha256);
 const data=JSON.parse(gunzipSync(dataBytes));assert.equal(data.states.length,game.states);assert.deepEqual(data.target,source.score7);
 assert.equal(data.states.filter(s=>s.stage==='dice').length,18);assert.ok(data.states.every(s=>s.phase!=='over'));
}
for(const [file,hash]of Object.entries(files))assert.equal(sha(readFileSync(resolve(root,file))),hash,file);
const counts=Object.fromEntries(['train','validation','selfplay-test','strong-test'].map(split=>{
 const rows=games.filter(g=>g.split===split);return [split,{games:rows.length,seeds:new Set(rows.map(g=>g.seed)).size,states:rows.reduce((n,g)=>n+g.states,0)}];
}));
writeFileSync(resolve(root,'dataset-manifest.json'),JSON.stringify({schemaVersion:1,protocolSha256:plan.protocolSha256,counts,
 cppTransitions:games.reduce((n,g)=>n+g.transitions,0),games},null,2)+'\n');
console.log(JSON.stringify({counts,cppTransitions:games.reduce((n,g)=>n+g.transitions,0)},null,2));
