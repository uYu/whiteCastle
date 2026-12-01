"""Static report and complete score/replay tables; no games, search, or fitting."""
import csv,hashlib,html,json,pathlib,sys,datetime
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/value-opening-retrain-20261115-v2').resolve()
read=lambda name:json.loads((root/name).read_text())
m=read('metrics.json');manifest=read('dataset-manifest.json');protocol=read('protocol.json');verification=read('verification.json');cpp=read('cpp-checks.json');curve=read('training-curve.json')
assert verification['status']=='passed' and cpp['status']=='passed'
labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
names={'train':'训练集（历史自对弈）','validation':'验证集（仅用于选检查点）','selfplay-test':'原自对弈留出','strong-test':'原强对手留出','old-10s':'旧对战，10秒','old-5s':'旧对战，5秒','new-5s-stopped-10':'当前配置保留10局，5秒'}
stages={'opening_round1_starts':'开局六动起点（主指标）','first_own_move_starts':'双方各自第一动','later_opening_starts':'开局后四动','draft_roots':'双方选牌起点','round2_starts':'第二轮六动起点','round3_starts':'第三轮六动起点','round3_initial_cutoff':'第三轮刚开始（旧E1截断）','all_samples':'所有抽取局面'}
external=['selfplay-test','strong-test','old-10s','old-5s','new-5s-stopped-10']
fmt=lambda v:f'{v:.3f}'
esc=lambda v:html.escape(str(v))
ci=lambda v:'['+', '.join(fmt(x) for x in v)+']'
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>开局价值：旧存档补齐重训</title><style>body{font:15px/1.7 system-ui,sans-serif;max-width:1400px;margin:32px auto;padding:0 22px;color:#1c2b38;background:#f6f8fa}h1{font-size:27px}h2{font-size:21px;margin-top:32px}table{border-collapse:collapse;background:white;width:100%;font-size:13px;margin:14px 0}td,th{border:1px solid #d1d9df;padding:7px;text-align:right}th{background:#e6eef4}section{overflow:auto}a{color:#14599d}details{margin:14px 0}summary{cursor:pointer;font-weight:600}.note{padding:14px;background:#fff2cf}.good{color:#155f3c}.bad{color:#963a2e}code{background:#e9edf1;padding:2px 5px}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>开局价值：只用旧存档，保持网络重训一版</h1><p>新增对局0局，新增训练1次，架构仍为4096→16 tanh→1。规则、合法动作、状态转移和计分由C++提供。没有AI搜索调用，没有替换正式模型，也没有生成截图。</p><p class="note">结论：新模型在当前配置10局的开局预测点估计有所改善，但相对人工估值和旧模型的95%区间都跨零；旧50局的开局误差还略高于旧模型，部分后轮指标回退。本批未确认稳定改善。历史自对弈开局组比人工估值更准，不能由这一组推断当前实际开局走法改善。</p><p><a href="#opening">开局主结果</a> · <a href="#stages">所有阶段</a> · <a href="#scores">全部逐项得分与重放</a> · <a href="model.json">新模型</a> · <a href="verification.json">独立核验</a></p><h2>这次具体改了什么</h2><p>原抽样在每次完整骰子行动中，常常只保留一个连锁选择局面；这次保留全部原样本，并补齐每次完整行动的第一个Turn局面及双方实际Draft起点。兑换后仍处于Turn的重复帧不计为新行动起点；没有添加反事实分支或新的终局标签。每局等权、局内局面等权，没有资源奖励、职业偏好或开局加权公式。</p><p>训练集692局，从14,118个局面扩充至21,580个（新增7,462个），包含全部12,456个整动起点，其中开局六动4,152个。原训练/验证/测试整种子划分不变，后来的70局从未进入训练或选检查点。</p><p>训练参数沿用原版：40 epochs、batch256、Adam学习率0.001、L2=1e-5、随机种子20261107；重新随机初始化，不续训旧权重。仍按原验证集全部样本的种子等权MSE选择检查点。数据变多后每轮更新数相应增加（85步/轮，原数据56步/轮）；本次不是匹配梯度步数的因果消融。</p>'''
page+=f'<p>选中第 {m["selectedEpoch"]} 个epoch；第1轮验证RMSE {curve[0]["validationRmse"]:.4f}，第40轮 {curve[-1]["validationRmse"]:.4f}。训练与分析运行约 {m["elapsedSeconds"]:.1f} 秒。未依据外部测试选择检查点或再次调参。</p>'
page+='''<h2>规则版本与标签</h2><p>原1030份训练/验证/旧测试存档由当时冻结的C++核心和冻结开局准备代码还原；保留样本的特征及当前七项得分逐项匹配原档案。较新的70份对战由当前C++核心重放。没有调用TS规则转移或TS计分，也没有把两个版本的中间奖励帧静默混用。每份数据都记录了规则来源和文件哈希。</p><p>标签仍是该旧对局真实终局的P0−P1分差；网络拟合 <code>(终局分差−当前C++分差)/50</code>，推理加回当前分差，P1严格取反，真实终局绕过网络。这些标签描述相应历史行为策略的实际续弈收益，不能视为最优价值。旧模型、人工估值和新模型在同一批、同一位置比较。</p><h2 id="opening">开局六动：主结果</h2><p>每局6个真实整动起点。先平均同一局的平方误差，再平均同一种子的换座对局，再对独立种子等权。不能把6个局面当成6局。旧10秒、旧5秒、当前随机骰子板配置分开报告，不混算。</p><section><table><tr><th>数据组</th><th>局/独立种子/局面</th><th>新模型RMSE</th><th>旧模型RMSE</th><th>人工RMSE</th><th>当前分差RMSE</th><th>人工−新 95%区间</th><th>旧−新 95%区间</th></tr>'''
for split in external:
 b=m['reports'][split]['opening_round1_starts'];stats=b['metrics'];c=manifest['counts'][split]
 values=[names[split],f"{c['games']}/{c['seeds']}/{stats['new']['positions']}",*[fmt(stats[k]['rmse']) for k in ['new','old','manual','current']],ci(b['manual_minus_new_ci95']),ci(b['old_minus_new_ci95'])]
 page+='<tr>'+''.join('<td>'+esc(v)+'</td>' for v in values)+'</tr>'
page+='''</table></section><p>区间是整环境种子成组bootstrap，20,000次，分析种子20261115、PCG64，百分位95%区间。正值表示新模型误差较低。所有外部组均为已看过的回顾基准，按阶段的区间未作多重比较校正，不作为新的发布验收。</p><h2 id="stages">按阶段检查</h2><p>同时报告选牌、各自第一动和后续回合，避免只看有利分组。当前配置10局：开局六动新9.934、旧10.265、人工11.197；第三轮六动新8.375、旧8.032、人工7.437，显示补齐开局之后仍有后轮回退。</p>'''
for split in external+['train','validation']:
 page+=f'<details><summary>{esc(names[split])}：全部阶段</summary><section><table><tr><th>阶段</th><th>种子/局面</th><th>新RMSE</th><th>旧RMSE</th><th>人工RMSE</th><th>当前分差</th><th>人工−新95%区间</th><th>旧−新95%区间</th></tr>'
 for stage,b in m['reports'][split].items():
  stats=b['metrics'];v=stats['new'];values=[stages[stage],f"{v['seeds']}/{v['positions']}",*[fmt(stats[k]['rmse']) for k in ['new','old','manual','current']],ci(b['manual_minus_new_ci95']) if 'manual_minus_new_ci95' in b else '不用于外部结论',ci(b['old_minus_new_ci95']) if 'old_minus_new_ci95' in b else '不用于外部结论']
  page+='<tr>'+''.join('<td>'+esc(x)+'</td>' for x in values)+'</tr>'
 page+='</table></section></details>'
page+='''<h2>对“开局打不好”的含义</h2><p>本次增加起点覆盖后，相对旧模型的额外收益并不稳定。原模型本来就在部分开局分组比人工估值更准，因此不能仅凭状态预测误差，解释某个资源行动与人物推进行动的取舍。对一条实际轨迹拟合终局收益，也没有提供所有未选择动作的价值标签。</p><p>之前E1只在 <code>roundHorizonValue</code> 的第三轮初始截断调用学习价值。开局候选的中间排序、完整链候选生成和rollout仍使用人工评价。第三轮价值会经搜索反传影响开局，但本次测出的开局状态预测优势不会自动替换这些人工环节。</p><p>下一步应先用现有搜索记录定位：开局首动作及完整链是否得到充分比较、模型在哪个位置有机会影响排序、历史行为策略标签与目标续弈策略是否一致。若另行设计开局候选完整链结束处的价值替换，应保持搜索其余部分一致再做对照。本轮停在离线重训和核验，不继续训练或新增对局。</p><h2>数值与数据核验</h2><ul>'''
page+=f'<li>1,100份旧存档按对应C++版本重放；{verification["states"]:,}个局面的数据哈希、标签、切分和独立float64推理核验通过。</li><li>独立重算 {verification["independentlyCheckedMetrics"]} 项指标；最大float64预测差 {verification["maxIndependentFloat64PredictionError"]:.9f} 分。</li><li>较新的70局在当前C++及新推理核心下逐步核对 {cpp["currentCppReplayTransitions"]:,} 次转移、1400次预测、70次隐藏信息扰动和70个真实终局绕过；最大推理差 {cpp["maxAbsolutePredictionError"]:.9f} 分。</li><li>手工估值完全不受权重替换影响，数值差为0；模型结构、规则及正式代码未改。</li></ul>'
page+='''<h2 id="scores">全部逐项计分与可重放存档</h2><p>所有分数都来自旧轨迹，没有因重训而改变。每十局一表，包含双方七项计分和全部存档；训练/验证也全量保留。历史1030局需使用协议指明的冻结C++核心和开局准备重放；后70局使用当前核心。<a href="scores.csv">下载全部七项得分CSV</a>。</p>'''
csvrows=[['数据角色','局ID','种子','座位','规则来源',*labels,'总分','回放']]
for split in ['train','validation']+external:
 games=[g for g in manifest['games'] if g['split']==split]
 page+=f'<details><summary>{esc(names[split])}：{len(games)}局全部得分与回放</summary>'
 for batch in range(0,len(games),10):
  gs=games[batch:batch+10];page+=f'<details><summary>第{batch//10+1}批 · 第{batch+1}至{batch+len(gs)}局</summary><section><table><tr><th>局ID</th><th>种子</th><th>座位</th>'+''.join('<th>'+x+'</th>' for x in labels)+'<th>总分</th><th>回放</th></tr>'
  for g in gs:
   for p in range(2):
    assert len(g['target'][p])==7 and sum(g['target'][p])==g['scores'][p]
    values=[g['id'],g['seed'],p,*g['target'][p],g['scores'][p]]
    page+='<tr>'+''.join('<td>'+esc(x)+'</td>' for x in values)+f'<td><a href="{esc(g["replay"])}">存档</a></td></tr>'
    csvrows.append([split,g['id'],g['seed'],p,'historical-cpp' if g['family']!='retrospective-screen' else 'current-cpp',*g['target'][p],g['scores'][p],g['replay']])
  page+='</table></section></details>'
 page+='</details>'
page+='''<h2>产物</h2><p><a href="model.json">冻结新模型</a> · <a href="model-core/opening-value.wasm">当前规则离线推理Wasm</a> · <a href="model-core/manifest.json">推理核心来源与哈希</a> · <a href="protocol.json">实验范围与预定参数</a> · <a href="dataset-manifest.json">全部数据来源和切分</a> · <a href="metrics.json">分阶段完整指标</a> · <a href="predictions.json">全部逐局面预测</a> · <a href="training-curve.json">训练曲线数据</a> · <a href="verification.json">独立核验</a> · <a href="cpp-checks.json">C++核验及70局计分</a></p><p><a href="../value-cutoff-e1-20261115/resource-audit/index.html">当前配置10局的既有整动资源诊断</a>。旧路径未改变，不能把原有资源比例当作本次训练的改善结果。</p>'''
(root/'index.html').write_text(page)
with (root/'scores.csv').open('w',encoding='utf-8-sig',newline='') as f:csv.writer(f).writerows(csvrows)
status=read('status.json');status.update(status='complete',trainingRuns=1,newGames=0,newSearchCalls=0,selectedEpoch=m['selectedEpoch'],modelSha256=m['modelSha256'],verification='passed',finishedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),conclusion='No stable overall opening improvement over both frozen old model and handcrafted baseline; no production promotion.')
(root/'status.json').write_text(json.dumps(status,ensure_ascii=False,indent=2))
files=['scripts/retrain-opening-value-data.ts','scripts/train-opening-value.py','scripts/build-opening-value-inference.mjs','scripts/check-opening-value.ts','scripts/verify-opening-value.py','scripts/report-opening-value.py']
files+=[str(root/name) for name in ['protocol.json','dataset-manifest.json','model.json','metrics.json','predictions.json','verification.json','cpp-checks.json','fitting-code-manifest.json','model-core/manifest.json','scores.csv','index.html']]
provenance={'files':[{'path':str(pathlib.Path(f).resolve()),'sha256':hashlib.sha256(pathlib.Path(f).read_bytes()).hexdigest()} for f in files],'newGames':0,'newTrainingRuns':1,'recordedAt':datetime.datetime.now(datetime.timezone.utc).isoformat()}
(root/'artifact-manifest.json').write_text(json.dumps(provenance,ensure_ascii=False,indent=2))
print(json.dumps({'report':str(root/'index.html'),'scores':len(csvrows)-1,'status':status['status'],'modelSha256':m['modelSha256']}))
