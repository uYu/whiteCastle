// Replay the 15 previously identified stock-only positions with the frozen
// original triple and chain builds, allowing a single real 5 s die per probe.
// The reference alternative goes to the reporter only, never to choose().
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { newGame } from '../../src/game/engine.ts';
import { decodeAction, encodeAction, instantiateCore, Reader } from '../../src/game/wasm/bridge.ts';
import { formatAction } from '../../src/game/action-labels.ts';

const original = resolve('outputs/stock-chain-vs-5647a6f-5s-100-v1');
const archive = resolve('outputs/robust-vs-5647a6f-5s-100-v1');
const load = (...p) => JSON.parse(readFileSync(join(...p)));
const sha = data => createHash('sha256').update(data).digest('hex');
function save(file, data) {
  writeFileSync(file + '.tmp', typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
  renameSync(file + '.tmp', file);
}
const baselineHash = '898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4';
const originalHash = '92e8eb6573d754ae7cada48ffa1e4caac4c697613051ab3e210ac01c8921b7f8';
const fields = ['trainingBatches','deepBatches','thirdBranches','validationBatches',
  'alternateBatches','changedByValidation','knownContinuations','validatedRoots'];
const extra = ['extraChains','reconsidered','rescueBatches','rescued','validationCuts','finalActive','rescuedWin','chainWin'];
const resources = ['food','iron','pearl','coin','seal'];
const sum = xs => xs.reduce((n,x) => n+x,0);
function verifiedBytes(dir, role) {
  const build = load(dir, 'long-build.json');
  assert.equal(build.triple,true);
  assert.equal(build.builds.before.wasmSha256,baselineHash);
  assert.deepEqual(build.budgets,{before:5000,after:5000});
  assert.deepEqual(build.difficulties,{before:'normal',after:'normal'});
  const bytes=readFileSync(join(dir,role+'.wasm'));
  assert.equal(sha(bytes),build.builds[role].wasmSha256);
  assert.equal(sha(readFileSync(join(dir,role+'.cpp'))),build.builds[role].sourceSha256);
  if(dir===original)assert.equal(build.builds.after.wasmSha256,originalHash);
  else if(dir!==archive)assert(build.chain&&!build.robust&&!build.contrast);
  return bytes;
}
const referee = await instantiateCore(verifiedBytes(archive,'before'));
function checked(s,action) {
  assert(referee.actions(s).some(a=>equal(a,action)));
  return referee.advance(s,action);
}
function fixture(id,ply) {
  const game = load(archive,'games','game-'+id+'.json');
  const replay = load(archive,game.replayPath);
  const m = game.moves.filter(x=>x.seat===game.candidateSeat)[ply-1];
  assert(m.resource && !m.main);
  let s = newGame(replay.config);
  assert.equal(s.config.difficulty,'normal');
  for(const a of replay.actions.slice(0,m.firstStep))s=checked(s,a);
  assert.equal(s.phase,'turn');
  assert.equal(s.steps,m.firstStep);
  assert.equal(s.actor,game.candidateSeat);
  return {s,m,game,replay};
}
function sameTurn(start,s) {
  return s.round===start.round && s.turn===start.turn && !['over','round'].includes(s.phase);
}
// Descriptive labels follow the match ledger. Only C++ generates the states.
function personnel(p) {
  return [p.courtiers.length,sum(p.courtiers.map(c=>c.floor)),p.warriors.length,p.gardeners.length];
}
function classify(start,end,gain) {
  const seat=start.actor, p=start.players[seat], q=end.players[seat];
  const main=personnel(q).some((v,i)=>v>personnel(p)[i]);
  const other=q.point>p.point || q.influence>p.influence || q.lanterns.length>p.lanterns.length ||
    q.card.id!==p.card.id || !equal(start.daimyo.taken,end.daimyo.taken);
  return {main,other,pure:gain&&!main&&!other};
}
function readPool(fn) {
  const pool=[];
  for(let i=0;i<4096;++i) {
    const stage=fn(i,-1);
    if(stage===-1)return pool;
    assert(stage>=0 && stage<=4);
    const path=[];
    for(let j=0;j<2000;++j) {
      const n=fn(i,j);
      if(j%5===0 && n===-1)break;
      path.push(n);
    }
    assert(path.length>0 && path.length<2000 && path.length%5===0);
    pool.push({stage,path});
  }
  assert.fail('Unterminated candidate pool');
}
async function probe(dir,id,ply) {
  const chain=load(dir,"long-build.json").chain===true;
  const bytes=verifiedBytes(dir,'after');
  const ai=await instantiateCore(bytes);
  const {s:start}=fixture(id,ply);
  const calls=[];
  let s=structuredClone(start),ms=0,wall=0,hits=0,replans=0,pool;
  while(sameTurn(start,s)) {
    assert.equal(s.actor,start.actor);
    assert(calls.length<150);
    const now=performance.now();
    const call=ai.choose(s);
    wall+=performance.now()-now;
    const {action,diagnostics:d}=call;
    assert(d.remainingMs<=5000 && d.allowanceMs<=d.remainingMs && d.allowanceMs>=0);
    if(!calls.length) {
      d.triple=Object.fromEntries([...fields,...(chain?extra:[])].map((k,i)=>[k,ai.exports.triple_stat(i)]));
      for(const v of Object.values(d.triple))assert(Number.isSafeInteger(v)&&v>=0);
      if(chain) {
        pool=readPool(ai.exports.chain_path);
        assert.equal(pool.length,d.candidates);
        assert.equal(pool.filter(p=>p.stage===4).length,1);
        if(d.triple.validationBatches) {
          assert.equal(pool.filter(p=>p.stage>=3).length,d.triple.validatedRoots);
          assert.equal(d.triple.finalActive+d.triple.validationCuts,d.triple.validatedRoots);
        }
        assert(d.triple.rescued<=d.triple.reconsidered);
      }
      assert.equal(d.remainingMs,5000);
      assert.equal(d.allowanceMs,4400);
      assert.equal(d.comparedRoots,d.legalActions);
      assert.equal(d.linkedWorlds,d.triple.trainingBatches+d.triple.validationBatches);
      assert((chain?[0,2,3,4]:[0,2]).includes(d.triple.validatedRoots));
    } else if(d.cacheHit) {
      ++hits;
      assert.equal(d.allowanceMs,0);
      assert.equal(call.nodes,0);
    } else if(d.allowanceMs>0) {
      ++replans;
      assert(d.remainingMs<5000 && d.remainingMs+ms<=5002,'A continuation restarted the budget');
    }
    calls.push(call);
    ms+=call.elapsedMs;
    const next=checked(s,action);
    assert.deepEqual(ai.advance(s,action),next);
    s=next;
  }
  assert.equal(calls.filter(x=>x.action.type==='place').length,1);
  assert(ms<=5002,'Complete die exceeded the shared budget, including 2 ms timer tolerance');
  assert.deepEqual(ai.scores(s),referee.scores(s));
  return {id,ply,startSha256:sha(JSON.stringify(start)),wasmSha256:sha(bytes),calls,ms,wall,hits,replans,pool,scores:referee.scores(s)};
}
async function measure(dir,positions) {
  const n=5;
  const batches=Array.from({length:n},(_,i)=>positions.filter((_,j)=>j%n===i));
  const rows=[];
  await Promise.all(batches.map(batch=>new Promise((ok,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{dir,batch}});
    worker.on('message',row=>rows.push(row));
    worker.once('error',reject);
    worker.once('exit',code=>code===0?ok():reject(Error('Worker exit '+code)));
  })));
  assert.equal(rows.length,positions.length);
  rows.sort((a,b)=>a.id-b.id||a.ply-b.ply);
  return rows;
}

