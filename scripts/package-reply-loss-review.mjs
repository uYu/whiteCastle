import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,extname,join,posix,resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';

const project=resolve('.');
const out=join(project,'outputs/mcts-reply-loss-review-v1');
const original=join(project,'outputs/mcts-reply-ab-v1');
const policy=join(project,'outputs/mcts-resource-review-20261121');
const filename='seven-loss-review.zip';
const preflight=process.argv.includes('--preflight');
const stage=mkdtempSync(join(tmpdir(),'wc-seven-loss-'));
const tempZip=preflight?join(stage,'preflight.zip'):join(out,'.seven-loss-review-'+process.pid+'.zip');
const readJson=f=>JSON.parse(readFileSync(f,'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const evidenceFolders=['confirmations','ledger','replays','screen','selections','tree','visited'];
const documents=['index.html','score-details.csv','comparison.csv','validation.json','review.json'];
const files=new Map();

function store(src,name,expected) {
  assert(name===posix.normalize(name)&&!name.startsWith('/')&&!name.startsWith('../')&&!/[\r\n\\]/.test(name),'Invalid archive entry '+name);
  assert(!files.has(name),'Duplicate '+name);
  const data=readFileSync(src),sha256=sha(data);
  if(expected)assert.equal(sha256,expected,src);
  if(name.endsWith('.json'))JSON.parse(data);
  if(name.endsWith('.gz'))gunzipSync(data);
  if(name.endsWith('.wasm'))assert.equal(data.readUInt32LE(0),0x6d736100,src);
  mkdirSync(dirname(join(stage,name)),{recursive:true});
  copyFileSync(src,join(stage,name));
  assert.equal(sha(readFileSync(join(stage,name))),sha256,'Source changed during packaging '+src);
  files.set(name,{file:name,bytes:data.length,sha256});
}
function evidence(dirName) {
  for(const e of readdirSync(join(out,dirName),{withFileTypes:true})) {
    const name=posix.join(dirName,e.name);
    if(e.name.startsWith('.'))continue;
    if(e.isDirectory())evidence(name);
    else if(e.isFile()&&['.json','.csv','.html','.gz','.wasm','.cpp','.hpp','.txt','.md'].includes(extname(name)))
      store(join(out,name),name);
  }
}
function htmlLinks() {
  let count=0;
  for(const name of files.keys())if(name.endsWith('.html')) {
    const html=readFileSync(join(stage,name),'utf8');
    for(const [,href] of html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)){
      const raw=href.replaceAll('&amp;','&').split(/[?#]/,1)[0];
      if(!raw||/^[a-z][\w+.-]*:/i.test(raw)||raw.startsWith('//'))continue;
      const target=posix.normalize(posix.join(posix.dirname(name),decodeURIComponent(raw)));
      // The download link is valid in the original output folder. A ZIP
      // cannot recursively contain itself; all evidence links must resolve.
      if(target===filename)continue;
      if(preflight&&documents.includes(target)&&!files.has(target))continue;
      assert(files.has(target),'Missing relative link '+name+' → '+href);
      count++;
    }
  }
  return count;
}

try {
  const missing=documents.filter(n=>!existsSync(join(out,n)));
  if(!preflight)assert(!missing.length,'Generate the final report and validation first: '+missing.join(', '));
  for(const e of readdirSync(out,{withFileTypes:true})){
    if(e.isFile()&&!e.name.startsWith('.')&&!e.name.endsWith('.partial.json')&&['.json','.csv','.html','.gz'].includes(extname(e.name)))store(join(out,e.name),e.name);
  }
  for(const dir of evidenceFolders)evidence(dir);

  const meta=readJson(join(original,'mcts-build.json'));
  store(join(original,'rules.wasm'),'inputs/rules.wasm',meta.rulesHash);
  for(const [stem,definition] of Object.entries(meta.builds)){
    for(const [ext,k] of [['wasm','wasmSha256'],['cpp','sourceSha256']])
      store(join(original,stem+'.'+ext),'inputs/'+stem+'.'+ext,definition[k]);
  }
  for(const name of ['protocol.json','mcts-build.json','summary.json','match-verification.json','scores.csv','pairs.csv'])
    store(join(original,name),'inputs/'+name);
  for(const f of readdirSync(join(original,'opening-prefixes')))
    if(f.endsWith('.json'))store(join(original,'opening-prefixes',f),'inputs/opening-prefixes/'+f);
  const fixed=readJson(join(policy,'continuation-build.json'));
  assert.equal(fixed.ruleSourceSha256,meta.rulesSourceSha256);
  store(join(policy,'continuation.wasm'),'inputs/continuation/continuation.wasm',fixed.wasmSha256);
  store(join(policy,'continuation.cpp'),'inputs/continuation/continuation.cpp',fixed.sourceSha256);
  store(join(policy,'continuation-build.json'),'inputs/continuation/continuation-build.json');
  store(join(project,'native/white_castle.cpp'),'inputs/native/white_castle.cpp',meta.rulesSourceSha256);
  const games=readJson(join(original,'summary.json')).games.filter(g=>!g.after.win).map(g=>g.id);
  assert.deepEqual(games,[1,5,6,7,8,9,10]);
  for(const id of games){
    const game='games/game-'+id+'.json';
    store(join(original,game),'inputs/'+game);
    const r=readJson(join(original,game));
    store(join(original,r.replayPath),'inputs/'+r.replayPath,files.get('ledger/replays/game-'+id+'.json')?.sha256);
    assert(files.has('ledger/game-'+id+'.json'));
    assert(r.decisions.length>0&&r.winner!==r.candidateSeat);
  }
  const recs=[...files.keys()].filter(name=>name.startsWith('confirmations/')&&name.endsWith('.json'));
  for(const f of recs){
    const rec=readJson(join(stage,f));
    assert(files.has(rec.replay),'Missing replay '+f);assert.equal(files.get(rec.replay).sha256,rec.sha256);
    assert.equal(rec.scores.length,2);assert(rec.scores.every(row=>row.length===7));
  }
  const trees=readJson(join(stage,'tree/evidence-summary.json'));
  assert(trees.verified&&trees.dieRoots===42&&trees.extraSearches===14&&trees.roundEndSearches===4);
  for(const t of trees.results)assert(files.has('tree/'+t.name+'.json'));
  if(!preflight){
    const v=readJson(join(stage,'validation.json'));assert(v.complete&&!v.partial);
    const report=readJson(join(stage,'review.json'));
    assert.equal(recs.length,v.confirmedReplays);assert.equal(recs.length,report.stats.replays);
    assert.equal(v.alternatives,report.stats.tested);assert.equal(v.originalGames,games.length);
  }
  const links=htmlLinks();
  const inventory={formatVersion:1,games,formalBranchReplays:recs.length,relativeEvidenceLinks:links,
    reference:{match:'inputs/protocol.json',searchBuild:'inputs/mcts-build.json',deterministicScreenBuild:'inputs/continuation/continuation-build.json',
      sevenOriginalDecisions:'inputs/games/',sevenOriginalReplays:'inputs/replays/'},
    files:[...files.values()].sort((a,b)=>a.file.localeCompare(b.file,'en'))};
  writeFileSync(join(stage,'package-contents.json'),JSON.stringify(inventory,null,2)+'\n');
  const names=[...files.keys(),'package-contents.json'].sort();
  execFileSync('zip',['-q','-X',tempZip,'-@'],{cwd:stage,input:names.join('\n')+'\n'});
  execFileSync('unzip',['-tq',tempZip]);
  const actual=execFileSync('unzip',['-Z1',tempZip],{encoding:'utf8',maxBuffer:8*1024*1024}).trimEnd().split('\n').sort();
  assert.deepEqual(actual,names,'ZIP central directory mismatch');
  const inventoryFromZip=JSON.parse(execFileSync('unzip',['-p',tempZip,'package-contents.json'],{maxBuffer:16*1024*1024}));
  assert.deepEqual(inventoryFromZip,inventory);
  if(!preflight)renameSync(tempZip,join(out,filename));
  console.log(JSON.stringify({mode:preflight?'preflight':'published',file:preflight?null:join(out,filename),entries:names.length,
    originalGames:games.length,verifiedBranchReplays:recs.length,relativeLinks:links,missingFinalDocuments:missing,crc:'ok'}));
} finally {
  if(existsSync(tempZip))rmSync(tempZip);
  rmSync(stage,{recursive:true,force:true});
}
