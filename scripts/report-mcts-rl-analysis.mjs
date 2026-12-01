import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {inflateSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
const root=resolve(process.argv[2]??'outputs/mcts-rl-20261107'),db=new DatabaseSync(join(root,'run.sqlite3'));
const read=name=>JSON.parse(db.prepare('SELECT value FROM analysis_data WHERE name=?').get(name).value);
const scaled=process.argv[3]==='value-scale',expanded=process.argv[3]==='value-ablation-extend',ablation=scaled||expanded||process.argv[3]==='value-ablation',namespace=scaled?'value-scale/':ablation?'value-ablation/':'',prefix=scaled?'value-scale-':ablation?'value-ablation-':'paired-';
const beforeArm=scaled?'zero':ablation?'full':'initial',afterArm=scaled?'quarter':ablation?'zero':'trained';
const protocol=read(namespace+(expanded?'expanded-protocol':'protocol')),offline=read('offline-diagnostics'),mechanism=read('mechanism-diagnostics');
assert.equal(read(namespace+(expanded?'expanded-progress':'progress')).status,'complete');
const paired=db.prepare('SELECT * FROM analysis_games WHERE id LIKE ? ORDER BY id').all(prefix+'%').map(row=>JSON.parse(inflateSync(row.payload)));
const expectedGames=2*protocol.gamesPerArm;
assert.equal(paired.length,expectedGames);const sha=x=>createHash('sha256').update(x).digest('hex');
assert.equal(sha(readFileSync(join(root,'runtime/mcts.wasm'))),protocol.candidateSha256);
assert.equal(sha(readFileSync(join(root,'runtime/strongest-5s.wasm'))),protocol.baselineSha256);
assert.equal(protocol.budgetMs,5000);
if(ablation){
 const frozen=read(namespace+'frozen-run');
 const models=db.prepare('SELECT generation,weights,optimizer,step FROM models ORDER BY generation').all();
 assert.deepEqual(models.map(m=>[m.generation,sha(m.weights),sha(m.optimizer),m.step]),frozen.models);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM games WHERE kind='train'").get().n,frozen.trainingGames);
 assert.equal(db.prepare("SELECT value FROM metadata WHERE key='status'").get().value,frozen.status);
 assert.equal(sha(readFileSync(join(root,'STOP'))),frozen.stopSha256);
 const weights=inflateSync(models.at(-1).weights),zero=Buffer.from(weights);zero.fill(0,65552*4,65568*4);
 assert.equal(sha(weights),scaled?protocol.baseWeightsSha256:protocol.arms.full.weightsSha256);assert.equal(sha(zero),protocol.arms.zero.weightsSha256);
 assert.notEqual(sha(weights),sha(zero));assert.ok(read(namespace+'preflight').priorIdentical);
 if(scaled){const quarter=Buffer.from(weights);for(let i=65552;i<65568;i++)quarter.writeFloatLE(weights.readFloatLE(i*4)*.25,i*4);assert.equal(sha(quarter),protocol.arms.quarter.weightsSha256);assert.ok(read(namespace+'preflight').quarterResidualVerified);}
}
const referee=await instantiateCore(readFileSync(join(root,'runtime/strongest-5s.wasm'))),candidate=await instantiateCore(readFileSync(join(root,'runtime/mcts.wasm')));
let transitions=0;
for(const game of paired){
 assert.equal(game.modelSha256,protocol.arms[game.analysisArm].weightsSha256);assert.equal(game.kind,'eval');assert.equal(game.samplingAccepted,true);
 let s=newGame(game.replay.config);
 for(const a of game.replay.actions){const next=referee.advance(s,a);assert.deepEqual(candidate.advance(s,a),next);s=next;transitions++;}
 assert.equal(s.phase,'over');assert.deepEqual(referee.scores(s),game.scores);assert.deepEqual(game.scores.map(row=>row.reduce((a,b)=>a+b,0)),game.totals);
 assert.equal(game.macros.filter(m=>m.kind==='dice').length,18);assert.ok(game.maxCoreMs<=5080);assert.equal(game.stats.fallbacks,0);
 assert.equal(game.replay.version,1);assert.equal(game.replay.rulesVersion,2);
}
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const margin=g=>g.totals[g.currentSeat]-g.totals[1-g.currentSeat];
const arms={};
for(const arm of Object.keys(protocol.arms)){
 const gs=paired.filter(g=>g.analysisArm===arm);assert.equal(gs.length,protocol.gamesPerArm);
 for(const seed of protocol.seeds){const both=gs.filter(g=>g.seed===seed);assert.equal(both.length,2);assert.deepEqual(both.map(g=>g.currentSeat).sort(),[0,1]);}
 arms[arm]={generation:protocol.arms[arm].generation,games:gs.length,wins:gs.filter(g=>margin(g)>0).length,draws:gs.filter(g=>margin(g)===0).length,losses:gs.filter(g=>margin(g)<0).length,
  score:mean(gs.map(g=>g.totals[g.currentSeat])),opponentScore:mean(gs.map(g=>g.totals[1-g.currentSeat])),margin:mean(gs.map(margin)),
  components:[0,1,2,3,4,5,6].map(i=>({own:mean(gs.map(g=>g.scores[g.currentSeat][i])),opponent:mean(gs.map(g=>g.scores[1-g.currentSeat][i]))})),
  gameMeanSeconds:mean(gs.map(g=>g.durationSeconds)),maxDiceWallMs:Math.max(...gs.map(g=>g.maxWallMs))};
}
const seeds=protocol.seeds.map(seed=>{
 const initial=mean(paired.filter(g=>g.seed===seed&&g.analysisArm===beforeArm).map(margin));
 const trained=mean(paired.filter(g=>g.seed===seed&&g.analysisArm===afterArm).map(margin));return scaled?{seed,zero:initial,quarter:trained,gain:trained-initial}:ablation?{seed,full:initial,zero:trained,gain:trained-initial}:{seed,initial,trained,gain:trained-initial};
});
const interval=ss=>{const gain=mean(ss.map(s=>s.gain)),se=Math.sqrt(ss.reduce((n,s)=>n+(s.gain-gain)**2,0)/(ss.length-1)/ss.length),critical={5:2.776445105,10:2.262157163,15:2.144786688}[ss.length];assert.ok(critical);return {meanGain:gain,exploratoryGain95Interval:[gain-critical*se,gain+critical*se],independentSeedClusters:ss.length};};
const gain=mean(seeds.map(s=>s.gain));
const result={status:'pass',arms,seeds,...interval(seeds),
 cppReplayTransitions:transitions,games:expectedGames,trainingStopped:true,parametersUpdated:false,source:protocol};
if(ablation)result.effect=scaled?'quarter minus zero margin versus same strongest baseline':'zero minus full margin versus same strongest baseline';
if(expanded){
 const parent=read(namespace+'protocol');assert.deepEqual(protocol.seeds,[...parent.seeds,...protocol.newSeeds]);assert.deepEqual(protocol.arms,parent.arms);
 result.stages=[{name:'首轮',...interval(seeds.filter(s=>parent.seeds.includes(s.seed)))},{name:'本轮新增',...interval(seeds.filter(s=>protocol.newSeeds.includes(s.seed)))}];
 for(const stage of result.stages){const selected=stage.name==='首轮'?parent.seeds:protocol.newSeeds;stage.arms={};for(const arm of ['full','zero']){const gs=paired.filter(g=>selected.includes(g.seed)&&g.analysisArm===arm);stage.arms[arm]={games:gs.length,wins:gs.filter(g=>margin(g)>0).length,draws:gs.filter(g=>margin(g)===0).length,losses:gs.filter(g=>margin(g)<0).length,score:mean(gs.map(g=>g.totals[g.currentSeat])),opponentScore:mean(gs.map(g=>g.totals[1-g.currentSeat])),margin:mean(gs.map(margin))};}}
 const previous=read(namespace+'paired-results');assert.equal(result.stages[0].meanGain,previous.meanGain);
 for(const arm of ['full','zero'])assert.deepEqual(result.stages[0].arms[arm],Object.fromEntries(['games','wins','draws','losses','score','opponentScore','margin'].map(k=>[k,previous.arms[arm][k]])));
}
db.prepare('INSERT OR REPLACE INTO analysis_data VALUES(?,?)').run(namespace+(expanded?'expanded-results':'paired-results'),JSON.stringify(result));
const status=JSON.parse(db.prepare("SELECT value FROM metadata WHERE key='status'").get().value);assert.equal(status.status,'stopped');assert.equal(status.generation,protocol.arms[afterArm].generation);
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const f=x=>Number(x).toFixed(2);
const table=(heads,rows)=>`<div class="scroll"><table><tr>${heads.map(h=>`<th>${esc(h)}</th>`).join('')}</tr>${rows.map(row=>`<tr>${row.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</table></div>`;
if(scaled){
 const names={zero:'残差系数 0',quarter:'残差系数 0.25'},ci=result.exploratoryGain95Interval,preflight=read(namespace+'preflight');
 const verdict=ci[0]>0?'这批配对开局支持保留四分之一残差信号，但样本仅 5 个开局，仍属探索性结果。':ci[1]<0?'这批配对开局支持继续将当前价值残差归零；缩小到四分之一仍未修复其负面影响。':'本轮不能确认四分之一残差优于归零，也不能证明两版等效。';
 const next=ci[0]>0?'下一步保留 0.25 作为候选，先用更多预先登记的新开局复测，暂不恢复长训。':'下一步建议暂用系数 0 作为后续实验的搜索对照，只测试提高放骰阶段（含放骰前兑换）的策略训练权重；保留价值训练目标、网络结构和搜索预算，用同一起点的两条短程训练分支比较。该训练权重实验尚未执行。';
 const csv=[['对局','版本','种子','座位','控制器',...labels,'合计'],...paired.flatMap(g=>[0,1].map(p=>[g.id,names[g.analysisArm],g.seed,p,p===g.currentSeat?names[g.analysisArm]:'旧最强1041',...g.scores[p],g.totals[p]]))].map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\n');
 const details=paired.map(g=>`<details><summary>${esc(names[g.analysisArm])} · 种子 ${g.seed} · 己方座位 ${g.currentSeat} · ${g.totals[g.currentSeat]} 对 ${g.totals[1-g.currentSeat]}</summary>${table(['座位 / 控制器',...labels,'合计'],[g.currentSeat,1-g.currentSeat].map(p=>[`${p} / ${p===g.currentSeat?names[g.analysisArm]:'旧最强1041'}`,...g.scores[p],g.totals[p]]))}<p><a download="${esc(g.id)}.json" href="data:application/json;base64,${Buffer.from(JSON.stringify(g.replay)).toString('base64')}">完整可重放存档</a></p></details>`).join('');
 const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>价值残差缩放：0.25 对比 0</title><style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0a1426;color:#e4efff;font:15px/1.8 system-ui,-apple-system,"PingFang SC",sans-serif}main{max-width:1150px;margin:auto;padding:36px 24px 80px}h1{font-size:30px}h2{margin-top:32px;color:#b8d2ff}p{color:#b9cee7}a{color:#82e6cc}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap}td,th{border-bottom:1px solid #30475f;text-align:right;padding:9px}td:first-child,th:first-child{text-align:left}.callout{padding:16px;background:#112c3a;border-left:3px solid #7ce1c6}details{background:#12243a;border-radius:10px;padding:12px 16px;margin:10px 0}summary{cursor:pointer}.hash{overflow-wrap:anywhere;font:12px monospace}</style><main><p>WHITE CASTLE · 2026 / 11 / 08 · 第 ${status.generation} 代冻结模型</p><h1>价值残差缩放：0.25 对比 0</h1><p>训练继续停止在第 ${status.generation} 代、${status.completedTrainingGames} 局，优化器步数 ${status.latestTraining.optimizerStep}。临时诊断权重结束后清理；所有对局和协议集中在原 SQLite。</p>
 <h2>只改未来残差的系数</h2><p>叶子估值 = C++ 当前真实计分差 + 系数 × 已训练未来残差。两版系数分别为 0.25 与 0，只修改价值输出向量的 16 个系数。共享编码器、已训练动作先验、PUCT、合法动作和终局七项计分保持一致；两版均执行多步搜索。</p><p>C++ 预检覆盖 ${preflight.positions} 个归档局面，确认两版动作 logits、合法动作完全相同，0.25 版残差为完整模型的四分之一，0 版残差归零。搜索计算路径保留，不删除网络调用。</p>
 <p>开跑前登记 ${seeds.length} 个新开局，均与训练及以往评测不重叠；每个交换座位，两版各 ${protocol.gamesPerArm} 局，分别对同一冻结旧最强 1041。双方每次完整骰子行动 5 秒，兑换、支付、奖励连锁共享剩余预算；4 个工作进程交错调度。旧最强是完整行动启发式搜索加终局蒙特卡洛比较。</p>
 ${table(['版本','胜 / 平 / 负','己方均分','旧最强均分','平均分差'],['zero','quarter'].map(a=>[names[a],`${arms[a].wins} / ${arms[a].draws} / ${arms[a].losses}`,f(arms[a].score),f(arms[a].opponentScore),f(arms[a].margin)]))}
 <p class="callout">0.25 相对 0 的平均分差变化：${f(gain)} 分。${seeds.length} 个开局中 ${seeds.filter(s=>s.gain>0).length} 个改善，按整开局配对的探索性 95% t 区间为 [${ci.map(f).join(', ')}]。${verdict}</p>
 ${table(['种子','系数0换座平均分差','系数0.25换座平均分差','0.25减0'],seeds.map(s=>[s.seed,f(s.zero),f(s.quarter),f(s.gain)]))}
 <p>只有 ${seeds.length} 个独立开局，不能把 ${expectedGames} 局当成 ${expectedGames} 个独立配对样本。0.25 根据此前消融结果选择，本轮属于顺序探索，不作正式确认；此前系数 1 对比 0 的开局不同，不直接相减。本轮两版分别对旧最强，并非直接互战；固定时间预算仍有调度和搜索随机波动。</p>
 <h2>七项计分均值</h2>${table(['计分项','系数0','其旧最强对手','系数0.25','其旧最强对手','0.25后分差改善'],labels.map((label,i)=>[label,f(arms.zero.components[i].own),f(arms.zero.components[i].opponent),f(arms.quarter.components[i].own),f(arms.quarter.components[i].opponent),f((arms.quarter.components[i].own-arms.quarter.components[i].opponent)-(arms.zero.components[i].own-arms.zero.components[i].opponent))]))}
 <h2>结论与下一步</h2><p>${verdict}${next}结论仅针对当前冻结模型的残差，不代表价值网络本身的上限；不根据职业路线或资源得分加入战术特判。</p>
 <h2>核验与存档</h2><p>全部 ${expectedGames} 局完成 18 次放骰，无搜索 fallback，核心时间在 5 秒容差内。独立由旧最强与候选两个 C++ 核心核验 ${transitions.toLocaleString('zh-CN')} 次状态转移，双方终局七项计分一致。STOP 标记、训练模型与优化器哈希、训练局数均与实验前一致。</p>
 <h2>全部 ${expectedGames} 局双方逐项得分与完整重放</h2><p><a download="value-scale-scores.csv" href="data:text/csv;base64,${Buffer.from('\ufeff'+csv).toString('base64')}">下载全部 ${expectedGames} 局、${expectedGames*2} 行逐项得分 CSV</a></p>${details}
 <p><a href="value-ablation.html">此前系数 1 对比 0：全部 60 局消融</a> · <a href="analysis.html">暂停分析</a> · <a href="index.html">原训练仪表盘</a></p><p class="hash">原始第350代 ${protocol.baseWeightsSha256}<br>系数0.25 ${protocol.arms.quarter.weightsSha256}<br>系数0 ${protocol.arms.zero.weightsSha256}<br>候选核心 ${protocol.candidateSha256}<br>旧最强 ${protocol.baselineSha256}</p></main></html>`;
 writeFileSync(join(root,'value-scale.html'),html);db.close();console.log(JSON.stringify(result,null,2));process.exit(0);
}
if(ablation){
 const names={full:'完整价值头',zero:'未来残差置零'},full=arms.full,zero=arms.zero,preflight=read(namespace+'preflight'),ci=result.exploratoryGain95Interval;
 const fresh=expanded?result.stages[1]:null,freshZero=fresh?.exploratoryGain95Interval[0]>0,freshFull=fresh?.exploratoryGain95Interval[1]<0;
 const verdict=ci[0]>0?'累计结果支持去掉这个冻结模型的未来残差；仍属于探索性证据。':ci[1]<0?'累计结果支持保留这个冻结模型的完整价值头；仍属于探索性证据。':freshZero?'新增阶段倾向于归零更好，但累计区间仍跨零，证据尚不稳定。':freshFull?'新增阶段倾向于保留完整价值头，但累计区间仍跨零，证据尚不稳定。':'本轮无法明确区分两版强弱，不能认定价值头有害或有效。';
 const next=ci[0]>0||freshZero?'下一步建议只试残差缩放：冻结同一模型，把未来残差系数设为 0.25，与系数 0 的版本在新开局上各测 10 局，检验是否保留一小部分价值信号更好。先确定当前残差的可用程度，再处理价值训练的泛化，不继续原配置长训。本轮尚未运行缩放实验。':ci[1]<0||freshFull?'下一步保留价值头，单独检验完整放骰行动与连锁选择的训练采样权重。暂不同时改网络结构或搜索。':expanded?'本轮扩样仍不足以区分，先保留现有价值头；下一项建议单独检验完整放骰行动与连锁选择的策略训练采样权重，避免仅凭总 loss 判断。不要继续只加训练时长或反复扩测直到出现显著结果。':'下一步先扩充同一个价值消融的独立开局数量，保持模型冻结；不因这 10 局就删除价值头，也不直接恢复长训。';
 const stages=expanded?`<h2>首轮与本轮新增分开看</h2>${table(['阶段','每版局数','完整版本分差','归零版本分差','归零减完整','探索性95%区间'],result.stages.map(s=>[s.name,s.arms.full.games,f(s.arms.full.margin),f(s.arms.zero.margin),f(s.meanGain),s.exploratoryGain95Interval.map(f).join(' ～ ')]))}<p>首轮看到结果后决定扩样，本轮在开跑前登记其余 10 个新开局。没有调参或挑选模型；新增阶段单列，合并区间属于探索性估计，不作严格序贯检验或等效性结论。首轮原协议、结果和全部存档仍保留在数据库。</p>`:'';
 const sampler=expanded?read(namespace+'sampler-audit'):null;
 const proposal=expanded&&ci[0]<=0&&!freshZero?`<p>对最近 ${sampler.bufferGames} 局的实际抽样概率另作核对：先等概率抽对局、再抽该局决策时，Turn 概率 ${f(100*sampler.phaseProbabilityUnderActualGameThenFrameSampler.turn)}%，每 64 个样本平均只有 ${f(sampler.expectedTurnRowsPer64)} 个 Turn。Turn 包含放骰和兑换，Resolve 包含支付、资源与奖励；这是数据分布描述，不是棋力因果结论。</p><p>若下一步测试策略训练权重，应只改 Turn 与 Resolve 的策略损失权重，价值目标与价值损失权重、网络结构、更新步数和搜索预算均保留；两条短程训练分支从同一第 350 代模型和优化器出发，再用新开局配对评测。本轮尚未训练这两条分支。</p>`:'';
 const csv=[['对局','版本','种子','座位','控制器',...labels,'合计'],...paired.flatMap(g=>[0,1].map(p=>[g.id,names[g.analysisArm],g.seed,p,p===g.currentSeat?names[g.analysisArm]:'旧最强1041',...g.scores[p],g.totals[p]]))].map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\n');
 const details=paired.map(g=>`<details><summary>${esc(names[g.analysisArm])} · ${g.seed} · 己方座位 ${g.currentSeat} · ${g.totals[g.currentSeat]} 对 ${g.totals[1-g.currentSeat]}</summary>${table(['座位 / 控制器',...labels,'合计'],[g.currentSeat,1-g.currentSeat].map(p=>[`${p} / ${p===g.currentSeat?names[g.analysisArm]:'旧最强1041'}`,...g.scores[p],g.totals[p]]))}<p><a download="${esc(g.id)}.json" href="data:application/json;base64,${Buffer.from(JSON.stringify(g.replay)).toString('base64')}">完整可重放存档</a></p></details>`).join('');
 const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>价值头消融：保留先验，只去掉未来残差</title><style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0a1426;color:#e4efff;font:15px/1.8 system-ui,-apple-system,"PingFang SC",sans-serif}main{max-width:1150px;margin:auto;padding:36px 24px 80px}h1{font-size:30px}h2{margin-top:32px;color:#b8d2ff}p{color:#b9cee7}a{color:#82e6cc}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap}td,th{border-bottom:1px solid #30475f;text-align:right;padding:9px}td:first-child,th:first-child{text-align:left}.callout{padding:16px;background:#112c3a;border-left:3px solid #7ce1c6}details{background:#12243a;border-radius:10px;padding:12px 16px;margin:10px 0}summary{cursor:pointer}.hash{overflow-wrap:anywhere;font:12px monospace}</style><main><p>WHITE CASTLE · 2026 / 11 / 08 · 第 ${full.generation} 代冻结模型</p><h1>价值头消融：保留策略先验，只去掉未来残差</h1><p>训练继续停止在第 ${status.generation} 代、${status.completedTrainingGames} 局，优化器步数 ${status.latestTraining.optimizerStep}。本轮没有更新参数，没有替换默认 AI。仅生成临时诊断权重，结束后清理；对局与协议保存在原 SQLite。</p>
 <h2>只改一个变量</h2><p>完整版本：C++ 当前真实计分差 + 已训练未来价值残差。消融版本：C++ 当前真实计分差。两版共享同一个编码器、动作先验、PUCT 与规则核心，只把价值输出向量的 16 个系数（65552–65567）置零。归零版仍执行多步 PUCT，保留已训练策略先验，终局仍使用真实七项计分。</p><p>C++ 预检覆盖 ${preflight.positions} 个归档局面，确认动作 logits 和合法动作完全相同、残差归零；原完整版本在 ${preflight.nonzeroOriginalValues} 个局面有非零残差。搜索计算路径保留，避免因删除网络调用额外增加搜索预算。</p>
 <p>${expanded?'首轮 5 个开局之后，本轮预先登记另 10 个新开局，共 15 个独立开局':'预先登记 5 个全新种子'}，每个交换座位；两版各 ${protocol.gamesPerArm} 局，分别对同一个冻结旧最强 1041。双方每次完整骰子行动 5 秒，兑换、支付、奖励连锁共享剩余预算；四个工作进程按开局、座位和版本交错调度。旧最强是完整行动启发式搜索加终局蒙特卡洛比较。</p>
 ${table(['版本','胜 / 平 / 负','己方均分','旧最强均分','平均分差'],['full','zero'].map(a=>[names[a],`${arms[a].wins} / ${arms[a].draws} / ${arms[a].losses}`,f(arms[a].score),f(arms[a].opponentScore),f(arms[a].margin)]))}
 <p class="callout">去掉残差后的分差变化：${f(gain)} 分，${seeds.length} 个开局中 ${seeds.filter(s=>s.gain>0).length} 个改善。以整开局为独立样本的探索性 95% t 区间：[${ci.map(f).join(', ')}]。${verdict}</p>${stages}
 ${table(['开局种子','完整版本换座平均分差','残差归零换座平均分差','归零减完整'],seeds.map(s=>[s.seed,f(s.full),f(s.zero),f(s.gain)]))}
 <p>上述区间基于 ${seeds.length} 个独立开局，不能把 ${expectedGames} 局当成 ${expectedGames} 个独立配对样本。两版均对旧最强，并非直接互战；时间预算固定，调度及搜索随机性仍会带来波动。之前的初始与训练后评测使用不同种子，不与本轮直接相减。</p>
 <h2>逐项均分，差距落在哪里</h2>${table(['计分项','完整模型','其旧最强对手','残差归零','其旧最强对手','归零后分差改善'],labels.map((label,i)=>[label,f(full.components[i].own),f(full.components[i].opponent),f(zero.components[i].own),f(zero.components[i].opponent),f((zero.components[i].own-zero.components[i].opponent)-(full.components[i].own-full.components[i].opponent))]))}<p>最后一列同时计入己方与对手的变化，正数代表该项分差收窄。逐项变化用于描述搜索结果，不据此加入职业路线或资源特判。</p>
 <h2>结论与下一步</h2><p>上一轮的价值预测 RMSE 没有显示优势；绝对预测误差与搜索中的动作排序并非同一指标。本轮直接检验当前价值残差是否改善对战决策。</p><p>${verdict}${next}本轮结果只判断当前已训练价值残差在当前搜索中的作用，不等价于判断所有价值网络的上限，也不支持增加职业、资源或末手战术特判。</p>${proposal}
 <h2>核验</h2><p>独立用旧最强和候选两个 C++ 核心重放 ${transitions.toLocaleString('zh-CN')} 次状态转移，全部终局七项计分一致。${expectedGames} 局均完成 18 次放骰，无搜索 fallback，核心时间均在 5 秒预算容差内；不以 TS 规则裁判验收。失败尝试如有发生也单独归档，不影响已经完成的对局。停止标记、全部模型与优化器二进制哈希、训练局数均与扩测前一致。</p>
 <h2>全部 ${expectedGames} 局双方七项得分与重放</h2><p><a download="value-ablation-scores.csv" href="data:text/csv;base64,${Buffer.from('\ufeff'+csv).toString('base64')}">下载全部 ${expectedGames} 局、${expectedGames*2} 行逐项得分 CSV</a></p>${details}
 <p><a href="analysis.html">上一轮暂停分析与全部 50 局评测</a> · <a href="index.html">原训练仪表盘</a></p><p class="hash">完整模型 ${protocol.arms.full.weightsSha256}<br>残差归零 ${protocol.arms.zero.weightsSha256}<br>候选核心 ${protocol.candidateSha256}<br>旧最强 ${protocol.baselineSha256}</p></main></html>`;
 writeFileSync(join(root,'value-ablation.html'),html);db.close();console.log(JSON.stringify(result,null,2));process.exit(0);
}
const names={initial:'随机初始模型',trained:`训练后第 ${arms.trained.generation} 代`};
const old=db.prepare("SELECT * FROM games WHERE kind='eval' ORDER BY id").all().map(row=>({...JSON.parse(row.summary),replay:JSON.parse(inflateSync(row.replay)),section:`原定评测阶段 ${row.batch}`}));
const allGames=[...paired.map(g=>({...g,section:names[g.analysisArm]})),...old];
const csv=[['对局','分组','种子','座位','控制器',...labels,'合计'],...allGames.flatMap(g=>[0,1].map(p=>[g.id,g.section,g.seed,p,p===g.currentSeat?g.section:'旧最强1041',...g.scores[p],g.totals[p]]))].map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\n');
const csvUrl='data:text/csv;base64,'+Buffer.from('\ufeff'+csv).toString('base64');
const details=gs=>gs.map(g=>`<details><summary>${esc(g.id)} · 种子 ${g.seed} · 己方座位 ${g.currentSeat} · ${g.totals[g.currentSeat]} 对 ${g.totals[1-g.currentSeat]}</summary>${table(['座位 / 控制器',...labels,'合计'],[g.currentSeat,1-g.currentSeat].map(p=>[`${p} / ${p===g.currentSeat?g.section:'旧最强1041'}`,...g.scores[p],g.totals[p]]))}<p><a download="${esc(g.id)}.json" href="data:application/json;base64,${Buffer.from(JSON.stringify(g.replay)).toString('base64')}">完整可重放存档</a></p></details>`).join('');
const initial=arms.initial,trained=arms.trained,latest=offline.models[String(trained.generation)],pt=offline.policyTargets;
const sameTopTurn=100*pt.turn.fractionSameTop,resolveFraction=100*pt.resolve.positions/pt.all.positions;
const caveat=result.exploratoryGain95Interval[0]<=0?'改善区间跨过零，不能声称稳定提升。':'探索性改善区间下界为正，仍需新开局确认。';
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>暂停复盘：MCTS 强化学习学到了什么</title><style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0a1426;color:#e4efff;font:15px/1.8 system-ui,-apple-system,"PingFang SC",sans-serif}main{max-width:1200px;margin:auto;padding:38px 24px 80px}h1{font-size:34px;line-height:1.35}h2{margin-top:38px;color:#b8d2ff}p{color:#b9cee7}a{color:#82e6cc}.tag{color:#87b8ef}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.card{background:#132b43;padding:16px;border-radius:12px}.big{font-size:28px;font-weight:bold}.note{font-size:13px;color:#9ab4d5}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap;font-variant-numeric:tabular-nums}td,th{border-bottom:1px solid #30475f;text-align:right;padding:10px}th{font-size:12px;color:#adc9e9}td:first-child,th:first-child{text-align:left}.callout{padding:14px 20px;background:#112c3a;border-left:3px solid #7ce1c6}details{background:#12243a;border-radius:10px;padding:12px 16px;margin:10px 0}summary{cursor:pointer;overflow-wrap:anywhere}.formula{font-family:monospace;color:#a9dec9}.hash{overflow-wrap:anywhere;font:12px monospace}@media(max-width:700px){.cards{grid-template-columns:1fr}h1{font-size:26px}}</style><main><p class="tag">WHITE CASTLE · 2026 / 11 / 08 · 暂停后独立诊断</p><h1>暂停训练，拆开评测、价值与策略问题</h1><p>已停在第 ${status.generation} 代、${status.completedTrainingGames} 局训练；模型及优化器保留。以下仅做独立评测和离线计算，没有更新参数或恢复训练。新增数据集中在同一 SQLite 数据库，本页嵌入计分及重放下载，不生成逐局文件。</p>
<div class="cards"><div class="card"><div class="big">${f(gain>0?gain:gain)} 分</div><div class="note">训练后相对初始模型：同开局对旧最强的平均分差变化</div></div><div class="card"><div class="big">${trained.wins} 胜 ${trained.draws} 平 ${trained.losses} 负</div><div class="note">训练后模型对旧最强，双方完整行动 5 秒</div></div><div class="card"><div class="big">${f(latest.overall.rmse)} / ${f(offline.currentScoreBaseline.overall.rmse)}</div><div class="note">强对手留出：价值预测 / 当前计分差 RMSE，越低越好</div></div></div>
<h2>1. 同开局比较，才能判断训练收益</h2><p>此前 0、6、12 小时评测使用不同开局。12 小时平均分差 −29.1，不能直接与初始 −22.7 相减后认定训练退化。本轮登记 5 个全新开局，每个交换座位；初始模型与停止时模型各 10 局，均对同一个冻结旧最强 1041。模型和搜索代码都不再调整。</p>
${table(['模型','胜 / 平 / 负','己方均分','旧最强均分','平均分差'],['initial','trained'].map(a=>[names[a],`${arms[a].wins} / ${arms[a].draws} / ${arms[a].losses}`,f(arms[a].score),f(arms[a].opponentScore),f(arms[a].margin)]))}
${table(['开局种子','初始换座平均分差','训练后换座平均分差','变化'],seeds.map(s=>[s.seed,f(s.initial),f(s.trained),f(s.gain)]))}
<p class="callout">变化点估计 ${f(gain)} 分，5 个独立开局中 ${seeds.filter(s=>s.gain>0).length} 个改善。按整开局配对的探索性 t 区间为 [${result.exploratoryGain95Interval.map(f).join(', ')}]。${caveat}这是两版各自对旧最强的比较，不是初始模型与训练后模型互相对战。</p>
<h2>2. 价值头在强对手局面上尚未证明有效</h2><p>取原定三次外部评测的全部 30 局、15 个独立种子，从 C++ 重放中提取每轮每次骰子行动的首个 Turn 与一个按哈希选取的分支 Resolve，得到 ${offline.heldoutStates} 个非终局公开状态。所有模型在同一组状态上预测，并按整局、整种子等权统计。真实标签是这些归档策略继续走下去的终局分差，不是最优价值，也不是改走其它动作后的收益。</p>
${table(['估值方式','总体 RMSE','第一轮','第二轮','第三轮'],[['当前 C++ 计分差',f(offline.currentScoreBaseline.overall.rmse),...[1,2,3].map(r=>f(offline.currentScoreBaseline.rounds[r].rmse))],...Object.entries(offline.models).map(([g,m])=>[`第 ${g} 代`,f(m.overall.rmse),...[1,2,3].map(r=>f(m.rounds[r].rmse))])])}
<p>当前价值头相对当前计分差的 RMSE 差为 ${f(latest.overall.rmse-offline.currentScoreBaseline.overall.rmse)} 分；按 15 个种子 bootstrap 的 95% 区间为 [${mechanism.valueRmseMinusCurrentScore95Interval.map(f).join(', ')}]，跨过零。可以说这批留出没有显示预测优势，不能据此证明所有局面上价值头都有害。己方视角的终局分差平均被高估约 ${f(mechanism.candidateViewBiasSeedWeighted)} 分。</p>
<p>训练窗口上的价值误差约 8 分，外部强对手局面上约 ${f(latest.overall.rmse)} 分，存在明显分布差异。弱自弈中学到的后续收益，不能直接当成能准确对抗强 AI 的未来收益；MCTS 又用这个价值来评价叶子。这是目前优先排查的机制，但预测误差不等于决策排序误差，必须用下一轮消融确认。</p>
<h2>3. 总体策略 loss 掩盖了大动作的拟合情况</h2><p>最近 256 局保留 ${mechanism.frameMix.all.toLocaleString('zh-CN')} 个有分支训练局面，Turn 占 ${f(100*mechanism.frameMix.turnFraction)}%，Resolve 占约 ${f(resolveFraction)}%。训练先等概率抽一局，再等概率抽该局的决策；因此一次完整行动里较多的支付、奖励小选择，占据多数更新机会。Turn 包含放骰及放骰前兑换，Resolve 也包含有战略意义的资源与奖励选择，不能一概视为无用样本。</p>
${table(['决策阶段','样本数','访问次数中位数','合法动作中位数','先验最高动作 = 搜索最高访问动作','目标与先验 KL'],[['Turn',pt.turn],['Resolve',pt.resolve],['缓存续接',pt.cached]].map(([label,s])=>[label,s.positions,Math.round(s.medianVisits),s.medianLegal,f(100*s.fractionSameTop)+'%',f(s.meanKlTargetToPrior)]))}
<p>放骰阶段的最高动作一致率约 ${f(sameTopTurn)}%，说明搜索仍在大量修正网络先验。网络并非完全没学：Turn 目标交叉熵从均匀先验的 ${f(mechanism.turnPriorVsUniform.uniformCrossEntropy)} 降到 ${f(mechanism.turnPriorVsUniform.storedNetworkCrossEntropy)}，目标自身熵为 ${f(mechanism.turnPriorVsUniform.searchTargetEntropy)}。这些是生成数据时各模型的先验与搜索目标对比，不是独立棋力测试。</p>
<h2>4. 哪些解释暂时没有证据支持</h2><p>采样不是只有少数几条：训练已完成 ${status.completedTrainingGames} 局。缓存节点访问次数中位数 ${Math.round(pt.cached.medianVisits).toLocaleString('zh-CN')}，低于 10 次访问只占 ${f(100*pt.cached.fractionUnder10Visits)}%，不能把失败简单归咎于缓存全是瞎走。共享编码器的分离梯度探针中，价值／策略梯度范数比约 ${f(mechanism.gradientProbes.all.valueToPolicyNormRatio)}，也不支持“价值梯度压倒策略梯度”这一解释。梯度探针仅取每局按哈希选择的 Turn、Resolve 各一条，不作因果结论。</p>
<p>代码走查未发现收益视角反号或终局标签接错：边统计统一用搜索根玩家视角，对手节点在选择时反号，终局用真实 C++ 七项计分。此前针对性测试覆盖梯度、推理一致性、兑换、共享预算与故障恢复。本轮新对局另外独立重放 ${transitions.toLocaleString('zh-CN')} 次 C++ 状态转移，复核双方得分；这不等于穷尽所有搜索正确性。</p>
<h2>5. 下一步只做一个消融</h2><p>保持当前已训练的动作先验、PUCT、合法动作和 5 秒预算不变，只把“未来价值残差”置零，与完整当前模型用同开局各 10 局对旧最强比较。这样检验价值头是否真正帮助搜索决策，而不是仅看预测 RMSE。</p><p class="formula">完整版本：当前真实计分差 + 学到的未来残差<br>诊断版本：当前真实计分差（保留已训练先验）</p><p>若去掉残差更好，先修价值训练与对强对手局面的泛化；若完整版本更好，保留价值头，再单独试验完整行动与连锁选择的训练权重。不会直接增加资源、职业或末手战术特判。本轮还没有执行这项消融，训练保持停止。</p>
<h2>配对复测七项均分</h2>${table(['计分项','初始模型','其旧最强对手','训练后模型','其旧最强对手'],labels.map((l,i)=>[l,f(initial.components[i].own),f(initial.components[i].opponent),f(trained.components[i].own),f(trained.components[i].opponent)]))}
<h2>全部 20 局配对复测：双方逐项得分与重放</h2><p><a download="analysis-scores.csv" href="${csvUrl}">下载本页全部 50 局、100 行七项计分 CSV</a>。对局及诊断结果统一保存在原 run.sqlite3 的 analysis_games、analysis_data 表。</p>${details(paired.map(g=>({...g,section:names[g.analysisArm]})))}
<details><summary>原定三次评测的全部 30 局得分与重放</summary>${details(old)}</details>
<p><a href="index.html">已停止的原训练仪表盘</a> · <a href="scores.csv">原训练与评测全部得分 CSV</a></p><p class="hash">初始模型 ${protocol.arms.initial.weightsSha256}<br>第 ${trained.generation} 代 ${protocol.arms.trained.weightsSha256}<br>实验核心 ${protocol.candidateSha256}<br>旧最强 ${protocol.baselineSha256}</p></main></html>`;
writeFileSync(join(root,'analysis.html'),html);db.close();console.log(JSON.stringify(result,null,2));