if(!isMainThread) {
  for(const {id,ply} of workerData.batch)parentPort.postMessage(await probe(workerData.dir,id,ply));
} else {
  const selected=load(archive,'plan-audit','alternative.json').filter(a=>a.delta>0 && a.deltaAlt>0);
  const positions=selected.map(({id,ply})=>({id,ply}));
  assert.equal(positions.length,15);
  assert.equal(new Set(positions.map(x=>x.id)).size,15);
  const [arg,cache]=process.argv.slice(2);
  assert(arg,'Usage: node --experimental-strip-types scripts/check-linked-chain.mjs BUILD [ORIGINAL_CACHE] or --original CACHE');
  if(arg==='--original') {
    assert(cache);
    mkdirSync(cache,{recursive:true});
    const rows=await measure(original,positions);
    save(join(cache,'original.json'),rows);
    console.log('Original validated',rows.length,'max ms',Math.max(...rows.map(x=>x.ms)));
  } else {
    await run(resolve(arg),cache,selected,positions);
  }
}

function decode(flat) {
  assert.equal(flat.length%5,0);
  const r=new Reader(Float64Array.from(flat));
  return Array.from({length:flat.length/5},()=>decodeAction(r));
}
function stageFor(pool,target) {
  let stage=-1,placement=-1;
  const slot=decode(target).find(a=>a.type==='place');
  assert(slot);
  for(const p of pool) {
    if(target.every((v,k)=>p.path[k]===v))stage=Math.max(stage,p.stage);
    if(equal(decode(p.path).find(a=>a.type==='place'),slot))placement=Math.max(placement,p.stage);
  }
  assert(stage<=placement);
  return {stage,placement};
}
function evaluate(start,ref,row,hash) {
  assert.equal(row.startSha256,sha(JSON.stringify(start)));
  assert.equal(row.wasmSha256,hash);
  assert.equal(row.ms,sum(row.calls.map(x=>x.elapsedMs)));
  assert(row.ms<=5002 && row.calls[0].diagnostics.remainingMs===5000);
  let s=start,gain=false;
  const labels=[];
  for(const {action} of row.calls) {
    assert(sameTurn(start,s));
    labels.push(formatAction(s,action).label);
    const t=checked(s,action);
    const i=start.actor;
    if(resources.some(k=>t.players[i][k]>s.players[i][k]))gain=true;
    s=t;
  }
  assert(!sameTurn(start,s));
  assert.deepEqual(row.scores,referee.scores(s));
  const actions=row.calls.map(x=>x.action);
  const places=actions.filter(a=>a.type==='place');
  assert.equal(places.length,1);
  const hitSlot=equal(places[0],decode(ref.path).find(a=>a.type==='place'));
  const path=actions.flatMap(encodeAction);
  const exact=(ref.truncated||path.length===ref.path.length)&&ref.path.every((v,i)=>path[i]===v);
  return {...row,...classify(start,s,gain),labels,hitSlot,exact,
    ...(row.pool?stageFor(row.pool,ref.path):{})};
}

