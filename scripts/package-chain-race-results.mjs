import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,extname,join,posix,resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';

const dir=resolve(process.argv[2]??'outputs/mcts-chain-race-v2');
const history=resolve('outputs/mcts-reply-ab-v1');
const staging=mkdtempSync(join(tmpdir(),'wc-chain-report-'));
const archive='task-results.zip', overview='overview.html', tempZip=join(dir,'.task-results-'+process.pid+'.zip');
const json=f=>JSON.parse(readFileSync(f,'utf8'));
const load=p=>json(join(dir,p));
const sum=row=>row.reduce((a,b)=>a+b,0);
const sha=b=>createHash('sha256').update(b).digest('hex');
const esc=text=>String(text??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const link=(path,label)=>'<a href="'+esc(path)+'">'+esc(label)+'</a>';
const grid=(head,rows)=>'<div class="scroll"><table><thead><tr>'+head.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const print=n=>n>0?'+'+n:String(n);
const packageFiles=new Map();

function saveMember(name,data) {
  assert.equal(name,posix.normalize(name));
  assert(!name.startsWith('/')&&!name.startsWith('../')&&!/[\r\n\\]/.test(name));
  assert(!packageFiles.has(name),'Duplicate '+name);
  if(name.endsWith('.json'))JSON.parse(data);
  if(name.endsWith('.wasm'))assert.equal(data.readUInt32LE(0),0x6d736100,'WASM '+name);
  const full=join(staging,name);
  mkdirSync(dirname(full),{recursive:true});
  writeFileSync(full,data);packageFiles.set(name,{file:name,bytes:data.length,sha256:sha(data)});
}
function copy(name,src=join(dir,name),checksum) {
  const data=readFileSync(src);
  if(checksum)assert.equal(sha(data),checksum,name);
  saveMember(name,data);
}
function folder(name) {
  for(const e of readdirSync(join(dir,name),{withFileTypes:true})) {
    if(e.name.startsWith('.'))continue;
    const file=posix.join(name,e.name);
    if(e.isDirectory())folder(file);
    else if(e.isFile()&&['.json','.html','.csv','.gz','.md'].includes(extname(file)))copy(file);
  }
}
function relativeLinks() {
  let count=0;
  for(const file of packageFiles.keys())if(file.endsWith('.html')) {
    for(const [,value] of readFileSync(join(staging,file),'utf8').matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)){
      const raw=value.replaceAll('&amp;','&').split(/[?#]/)[0];
      if(!raw||/^[a-z][\w+.-]*:/i.test(raw)||raw.startsWith('//'))continue;
      const destination=posix.normalize(posix.join(posix.dirname(file),decodeURIComponent(raw)));
      if(destination===archive)continue;
      assert(packageFiles.has(destination),file+' links to missing '+destination);count++;
    }
  }
  return count;
}
async function verifyReplays(regression,match) {
  const specs=new Map();
  function register(path,scores,winner) {
    assert(packageFiles.has(path),path);
    if(specs.has(path))assert.deepEqual(specs.get(path),{scores,winner});
    specs.set(path,{scores,winner});
  }
  for(const g of match.games){
    const raw=load('games/game-'+g.id+'.json');
    register(g.after.replayPath,raw.scores,raw.winner);
  }
  for(const g of regression.groups)for(const r of [...g.chosenResults,...g.originalResults])
    register('regression14/'+r.replay,r.scores,r.winner);
  for(const t of regression.routes)for(const r of t.targetResults)
    register('regression14/'+r.replay,r.scores,r.winner);
  const rules=await instantiateCore(readFileSync(join(staging,'rules.wasm')));
  let actions=0;
  for(const [file,expected] of specs) {
    const replay=json(join(staging,file));
    let state=newGame(replay.config);
    for(const a of replay.actions){state=rules.advance(state,a);actions++;}
    assert.equal(state.phase,'over',file);
    const scores=rules.scores(state),totals=scores.map(sum);
    assert.deepEqual(scores,expected.scores,file);
    assert.equal(totals[0]===totals[1]?state.order[0]:Number(totals[1]>totals[0]),expected.winner,file);
  }
  return {games:specs.size,actions};
}
function report(regression,match,validation,protocol) {
  const s=regression.stats,[old,now]=match.summaries;
  const roll=r=>r.scores.map(sum);
  for(const g of regression.groups)for(const r of [...g.chosenResults,...g.originalResults]){
    assert.deepEqual(roll(r),r.totals);
    assert(packageFiles.has('regression14/'+r.replay),r.replay);
  }
  for(const r of regression.routes)for(const z of r.targetResults){
    assert.deepEqual(roll(z),z.totals);
    assert(packageFiles.has('regression14/'+z.replay),z.replay);
  }
  let html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>完整行动链与配对终局比较</title><style>body{font:16px/1.65 system-ui,sans-serif;color:#203a33;max-width:82rem;margin:2em auto;padding:0 1rem 3rem}h1{font-size:2rem}h2{font-size:1.4rem;border-top:1px solid #c0d4ca;padding-top:1em}table{border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{border:1px solid #c4d2c9;padding:.3em .65em;text-align:left}th{background:#eaf3ec}.scroll{overflow:auto}a{color:#125f4d}p{max-width:78em}</style><h1>完整行动链与配对终局比较</h1>';
  html+='<p>'+link('regression14/index.html','14 条复测与分支重放')+'　'+link('index.html','10 局换座与逐动记录')+'　'+link(archive,'下载报告、计分与全部存档')+'</p>';
  html+='<p>把同一首动作下不同的后续选择扩成完整行动，揭开新牌或骰子后从公开局面继续搜索。已搜到的候选在同一随机情景中配对走到终局，按双方净分差进行比较。</p>';
  html+='<h2>已知 14 条走法</h2><p>来自 '+s.roots+' 个原局决策，每个局面由新搜索自由选择一次。双方每个完整行动的思考预算为 5 秒。原牌骰上的完整访问、估值排序和实际选择分别核对。</p>';
  html+=grid(['原问题','路线','连续搜到原末态','含同棋盘不同步数','估值高于历史实走','自由选中此路线或等效棋盘'],Object.entries(s.byPreviousCause).map(([n,r])=>[n,r.total,r.exactSeen,r.boardSeen,r.higher,r.picked]));
  html+='<p>'+s.strictSeen+' / '+s.targets+' 条在原牌骰上完整搜到；严格可直接比较的 '+s.rankComparable+' 条中，'+s.rankBetter+' 条估值高于原路。自由选择有 '+s.rootsPickingKnown+' / '+s.roots+' 个局面走到已知目标或等效棋盘。将自由选择交给原复盘的两席冻结引擎各续弈两次，'+s.rootsImproving+' 个局面的两次终局表现均优于历史实走复测，'+s.rootsWorse+' 个均较低。'+link('regression14/routes.csv','逐条访问与排序')+'　'+link('regression14/scores.csv','分支双方七项终分')+'</p>';
  html+='<h2>10 局换座</h2><p>用 '+validation.seeds.length+' 个种子各换座一次。每对使用相同首轮行动、牌序及各轮骰子，第二轮起对比两版。胜负按终局顺位打破平分。</p>';
  html+=grid(['版本','胜局','场均得分','第二、三轮行动','纯拿资源','人物推进主动作'],[now,old].map(s=>[s.name,s.wins,Number(s.meanScore).toFixed(1),s.searched.actions,s.searched.pure,s.searched.main]));
  html+='<p>逐局所列纯拿资源次数只含两版各自接手后的行动。终局七项为整局计分。</p>';
  const rows=[];
  for(const g of match.games)for(const [n,a] of [['新版',g.after],['上版',g.before]]) {
    assert.equal(a.scores.length,7);assert.equal(sum(a.scores),a.total);assert(packageFiles.has(a.replayPath));
    rows.push([g.id,g.seed,n,a.seat+1,...a.scores,a.total,a.win?'胜':'负',a.searchedPure]);
  }
  html+=grid(['局','种子','版本','座位',...protocol.components,'总分','胜负','纯拿资源'],rows);
  html+=grid(['种子','对局','换座平均净分（新版）'],match.pairs.map(p=>[p.seed,p.games.join('、'),print(p.meanMargin)]));
  html+='<p>'+link('scores.csv','十局双方七项 CSV')+'　'+link('replays/game-1.json','第 1 局重放')+'　'+link('index.html','全部十局重放')+'　'+link('match-verification.json','牌骰与整局重放核验')+'　'+link('mcts-build.json','构建指纹')+'</p></html>\n';
  return html;
}
try{
  const regression=load('regression14/summary.json'),match=load('summary.json');
  const checked=load('match-verification.json'),protocol=load('protocol.json'),meta=load('mcts-build.json');
  assert.equal(meta.experiment,'chain-race-v2');assert.equal(regression.stats.targets,14);assert.equal(regression.stats.roots,9);
  assert.equal(regression.build,meta.builds['macro-after'].wasmSha256);assert.equal(regression.rules,meta.rulesHash);
  const regCheck=load('regression14/validation.json');
  assert(regCheck.verified&&regCheck.versions.search===regression.build&&regCheck.versions.rules===meta.rulesHash);
  assert.deepEqual(checked.controllerHashes,Object.fromEntries(Object.entries(meta.builds).map(([n,v])=>[n,v.wasmSha256])));
  assert.deepEqual(checked.controllerHashes,protocol.hashes);assert.equal(checked.rulesHash,meta.rulesHash);
  assert.equal(checked.games,10);assert.equal(checked.swappedPairs,5);assert.equal(match.games.length,10);
  assert.equal(protocol.completeDieBudgetMs,5000);assert.equal(protocol.components.length,7);
  assert(checked.environments.every(x=>x.deckOrderEqual&&x.diceEqualEveryRound));
  assert(match.pairs.every(x=>x.sameOpeningLine&&x.sameRound2Start));
  for(const name of ['index.html','scores.csv','moves.csv','pairs.csv','summary.json','protocol.json','match-verification.json',
    'resource-audit.json','mcts-build.json','ten-game-report.zip'])copy(name);
  for(const name of ['regression14','games','replays','opening-prefixes'])folder(name);
  for(const [stem,signature] of Object.entries(meta.builds)){
    copy(stem+'.wasm',undefined,signature.wasmSha256);copy(stem+'.cpp',undefined,signature.sourceSha256);
  }
  copy('rules.wasm',undefined,meta.rulesHash);
  copy('build/native/white_castle.cpp',resolve('native/white_castle.cpp'),meta.rulesSourceSha256);
  for(const [name,digest] of Object.entries(meta.headers))copy('build/scripts/'+name,resolve('scripts',name),digest);
  for(const name of ['build-mcts-chain-race.mjs','test-chain-race-regression.mjs','package-chain-race-results.mjs',
    'run-resource-search-ab.mjs','report-mcts-reuse-ab.mjs'])copy('build/scripts/'+name,resolve('scripts',name));
  const previous=json(join(history,'mcts-build.json'));
  copy('historical-controllers/mcts-build.json',join(history,'mcts-build.json'));
  // The regression's seat controllers predate this head-to-head opponent.
  for(const stem of ['macro-before','macro-after']){
    copy('historical-controllers/'+stem+'.wasm',join(history,stem+'.wasm'),previous.builds[stem].wasmSha256);
    copy('historical-controllers/'+stem+'.cpp',join(history,stem+'.cpp'),previous.builds[stem].sourceSha256);
  }
  const html=report(regression,match,checked,protocol);
  saveMember(overview,Buffer.from(html));const links=relativeLinks();
  const replayCheck=await verifyReplays(regression,match);
  const contents={entry:overview,games:match.games.length,positions:regression.stats.roots,targets:regression.stats.targets,replayCheck,
    validRelativeLinks:links,files:[...packageFiles.values()].sort((a,b)=>a.file.localeCompare(b.file,'en'))};
  saveMember('bundle-manifest.json',Buffer.from(JSON.stringify(contents,null,2)+'\n'));
  const names=[...packageFiles.keys()].sort();
  execFileSync('zip',['-q','-X',tempZip,'-@'],{cwd:staging,input:names.join('\n')+'\n'});
  execFileSync('unzip',['-tq',tempZip]);
  const actual=execFileSync('unzip',['-Z1',tempZip],{encoding:'utf8',maxBuffer:2**24}).trimEnd().split('\n').sort();
  assert.deepEqual(actual,names);
  const fromZip=JSON.parse(execFileSync('unzip',['-p',tempZip,'bundle-manifest.json'],{maxBuffer:2**24}));
  assert.deepEqual(fromZip,contents);
  for(const name of [overview,'bundle-manifest.json']){
    const dest=join(dir,name),tmp=dest+'.'+process.pid+'.tmp';
    copyFileSync(join(staging,name),tmp);renameSync(tmp,dest);
  }
  renameSync(tempZip,join(dir,archive));
  console.log(JSON.stringify({archive:join(dir,archive),entry:join(dir,overview),members:names.length,validRelativeLinks:links,
    replayCheck,crc:'ok'}));
} finally {
  if(existsSync(tempZip))rmSync(tempZip);
  rmSync(staging,{recursive:true,force:true});
}
