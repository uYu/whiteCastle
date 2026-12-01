// Preserve every completed game from the interrupted boundary-check attempt.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const root=resolve('outputs/uct-policy-rollout-preflight-20261107');
const sha=x=>createHash('sha256').update(x).digest('hex');
const frozen=JSON.parse(readFileSync(resolve(root,'executor-manifest.json')));
for(const [file,hash]of Object.entries(frozen.files))assert.equal(sha(readFileSync(resolve(root,file))),hash,file);
const {instantiateCore}=await import(pathToFileURL(resolve(root,'executor/src/game/wasm/bridge.ts')).href);
const {newGame}=await import(pathToFileURL(resolve(root,'executor/src/game/engine.ts')).href);
const core=await instantiateCore(readFileSync(resolve(root,'frozen/strongest-legacy.wasm')));
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'],rows=[],partial=[];
let transitions=0;
for(const arm of ['uniform-control','policy-rollout']){
 const dir=resolve(root,arm,'games');if(!existsSync(dir))continue;
 for(const file of readdirSync(dir).filter(f=>/^game-\d+\.json$/.test(f)).sort()){
  const result=JSON.parse(readFileSync(resolve(dir,file))),saveBytes=readFileSync(resolve(dir,result.replay));
  assert.equal(sha(saveBytes),result.replaySha256);const save=JSON.parse(saveBytes);
  let state=newGame(save.config);
  for(const action of save.actions){state=core.advance(state,action);transitions++;}
  assert.equal(state.phase,'over');const score7=core.scores(state);
  assert.deepEqual(score7.map(row=>Object.fromEntries(labels.map((label,i)=>[label,row[i]]))),result.breakdown);
  rows.push({arm,...result});
 }
 for(const file of readdirSync(dir).filter(f=>f.endsWith('.partial.replay.json'))){
  const stem=file.replace('.partial.replay.json','');if(!existsSync(resolve(dir,stem+'.json')))partial.push(`${arm}/games/${file}`);
 }
}
const table=g=>`<h2>${g.arm} · 第 ${g.index} 局 · 种子 ${g.seed} · UCT 座位 ${g.candidateSeat}</h2><table><tr><th>控制器</th>${labels.map(x=>`<th>${x}</th>`).join('')}<th>总分</th></tr>${[g.candidateSeat,1-g.candidateSeat].map(p=>`<tr><td>${p===g.candidateSeat?'UCT':'旧最强1041'}</td>${labels.map(l=>`<td>${g.breakdown[p][l]}</td>`).join('')}<td>${g.scores[p]}</td></tr>`).join('')}</table><p><a href="${g.arm}/games/${g.replay}">完整存档</a> · <a href="${g.arm}/games/${g.data}">搜索记录</a></p>`;
writeFileSync(resolve(root,'index.html'),`<!doctype html><meta charset="utf-8"><title>已中止的 rollout 边界检查</title><style>body{font:15px/1.7 system-ui;max-width:1150px;margin:40px auto;padding:20px;background:#111827;color:#eee}td,th{padding:10px;border:1px solid #475569}table{border-collapse:collapse}a{color:#5eead4}</style><h1>已中止的 rollout 边界检查</h1><p>发现起始奖励前缀可能跨入第一次骰子行动，已中止并修正。这里保留中止前全部 ${rows.length} 局完整对局的双方七项得分和存档；不计入修正后的正式实验。另有 ${partial.length} 个未完成尝试，提供最后完整行动边界的部分重放。</p>${rows.map(table).join('')}<h2>未完成尝试</h2>${partial.map(path=>`<p><a href="${path}">${path}</a></p>`).join('')}`);
writeFileSync(resolve(root,'verification-partial.json'),JSON.stringify({status:'interrupted-completed-games-replayed',completedGames:rows.length,transitions,
 partialReplays:partial,reason:'Setup reward prefix could cross into first dice action; excluded from corrected experiment',results:rows},null,2)+'\n');
console.log(JSON.stringify({completedGames:rows.length,transitions,partialReplays:partial.length}));