function collect(selected,originalRows,newRows,chainHash,folder) {
  const protocol=load(archive,'protocol.json');
  assert.equal(protocol.hashes.after,sha(verifiedBytes(archive,'after')));
  assert.equal(protocol.hashes.before,baselineHash);
  const details=selected.map((ref,i)=>{
    const {id,ply,seat,path,label,actualLabel,truncated,delta,deltaAlt}=ref;
    const {game,replay,m,s}=fixture(id,ply);
    assert.deepEqual(game.hashes,protocol.hashes);
    assert.equal(s.actor,seat);
    let end=s;
    for(const action of replay.actions.slice(m.firstStep))end=checked(end,action);
    assert.equal(end.phase,'over');
    assert.deepEqual(referee.scores(end),game.scores);
    assert.deepEqual(game.scores.map(sum),game.totals);
    let target=s;
    for(const action of decode(path))target=checked(target,action);
    assert.equal(sameTurn(s,target),truncated);
    assert(classify(s,target,false).main);
    const key=row=>row.id===id&&row.ply===ply;
    assert(key(originalRows[i])&&key(newRows[i]));
    const before=evaluate(s,ref,originalRows[i],originalHash);
    const after=evaluate(s,ref,newRows[i],chainHash);
    assert(!after.exact||after.replans||after.stage===4,'Chosen target missing from the reported winning candidate');
    const replayFile=relative(folder,join(archive,game.replayPath));
    return {id,ply,seat,seed:game.seed,step:m.firstStep,replayFile,
      target:{path,label,truncated,delta,deltaAlt},
      archived:{label:actualLabel,scores:game.scores,winner:game.winner},before,after};
  });
  const summary={};
  for(const variant of ['before','after']) {
    const r=details.map(x=>x[variant]);
    const count=k=>r.filter(x=>x[k]).length;
    summary[variant]={n:r.length,main:count('main'),pure:count('pure'),samePlacement:count('hitSlot'),
      sameTarget:count('exact'),maxMs:Math.max(...r.map(x=>x.ms)),hits:sum(r.map(x=>x.hits)),replans:sum(r.map(x=>x.replans))};
    if(variant==='after') {
      const stats=r.map(x=>x.calls[0].diagnostics.triple);
      Object.assign(summary[variant],{
        targetProposed:r.filter(x=>x.stage>=0).length,
        targetShortlist:r.filter(x=>x.stage>=2&&x.calls[0].diagnostics.linkedCandidates>0).length,
        targetValidated:r.filter(x=>x.stage>=3&&x.calls[0].diagnostics.triple.validationBatches>0).length,
        overTwoFinalists:stats.filter(t=>t.validatedRoots>2).length,
        total:Object.fromEntries(extra.map(k=>[k,sum(stats.map(t=>t[k]))]))});
    }
  }
  return {budgetMs:5000,originalHash,chainHash,baselineHash,archiveHash:protocol.hashes.after,
    components:protocol.components,summary,details};
}
async function run(dir,cache,selected,positions) {
  const folder=join(dir,'check15');
  const chainHash=sha(verifiedBytes(dir,'after'));
  const before=cache?load(cache,'original.json'):await measure(original,positions);
  const after=await measure(dir,positions);
  mkdirSync(folder,{recursive:true});
  const result=collect(selected,before,after,chainHash,folder);
  save(join(folder,'results.json'),result);
  save(join(folder,'index.html'),report(result));
  console.log(JSON.stringify(result.summary,null,2));
  console.log(join(folder,'index.html'));
}

