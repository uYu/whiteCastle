import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {createGzip} from 'node:zlib';
import {loadReviewContinuation} from './mcts-resource-future.mjs';

const out=resolve(process.argv[2]??'outputs/mcts-resource-review-20261121');
const caseIds=['7-39','7-45','4-78','6-109','8-73','10-204'];
const screenDir=join(out,'screen'), replayDir=join(screenDir,'replays');
mkdirSync(replayDir,{recursive:true});
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const write=(path,data)=>{const tmp=path+'.tmp';writeFileSync(tmp,JSON.stringify(data)+'\n');renameSync(tmp,path);};
const widths={screen:{width:16,work:2200},robust:{width:48,work:12000}};
function included(id) {
  const file=join(out,'screen-include','case-'+id+'.json');
  return existsSync(file)?read(file):[];
}

async function screen(id,secondPass=false) {
  const config=read(join(out,'alternatives','case-'+id+'.json'));
  const root=read(join(out,'alternatives','root-'+id+'.json'));
  assert.equal(root.actor,config.seat);
  const archive=resolve('outputs/mcts-reuse-ab-20261121');
  const original=read(join(archive,'replays','game-'+config.game+'.json'));
  const originalScores=read(join(archive,'games','game-'+config.game+'.json')).scores;
  const run=await loadReviewContinuation(out);
  const recorded=run(root,original.actions.slice(config.firstStep));
  assert.deepEqual(recorded.scores,originalScores);
  const sameRolls=f=>f.rolls.map(({round,faces,rng})=>[round,faces,rng]);
  const expectedDice=sameRolls(recorded);
  const expectedDecks=root.decks.map(xs=>xs.map(c=>c.id));
  function checkWorld(result) {
    assert.deepEqual(sameRolls(result),expectedDice);
    assert.equal(result.endRng,recorded.endRng);
    const drawn=[[],[]];
    for(const d of result.draws)drawn[d.tier].push(d.card);
    for(let t=0;t<2;t++) {
      assert.equal(drawn[t].length,expectedDecks[t].length-result.remainingDecks[t]);
      assert.deepEqual(drawn[t],expectedDecks[t].slice(0,drawn[t].length));
    }
  }
  const mode=secondPass?widths.robust:widths.screen;
  const stem='case-'+id+(secondPass?'-wide':'');
  const actual=run(root,config.actual,mode);
  checkWorld(actual);
  const resultDir=secondPass?join(screenDir,'expanded'):screenDir;
  mkdirSync(resultDir,{recursive:true});
  const output=join(resultDir,'case-'+id+'.json');
  const replayFile=join(replayDir,stem+'.ndjson.gz');
  const gzip=createGzip({level:3}),writing=pipeline(gzip,createWriteStream(replayFile+'.tmp'));
  const rows=[];
  for(const [index,candidate] of config.candidates.entries()) {
    assert.equal(candidate.id,index);
    const result=run(root,candidate.path,mode);
    checkWorld(result);
    rows.push({index,margin:result.margin,scores:result.scores,winner:result.winner});
    if(!gzip.write(JSON.stringify({index,actions:result.actions})+'\n'))await once(gzip,'drain');
  }
  gzip.end();await writing;renameSync(replayFile+'.tmp',replayFile);
  assert.deepEqual(rows[config.actualEndpoint].scores,actual.scores);
  const summary={case:'case-'+id,seat:root.actor,seed:config.seed,policy:mode,
    actual,rows,faces:expectedDice,replayFile:(secondPass?'../':'')+'replays/'+stem+'.ndjson.gz'};
  write(output,summary);
  console.log('screened',stem,rows.length);
  if(secondPass)return;
  const ranked=[...rows].sort((a,b)=>b.margin-a.margin||a.index-b.index);
  const ids=new Set(ranked.slice(0,16).map(r=>r.index));
  for(const i of included(id))ids.add(i);
  const firstActions=new Set();
  for(const r of ranked) {
    const first=config.candidates[r.index].firstIndex;
    if(!firstActions.has(first)){firstActions.add(first);ids.add(r.index);}
  }
  // Include an independent second continuation for the archived choice and
  // one representative of every distinct first action in the endpoint set.
  ids.add(config.actualEndpoint);
  summary.robustPolicy=widths.robust;
  summary.robustActual=run(root,config.actual,widths.robust);
  checkWorld(summary.robustActual);
  summary.robust=[];
  for(const index of ids) {
    const r=run(root,config.candidates[index].path,widths.robust);
    checkWorld(r);
    summary.robust.push({index,...r});
  }
  assert.deepEqual(summary.robust.find(r=>r.index===config.actualEndpoint).scores,summary.robustActual.scores);
  write(output,summary);
  console.log('shortlist',id,summary.robust.length);
}
async function addEvidenceCandidates(id) {
  const output=join(screenDir,'case-'+id+'.json');
  const summary=read(output),selected=new Set(summary.robust.map(x=>x.index));
  const extra=included(id).filter(i=>!selected.has(i));
  if(!extra.length)return;
  const config=read(join(out,'alternatives','case-'+id+'.json'));
  const root=read(join(out,'alternatives','root-'+id+'.json'));
  const run=await loadReviewContinuation(out);
  for(const index of extra){
    const r=run(root,config.candidates[index].path,widths.robust);
    assert.deepEqual(r.rolls.map(x=>[x.round,x.faces,x.rng]),summary.faces);
    assert.equal(r.endRng,summary.actual.endRng);
    for(let tier=0;tier<2;tier++){
      const cards=r.draws.filter(x=>x.tier===tier).map(x=>x.card);
      assert.deepEqual(cards,root.decks[tier].slice(0,cards.length).map(c=>c.id));
    }
    summary.robust.push({index,...r});
  }
  write(output,summary);
}
if(process.argv[3]==='--include') {
  for(const id of process.argv.slice(4))await addEvidenceCandidates(id);
} else if(process.argv[3]==='--wide') {
  for(const id of process.argv.slice(4))await screen(id,true);
} else if(process.argv[3])await screen(process.argv[3]);
else{
  const pending=[...caseIds];
  async function lane(){
    while(pending.length) {
      const id=pending.shift();
      const child=spawn(process.execPath,[fileURLToPath(import.meta.url),out,id],{stdio:'inherit'});
      const [code]=await once(child,'exit');
      assert.equal(code,0,id);
    }
  }
  await Promise.all(Array.from({length:4},lane));
}
