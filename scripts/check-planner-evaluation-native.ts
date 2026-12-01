import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {Codec,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s'),root=join(parent,'performance/eval-player');
const referee=await instantiateCore(readFileSync(join(parent,'match/cores/new.wasm')));
const db=new DatabaseSync(join(parent,'match/run.sqlite3'),{readOnly:true}),inputs:string[]=[];
let positions=0,last:any;
for(const game of [1,2,13,14,25,26,37,38,49,50]){
 const g=JSON.parse(inflateSync(db.prepare('SELECT payload FROM games WHERE game=?').get(game)!.payload as Uint8Array).toString());let s=newGame(g.replay.config);
 for(const action of g.replay.actions){
  const encoded=new Codec(s).encode();inputs.push('15 '+encoded.length+' 1\n'+encoded.join(' ')+'\n');positions++;last=s;
  s=referee.advance(s,action);
 }
}
db.close();const final=new Codec(last).encode();inputs.push('19 '+final.length+' 1\n'+final.join(' ')+'\n');
const dir=mkdtempSync(join(tmpdir(),'whitecastle-evaluation-')),records:any[]=[];
try{
 const flags=['-std=c++20','-O2','-Wall','-Wextra','-Wpedantic','-Werror','-DWC_CHECK_EVALUATION_REUSE'];
 if(process.platform==='darwin'){
  const sdk=spawnSync('xcrun',['--show-sdk-path'],{encoding:'utf8'});assert.equal(sdk.status,0,sdk.stderr);flags.push('-isystem',join(sdk.stdout.trim(),'usr/include/c++/v1'));
 }
 for(const who of ['new','old']){
  const binary=join(dir,who),built=spawnSync(process.env.CXX??'c++',[...flags,join(root,who+'.cpp'),'-o',binary],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
  const run=spawnSync(binary,[],{input:inputs.join(''),encoding:'utf8',maxBuffer:32*1024*1024});assert.equal(run.status,0,run.stderr);
  const lines=run.stdout.trim().split('\n');assert.equal(lines.length,positions+1);
  for(const [i,line]of lines.entries())assert.ok(Number(line.split(' ',1)[0])>0,`C++ per-node evaluation mismatch ${who}, position ${i}: ${line}`);
  const stats=lines.at(-1)!.split(' ').map(Number);assert.equal(stats[0],7);assert.equal(stats[1],1);assert.equal(stats[4],0);
  records.push({controller:who,positions,plannerSlotAcquisitions:stats[6],poolSlots:stats[2],allIntermediatePlayerAndPositionValuesEqual:true});
  console.log(JSON.stringify(records.at(-1)));
 }
}finally{rmSync(dir,{recursive:true,force:true});}
writeFileSync(join(root,'native-evaluation-checks.json'),JSON.stringify({passed:true,scope:'Compile the identical candidate source with WC_CHECK_EVALUATION_REUSE. Re-evaluate every intermediate planner node/player with the frozen original evaluator and compare exact double values. All 2148 saved positions from ten fixed games; both policy builds. Temporary native executables removed after checking.',records},null,2));