function report({components,summary,details}) {
  const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const table=(head,rows)=>'<div class="scroll"><table><thead><tr>'+head.map(k=>'<th>'+k+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  const versions=['资源重估版','前两轮零估值版'];
  const stage=i=>['未收录','初筛','复查','短名单','复验','胜出'][i+1];
  const label=r=>(r.main?'推进':r.pure?'纯拿':'其他')+(r.exact?' · 同链':r.hitSlot?' · 同骰位':'');
  const scoreRows=(name,seat,scores)=>[seat,1-seat].map((k,i)=>[name,i?'对手':'实验方',...scores[k],sum(scores[k])]);
  const ms=x=>x.toFixed(2);
  const out=[`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>白城 · 15 个历史局面验证</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f4f7f5;color:#263c45;font:16px/1.65 system-ui,sans-serif}
  main{width:min(1200px,96%);margin:34px auto 80px}h1,h2{line-height:1.3}h1{font-size:clamp(24px,3vw,35px)}h2{font-size:21px}
  a,b,summary{color:#006959}section,details{background:white;padding:12px 20px;margin:12px 0;border-radius:10px}
  summary{font-weight:650;cursor:pointer}small,.note{color:#4c626e}table{width:100%;border-spacing:0;font-size:14px;white-space:nowrap;font-variant-numeric:tabular-nums}
  td,th{text-align:right;padding:7px 9px;border-bottom:1px solid #e5eded}td:first-child,th:first-child{text-align:left}
  th{background:#254955;color:white}tr:nth-child(even){background:#f3f7f6}.scroll{overflow:auto}tr:hover{background:#fff4d8}
  .paths{font-size:14px}.result{background:#e4f1eb;border-left:4px solid #038477;padding:14px}details[open] summary{margin-bottom:10px}
  </style><main id="top"><small>白城 · 固定局面验证 / 每版各 15 次整动</small>
  <h1>从同一局面重新选择一整动</h1>
  <p>从稳健三动版的存档中选取 15 次实战纯拿。这些局面在上一次离线检验时，两种后续模拟都更看好一条直接推进方案。现在将资源重估版和前两轮零估值版分别放回相同的整动起点。每次使用独立 C++ Wasm 实例，5 秒预算覆盖放骰和所有连锁选择，参考走法只用于事后核对。</p>
  <section><h2>实际选择</h2>`];
  out.push(table(['版本','局面数','派人或晋升','纯拿','其他','参考骰位','参考链','缓存复用','重规划','最长整动 ms'],
    [summary.before,summary.after].map((s,i)=>[versions[i],s.n,s.main,s.pure,s.n-s.main-s.pure,s.samePlacement,s.sameTarget,s.hits,s.replans,ms(s.maxMs)])));
  const s=summary.after,t=s.total;
  out.push(`<p class="result">前两轮零估值版在 ${s.targetProposed} 个局面中生成了参考链，${s.targetShortlist} 条进入短名单，${s.targetValidated} 条进入复验，实际走出 ${s.sameTarget} 条。15 次搜索共新增 ${t.extraChains} 条候选，复查 ${t.reconsidered} 条，${t.rescued} 条重返短名单。共有 ${s.overTwoFinalists} 次复验超过两个方案。</p>
  <p class="note">骰位按颜色、左右与点位一起匹配。参考链要求兑换、奖励等操作的内容及先后顺序相同。第 4 局和第 79 局只匹配到首次翻牌当步，之后选择不受约束。行动是否合法、状态转移与七项分均由冻结 C++ 核心核对。15 个局面是事后挑选的样本，单动响应和参考链命中不能直接推算胜率。</p>
  <a href="results.json">逐步搜索记录、候选链与逐项分</a></section>
  <section><h2>逐局选择与搜索记录</h2>`);
  out.push(table(['局 · 本人第几动','资源重估版','前两轮零估值版','参考链最高阶段','新增链','复查','重返','复验峰值','原版 ms','新版 ms'],details.map(d=>{
    const t=d.after.calls[0].diagnostics.triple;
    return ['<a href="#case'+d.id+'">'+d.id+' · '+d.ply+'</a>',label(d.before),label(d.after),stage(d.after.stage),t.extraChains,t.reconsidered,t.rescued,t.validatedRoots,ms(d.before.ms),ms(d.after.ms)];
  })));
  out.push(`<p class="note">阶段、复查和复验仅统计新版在整动第一步的搜索。本次只追踪新版入围阶段。第 36 局来自此前计时中断的一批，此处从存档恢复后重新计时。记录以搜索核心返回的计算用时为准。</p></section>
  <h2>15 份行动链和逐项得分</h2><p>原局终分是历史实战结果。两版只重走一个完整骰子行动，表中的行动后分按当时局面调用 C++ 计分，未模拟余下对局。点击局号可展开明细。</p>`);
  for(const [j,d] of details.entries()) {
    out.push(`<details id="case${d.id}"${j===0?' open':''}><summary>第 ${d.id} 局 · 第 ${d.ply} 动　${label(d.before)} → ${label(d.after)}</summary>
    <small>种子 ${d.seed}　实验方座位 ${d.seat}　存档已执行 ${d.step} 步　<a href="${esc(d.replayFile)}">完整原局回放</a></small>
    <div class="paths"><p><b>原局实战</b>　${esc(d.archived.label)}</p>
    <p><b>离线参考${d.target.truncated?'（到翻牌）':''}</b>　${esc(d.target.label)}</p>
    <p><b>资源重估版</b>　${esc(d.before.labels.join(' → '))}</p>
    <p><b>前两轮零估值版</b>　${esc(d.after.labels.join(' → '))}</p></div>`);
    out.push(table(['计分时点','角色',...components,'合计'],[
      ...scoreRows('原局终分',d.seat,d.archived.scores),...scoreRows('资源重估行动后',d.seat,d.before.scores),...scoreRows('前两轮零估值行动后',d.seat,d.after.scores)]));
    out.push('<a href="#top">回到汇总</a></details>');
  }
  out.push(`</main><script>function show(){const p=document.getElementById(location.hash.slice(1));if(p?.tagName==='DETAILS'){p.open=true;p.scrollIntoView()}}addEventListener('hashchange',show);show()</script></html>`);
  return out.join('');
}
