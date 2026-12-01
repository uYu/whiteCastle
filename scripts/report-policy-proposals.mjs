import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
const root=resolve(process.argv[2]??'outputs/policy-proposals-20261107');
const read=p=>JSON.parse(readFileSync(p,'utf8')),sha=b=>createHash('sha256').update(b).digest('hex');
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const sum=xs=>xs.reduce((a,b)=>a+b,0),mean=xs=>xs.length?sum(xs)/xs.length:null;
const median=xs=>{if(!xs.length)return null;const a=xs.toSorted((a,b)=>a-b);return(a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;};
const f=n=>n==null?'—':Number(n).toFixed(1),sg=n=>n>0?'+'+f(n):f(n);
const table=(headers,rows)=>`<div class="scroll"><table><thead><tr>${headers.map(x=>`<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(x=>`<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const link=(p,name)=>`<a href="${esc(p)}">${esc(name)}</a>`;
const verify=read(resolve(root,'verification.json'));assert.equal(verify.passed,true);
const frozen=read(resolve(root,'executor-manifest.json'));
for(const [p,h] of Object.entries(frozen.files))assert.equal(sha(readFileSync(resolve(root,p))),h);
const arms=[];const gameRows=[],csvRows=[['版本','种子','候选席位','玩家','身份',...labels,'总分']];
for(const [mode,arm,label] of [[0,'original-safety','原公开前缀'],[1,'proposal-safety','旧完整行动提案']]){
 const games=[],initial=[],allCalls=[];
 for(let seed=6700000;seed<6700005;seed++)for(const seat of [0,1]){
  const tag=`game-${seed}-candidate-seat-${seat}`,g=read(resolve(root,arm,tag+'.json'));
  assert.equal(g.mode,mode);assert.equal(g.extrasPerRoot,0);assert.equal(g.seed,seed);assert.equal(g.candidateSeat,seat);
  assert.equal(sha(readFileSync(resolve(root,arm,g.replay))),g.replaySha256);
  const dataBytes=readFileSync(resolve(root,arm,g.data));assert.equal(sha(dataBytes),g.dataSha256);
  const data=JSON.parse(gunzipSync(dataBytes));assert.equal(data.macros.filter(m=>m.kind==='dice').length,18);
  for(const [i,b] of g.breakdown.entries())assert.equal(sum(labels.map(k=>b[k])),g.scores[i]);
  const macros=new Map(data.macros.map(m=>[m.id,m])),seen=new Set(),afterReveal=new Set();
  const calls=[];
  for(let i=0;i<data.decisions.length;i++){
   const d=data.decisions[i],e=data.execution[i],m=macros.get(e.macroId);
   if(d.controller===arm){
    if(d.poolCount){assert.equal(d.selectedCount,d.legalRoots);assert.equal(d.inferenceCalls,d.poolCount);
     for(const r of d.roots)assert.deepEqual(r.extraPoolIds,[]);}
    const row={...d,macroKind:m.kind,afterReveal:afterReveal.has(m.id)};calls.push(row);allCalls.push(row);
    if(m.kind==='dice'&&!seen.has(m.id)){initial.push(row);seen.add(m.id);}
   }
   if(e.revealed)afterReveal.add(m.id);
  }
  assert.equal(seen.size,9);games.push(g);
  const budgets=data.macros.filter(m=>m.kind==='dice');
  gameRows.push({arm,label,g,budgets,calls});
  for(const [i,b] of g.breakdown.entries())csvRows.push([label,seed,seat,i,i===seat?'候选':'旧强AI',...labels.map(k=>b[k]),g.scores[i]]);
 }
 const searched=allCalls.filter(d=>d.poolCount),replans=allCalls.filter(d=>d.macroKind==='dice'&&d.afterReveal&&d.legalRoots>1&&!d.cacheHit);
 arms.push({arm,label,mode,games:games.length,wins:games.filter(g=>g.margin>0).length,ties:games.filter(g=>!g.margin).length,
  losses:games.filter(g=>g.margin<0).length,candidateMean:mean(games.map(g=>g.candidateScore)),baselineMean:mean(games.map(g=>g.baselineScore)),
  meanMargin:mean(games.map(g=>g.margin)),searchedCalls:searched.length,fallbackCalls:allCalls.filter(d=>d.fallback).length,
  generationIncomplete:searched.filter(d=>!d.generationComplete).length,proposalMs:sum(searched.map(d=>d.proposalMs)),
  usedProposalRoots:sum(searched.map(d=>d.usedProposalRoots)),availableProposalRoots:sum(searched.map(d=>d.proposalRoots)),
  firstRoundWorldMedian:median(initial.filter(d=>d.round===1).map(d=>d.completeWorlds)),
  roundDensity:[1,2,3].map(round=>({round,calls:initial.filter(d=>d.round===round).length,medianWorlds:median(initial.filter(d=>d.round===round).map(d=>d.completeWorlds)),belowSix:initial.filter(d=>d.round===round&&d.completeWorlds<6).length})),
  realReplans:replans.length,replansWithWorlds:replans.filter(d=>d.completeWorlds>0).length,results:games});
}
const paired=[];
for(let seed=6700000;seed<6700005;seed++){
 const a=arms[0].results.filter(g=>g.seed===seed),b=arms[1].results.filter(g=>g.seed===seed);
 paired.push({seed,original:mean(a.map(g=>g.margin)),proposal:mean(b.map(g=>g.margin)),gain:mean(b.map(g=>g.margin))-mean(a.map(g=>g.margin))});
}
const probeRows=readdirSync(resolve(root,'probe-positions')).filter(p=>p.endsWith('.json')).map(p=>read(resolve(root,'probe-positions',p)));
assert.equal(probeRows.length,40);
for(const row of probeRows)assert.equal(sha(readFileSync(resolve(root,'probe-positions',row.data))),row.dataSha256);
const probes={positions:40,oldChosenInOriginalPool:probeRows.filter(p=>p.oldChosenInOriginalPool).length,oldChosenInUnion:probeRows.filter(p=>p.oldChosenInUnion).length,
 commonFirstWorldWitnesses:sum(probeRows.map(p=>p.commonFirstWorldWitnesses)),medianGenerationMs:median(probeRows.map(p=>p.proposal.proposalMs))};
const selectionAnalysis=read(resolve(root,'probe-selection-analysis.json'));
const summary={selectionAnalysis,status:'complete',generatedAt:new Date().toISOString(),arms,paired,netMargin:mean(paired.map(p=>p.gain)),probes,
 independentSeeds:5,verification:{file:'verification.json',passed:true,aggregate:verify.aggregate},frozenFiles:Object.keys(frozen.files).length};
writeFileSync(resolve(root,'summary.json'),JSON.stringify(summary,null,2)+'\n');
const csv=rows=>'\uFEFF'+rows.map(row=>row.map(x=>'"'+String(x).replaceAll('"','""')+'"').join(',')).join('\n')+'\n';
writeFileSync(resolve(root,'all-game-scores.csv'),csv(csvRows));
writeFileSync(resolve(root,'paired-seeds.csv'),csv([['独立种子','原前缀均差','旧提案均差','旧提案净贡献'],...paired.map(p=>[p.seed,p.original,p.proposal,p.gain])]));
const strength=table(['版本','领先／同分／落后','本方均分','1041均分','平均分差'],arms.map(a=>[a.label,`${a.wins}／${a.ties}／${a.losses}`,f(a.candidateMean),f(a.baselineMean),sg(a.meanMargin)]));
const pairedTable=table(['独立种子','原前缀换座均差','旧提案换座均差','旧提案减原前缀'],paired.map(p=>[p.seed,sg(p.original),sg(p.proposal),sg(p.gain)]));
const diag=table(['指标','原前缀','旧提案'],[
 ['实际搜索次数',...arms.map(a=>a.searchedCalls)],['候选生成截断',...arms.map(a=>a.generationIncomplete)],
 ['启发式回退调用（含非骰子阶段）',...arms.map(a=>a.fallbackCalls)],['第一轮初次比较世界中位数',...arms.map(a=>f(a.firstRoundWorldMedian))],
 ['揭示后真实多选重规划完成比较／调用',...arms.map(a=>`${a.replansWithWorlds}／${a.realReplans}`)],
 ['采用旧提案的根次／可用根次',...arms.map(a=>`${a.usedProposalRoots}／${a.availableProposalRoots}`)],
 ['旧提案生成总耗时（秒）',...arms.map(a=>f(a.proposalMs/1000))]]);
const games=gameRows.map(({arm,label,g,budgets})=>`<section class="game"><h3>${label} · ${g.seed} · 候选席位 ${g.candidateSeat}</h3><p>候选 ${g.candidateScore}：${g.baselineScore} 旧强 AI；分差 ${sg(g.margin)}。${link(arm+'/'+g.replay,'完整重放')} · ${link(arm+'/'+g.data,'全搜索诊断')} · ${link(arm+`/game-${g.seed}-candidate-seat-${g.candidateSeat}.json`,'计分与校验和')}</p>${table(['玩家','身份',...labels,'总分'],g.breakdown.map((b,i)=>[i,i===g.candidateSeat?'候选':'旧强AI',...labels.map(k=>b[k]),g.scores[i]]))}<details><summary>全部18次完整骰子行动耗时</summary>${table(['行动','玩家','核心毫秒','墙钟毫秒','揭示次数'],budgets.map(m=>[m.id,m.actor,f(m.coreMs),f(m.wallMs),m.revealedPrefixes]))}</details></section>`).join('');
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白城：完整行动提案对照</title><style>body{background:#0e1820;color:#e7f0f3;font:16px/1.7 system-ui;margin:0}main{max-width:1260px;margin:auto;padding:36px 24px}h1{font-size:38px}h2{color:#8ed9d0;margin-top:44px}a{color:#91cbff}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:9px 12px;border-bottom:1px solid #344650;text-align:right;white-space:nowrap}th:first-child,td:first-child{text-align:left}.scroll{overflow:auto}.game{background:#172630;border-radius:12px;padding:18px;margin:20px 0}details{margin-top:12px}code{color:#f2d29a}.note{color:#afc1ce}nav{display:flex;gap:20px;flex-wrap:wrap}</style><main><h1>完整行动提案，能否改善候选质量？</h1><p>二十局已完成。旧规划提案相对原前缀的换座平均分差为 <strong>${sg(summary.netMargin)}</strong>；五个独立开局中 ${paired.filter(p=>p.gain>0).length} 个改善、${paired.filter(p=>p.gain<0).length} 个退步。该均值描述本批结果，不能当作稳定胜率。</p><nav>${link('all-game-scores.csv','全部双方七项得分 CSV')}${link('verification.json','独立 C++ 核验')}${link('experiment-protocol.json','预注册协议')}${link('probe-protocol.json','固定局面协议')}${link('summary.json','机器摘要')}${link('../policy-search-gap-20261106/index.html','上一轮搜索差距诊断')}${link('../policy-density-20261106/index.html','上一轮候选密度对照')}</nav><h2>首先看对旧最强 AI 的实际水平</h2>${strength}<h2>五个独立开局的换座配对</h2>${pairedTable}<p class="note">种子6700000–6700004，每组十局、交换席位；两组都对战旧1041，并非互相对战。轨迹分叉后的状态、池大小和模拟成本会不同。原始终局分差为零时单列同分，不猜测规则破同分胜者。</p><h2>本轮唯一实验变量</h2><p>两组都构造相同规则的合并池：原公开前缀池，加上旧1041完整行动规划器的公开提案。旧规划器跨三个采样世界生成完整行动，再截到首次信息揭示；不执行假想的揭示后动作。每个合法首动作都保留一条链。对照组采用原前缀；实验组优先采用旧提案，未覆盖的根沿用原前缀。</p><p>双方支付相同的提案生成与全池网络前向成本；模型始终冻结，本轮不使用网络分数挑选行动链。终局模拟、共同完整情景提交、配对淘汰、原始分差选优和共享预算保持一致。普通未决比较继续使用剩余时间；缓存、唯一动作与确定终局可直接完成。池目标256，追加旧提案至多24条，不以此削减合法首动作。</p><p>每次完整骰子行动5000ms；生成、推理、终局模拟、支付／奖励小选择及实际揭示后的重规划共同扣费。首搜预留约600ms，后续再保留少量余额。未增加职业、资源、骰子或末手特判。</p><h2>固定公开局面核验</h2><p>沿用预先冻结的40个公开局面，选取不依胜负或新结果。旧AI最终选中前缀在原池中精确召回 ${probes.oldChosenInOriginalPool}／40，合并池中 ${probes.oldChosenInUnion}／40；共享首情景终局见证 ${probes.commonFirstWorldWitnesses} 个均一致。生成单次中位耗时 ${f(probes.medianGenerationMs)}ms。${link('targeted-tests.log','五项针对性测试')}全部通过，覆盖真实隐藏牌序与RNG隔离、完整根覆盖、首揭示截断、共享余额、缓存和确定终局计分。</p><p class="note">精确路径召回有路径去重限制；召回提高只能证明提案进入池，不能证明它们更强。旧AI选中前缀在原组实际参与比较 ${selectionAnalysis.oldChosenInOriginalSelection}／40，在旧提案组参与比较 ${selectionAnalysis.oldChosenInProposalSelection}／40；旧提案组最终选到同一前缀 ${selectionAnalysis.oldChosenActuallyChosenByProposal}／40。一致率不是棋力指标，但可用于区分候选缺失与后续比较差异。主评测以完整对局衡量效果。</p><h2>搜索诊断与预算</h2>${diag}<p>独立重放 ${verify.aggregate.cppReplayTransitions} 步C++状态转移、全部双方七项计分、360次完整骰子行动及冻结${summary.frozenFiles}文件均核验通过。最长完整行动墙钟 ${verify.aggregate.maximumDiceWallMs.toFixed(3)}ms；名义预算5000ms，预注册异常阈值为核心5050ms／墙钟5100ms。每局全部18次计时见下方展开表。回退与未完成比较保留在诊断中，不计作成功搜索。</p><h2>如何决定下一步</h2><p>候选召回、采样数量与棋力需要分别判断。如果旧提案提升召回却未提升对旧AI的水平，应优先在同一隐藏情景下核查终局比较、首揭示后的行动内续规划与预算分配，再决定是否需要更复杂的提案排序；不从召回率直接启动长训。若棋力改善，也先用未见开局复验，再采集足量共同情景的可靠排序标签做短训。未采样候选和不同世界数的已淘汰均值不能直接作为等可信监督标签。</p><h2>全部二十局双方逐项计分</h2>${games}</main></html>`;
writeFileSync(resolve(root,'index.html'),html);
for(const match of html.matchAll(/href="([^"#]+)"/g))assert.ok(existsSync(resolve(root,match[1])),`Missing report link ${match[1]}`);
const validation={passed:true,games:gameRows.length,scoreRows:csvRows.length-1,probes:probeRows.length,frozenFiles:summary.frozenFiles,allLinksExist:true};
writeFileSync(resolve(root,'report-validation.json'),JSON.stringify(validation,null,2)+'\n');console.log(JSON.stringify({...validation,netMargin:summary.netMargin,arms:arms.map(a=>({arm:a.arm,wins:a.wins,meanMargin:a.meanMargin}))}));
