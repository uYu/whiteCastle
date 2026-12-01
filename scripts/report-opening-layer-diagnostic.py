"""Aggregate fixed old-log comparisons and bounded local continuation probes."""
import json,pathlib,sys,csv,html,collections,statistics,hashlib,datetime
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'outputs/opening-layer-diagnostic-20261115').resolve()
read=lambda n:json.loads((root/n).read_text())
bank=read('bank.json');probes=read('probes-summary.json');audit=read('probe-audit.json');protocol=read('protocol.json')
assert bank['status']=='prepared' and probes['status']=='complete' and audit['status']=='passed'
rs=[r for r in bank['roots'] if r['actualResource']];by={r['key']:r for r in bank['roots']}
sg=lambda x:1 if x>1e-6 else -1 if x< -1e-6 else 0
prefer=lambda vs:dict(collections.Counter('资源链' if sg(x)>0 else '人物链' if sg(x)<0 else '平' for x in vs))
mechanisms={}
for role in ['personH','personQ']:
 rows=[]
 for c in probes['cases']:
  comp=next(x for x in c['comparisons'] if x['role']==role);p0,p1=[x['mean'] for x in comp['byPolicy']]
  r=by[c['key']];static=r['vsBestPersonH' if role=='personH' else 'vsBestPersonQ']
  rows.append({'key':c['key'],'game':c['game'],'seed':c['seed'],'actor':c['actor'],'controller':c['controller'],'anchor':comp['index'],
    'static':static,'policy0':p0,'policy1':p1,
    'cutoffOldFlip':sg(p0['hand'])!=sg(p0['oldValue']),'cutoffNewFlip':sg(p0['hand'])!=sg(p0['newValue']),
    'cutoffRawFlip':sg(p0['hand'])!=sg(p0['raw']),'rolloutFlip':sg(p0['hand'])!=sg(p1['hand']),
    'rolloutToPerson':sg(p0['hand'])==1 and sg(p1['hand'])==-1,'rolloutToResource':sg(p0['hand'])==-1 and sg(p1['hand'])==1})
 mechanisms[role]={'rows':rows,'staticHandPreference':prefer([r['static']['hand'] for r in rows]),'staticNewPreference':prefer([r['static']['newValue'] for r in rows]),
 'historicalQPreference':prefer([r['static']['recordedQ'] for r in rows]),
 'legacyRolloutPreference':{k:prefer([r['policy0'][k] for r in rows]) for k in ['hand','oldValue','newValue','raw']},
 'neuralRankRolloutPreference':{k:prefer([r['policy1'][k] for r in rows]) for k in ['hand','oldValue','newValue','raw']},
 'flips':{key:sum(r[key] for r in rows) for key in ['cutoffOldFlip','cutoffNewFlip','cutoffRawFlip','rolloutFlip','rolloutToPerson','rolloutToResource']}}
first=audit['firstDivergences'];pieces={'garden','warrior','gate','climb'}
personality=collections.Counter((any(a['type'] in pieces for a in r['oldPolicyActions']),any(a['type'] in pieces for a in r['newPolicyActions'])) for r in first)
summary={'recordedGames':10,'environmentSeeds':len({g['seed'] for g in bank['games']}),'openingRoots':len(bank['roots']),'allFirstActions':sum(r['firstActions'] for r in bank['roots']),
 'visitedFirstActions':sum(r['visitedFirstActions'] for r in bank['roots']),'recordedCandidates':sum(len(r['candidates']) for r in bank['roots']),
 'completeCandidates':sum(c['completeEligible'] for r in bank['roots'] for c in r['candidates']),
 'revealCandidates':sum(c['boundary']==2 for r in bank['roots'] for c in r['candidates']),
 'unvisitedRecordedCandidates':sum(c['visits']==0 for r in bank['roots'] for c in r['candidates']),
 'historicalCutoffReturns':sum(r['horizon']['cutoffReturns'] for r in bank['roots']),'historicalTerminalReturns':sum(r['horizon']['terminalReturns'] for r in bank['roots']),
 'resourceDecisions':len(rs),'controlledCutoffTraces':len(probes['rawProbes']),'pairedPolicies':audit['pairedPolicies'],'pairedWorldsPerAnchor':16,
 'controlledContinuationNodes':sum(p['nodes'] for p in probes['rawProbes']),'continuationReplayTransitions':probes['replayChecks'],
 'greedyFallbacks':sum(p['fallbacks'] for p in probes['rawProbes']),'firstDivergenceActor':dict(collections.Counter('self' if r['actor']==r['rootActor'] else 'opponent' for r in first)),
 'firstDivergenceChainChanges':{'person_to_person':personality[True,True],'person_to_no_person':personality[True,False],'no_person_to_person':personality[False,True],'no_person_to_no_person':personality[False,False]},
 'firstDivergenceRoundEndEndpoints':sum(r['endPhase0']=='round' or r['endPhase1']=='round' for r in first),'newCompleteGames':0,'newTrainingRuns':0}
assert summary['recordedCandidates']==4735 and summary['completeCandidates']==4099 and summary['resourceDecisions']==19
assert mechanisms['personH']['flips']['cutoffNewFlip']==0 and mechanisms['personH']['flips']['rolloutFlip']==7
analysis={'summary':summary,'mechanisms':mechanisms,'scope':'Retrospective old macro-MCTS records; not a causal diagnosis of the separate current default beam-search A0.',
 'conclusion':'Recorded resource preferences are established in downstream tree/rollout/cutoff evaluation, rather than solely initial static resource scoring or final visit-count selection. Controlled comparisons are substantially more sensitive to continuation complete-chain ranking than to swapping the tested cutoff heads. No optimality or playing-strength claim.',
 'notIdentified':['Best possible personnel chain may have been pruned before logging.','Tree-response effects, adaptive sampling and initial edge-prior influence cannot be recovered separately from aggregate Q/N logs.','No true counterfactual terminal return was generated; cannot conclude the resource choices were mistakes.','Current default A0 has a different search; these mechanism counts must not be generalized to it.'],
 'recommendedNextInterface':'Only the ranking of already completed chains returned inside rollout planTurn; policy learning with within-observation comparative targets, not transplanting this unqualified scalar V. No production change or new training in this diagnostic.',
 'neuralProbeCaveat':'Neural reranking is a sensitivity intervention, not a validated stronger policy. Its Round-phase endpoint predictions are out of the training sampling support; first-divergence counts are descriptive correlated probe counts, not games.'}
(root/'analysis.json').write_text(json.dumps(analysis,ensure_ascii=False,indent=2))
labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];terms=['当前C++分差','资源潜力','钱币潜力','印章潜力','人物投资','灯笼潜力','庭园后续']
with (root/'game-scores.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['局','种子','座位','历史版本',*labels,'总分','存档'])
 for g in bank['games']:
  for p in range(2):
   assert len(g['scores'][p])==7 and sum(g['scores'][p])==g['totals'][p]
   w.writerow([g['game'],g['seed'],p,'new' if p==g['newSeat'] else 'old',*g['scores'][p],g['totals'][p],g['replay']])
with (root/'candidate-rankings.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['root','局','种子','座位','实际资源整备','候选','边界0前沿1完整2揭牌','访问数','记录Q','完整可重放','分类','H','旧V','新V','当前C++分差',*terms,'路径'])
 for r in bank['roots']:
  for c in r['candidates']:w.writerow([r['key'],r['game'],r['seed'],r['actor'],r['actualResource'],c['index'],c['boundary'],c['visits'],c['meanQ'],c['completeEligible'],c.get('category'),c.get('hand'),c.get('oldValue'),c.get('newValue'),c.get('raw'),*(c.get('handTerms') or ['']*7),json.dumps(c['path'],ensure_ascii=False)])
with (root/'cutoff-scores.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['probe','case','candidate','policy','world','座位','阶段（非终局）',*labels,'当前总分','轨迹'])
 for p in probes['rawProbes']:
  for actor in range(2):w.writerow([p['id'],p['case'],p['candidate'],p['policy'],p['world'],actor,'第三轮初始截断',*p['scores'][actor],sum(p['scores'][actor]),p['file']])
with (root/'resource-case-comparisons.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['root','参照人物链','静态H差','历史Q差','原续弈H','原续弈旧V','原续弈新V','原续弈当前分差','新排序续弈H','新排序续弈旧V','新排序续弈新V'])
 for role,data in mechanisms.items():
  for r in data['rows']:w.writerow([r['key'],role,r['static']['hand'],r['static']['recordedQ'],*[r['policy0'][k] for k in ['hand','oldValue','newValue','raw']],*[r['policy1'][k] for k in ['hand','oldValue','newValue']]])
esc=lambda x:html.escape(str(x));fmt=lambda x:'—' if x is None else f'{x:.3f}'
def action_text(a):
 t=a['type']
 if t=='place':return f"{a['color']}/{a['side']}→{a['space']}"
 if t=='choose':return f"选{a['index']}"
 if t=='garden':return f"园丁{a['index']}"
 if t=='warrior':return f"武士{a['yard']}"
 if t=='gate':return '入城门'
 if t=='climb':return f"晋升{a['steps']}层→{a['room']}"
 if t in ['resource','trade']:return ('领' if t=='resource' else '换')+a['resource']
 return t
path_text=lambda path:' → '.join(action_text(a) for a in path)
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>开局排序分层诊断</title><style>body{font:15px/1.7 system-ui;max-width:1450px;margin:30px auto;padding:0 22px;color:#1b2b39;background:#f6f8fa}h1{font-size:27px}h2{font-size:21px;margin-top:32px}table{border-collapse:collapse;width:100%;background:white;font-size:12px;margin:14px 0}th,td{padding:7px;border:1px solid #d0d8df;text-align:right}th{background:#e4edf3}td.path{text-align:left;max-width:500px}section{overflow:auto}a{color:#14599c}code{background:#e8edf1;padding:2px 5px}.note{background:#fff0cf;padding:14px}summary{cursor:pointer;font-weight:600}details{margin:14px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>开局排序：偏好形成在哪一层</h1><p>旧存档10局、5个换座种子，覆盖60个首轮整动根、19次实际资源整备决策。新增完整对局0局，新增训练0次，正式版没有改变。</p><p class="note">主要结论：在这批旧MCTS记录中，资源偏好主要在后续树搜索/模拟续弈的综合评价中被确立。受控延伸显示，完整链的续弈排序比更换本次测试的截断估值头更能改变偏好。这是机制定位，不能据此判定拿资源本身错误，也不能直接推广到另一套搜索实现的正式A0。</p><p><a href="#layers">分层证据</a> · <a href="#controlled">受控对照</a> · <a href="#cases">全部19个资源案例</a> · <a href="#scores">十局逐项得分与回放</a> · <a href="analysis.json">机器分析</a></p><h2 id="layers">原记录定位</h2><table><tr><th>层</th><th>核对结果</th><th>可支持的判断</th></tr><tr><td>首动作覆盖</td><td>1976/1976首动作被访问</td><td>未见整类派人首动作完全漏搜</td></tr><tr><td>已保存候选</td><td>4735条全部被访问；4099条完整、636条停在揭牌</td><td>已保存池内未见完整人物链完全没比较；未记录的早期剪枝仍未知</td></tr><tr><td>静态完整链排序H</td><td>19个资源案例中13个，已有更高H的人物链</td><td>不能只归因于开局资源公式压倒人物</td></tr><tr><td>历史后续搜索Q</td><td>19个资源案例均将资源链评得高于已记录的完整人物链</td><td>主要偏好已经在后续综合评价中形成</td></tr><tr><td>最终按访问数选链</td><td>实际选择精确匹配日志最大访问数链；资源链Q也高于人物参照链</td><td>这19例不是单纯“人物Q更高，却被最大访问数否决”</td></tr><tr><td>历史估值终点</td><td>220935次第三轮初始截断，真实终局返回0次</td><td>记录Q不是实际终局反事实收益</td></tr></table><p>19个案例都存在已访问的完整人物链，数量1至45条。完整路径逐项经过对应历史C++核心合法转移和结束/无揭牌校验；636条揭牌前缀未擅自补成完整行动，也未对其计算“完整链”估值。是否有更好的路线在beam中被提前剪掉，原日志没有保留证据。</p><h2 id="controlled">受控延伸：只改变一层</h2><p>每例固定实际资源链、历史Q最高完整人物链、静态H最高完整人物链；相同链去重后共50条。对每条使用16个共同隐藏世界，两种续弈排序，共1600条模拟。所有模拟仅到第三轮刚开始即停止，没有生成终局、完整新对局或真实收益标签。</p><ul><li>续弈P0：原手工策略，beam16、每段局部2200节点允许量。</li><li>续弈P1：候选生成、中间beam排序及节点允许量保持一致，只用冻结新V重排已完成链，再选一条继续。它是敏感性扰动，不是已验证更强的策略。</li><li>相同续弈到同一截断局面后，分别读取H、旧V、新V和当前C++分差，从而把“续弈怎么走”和“末端怎么估”分开。</li></ul><p>静态H最高人物链作为参照时：</p><table><tr><th>对照</th><th>偏好翻转/19</th><th>方向</th></tr><tr><td>固定原续弈，H→旧V截断</td><td>0</td><td>没有变</td></tr><tr><td>固定原续弈，H→新V截断</td><td>0</td><td>没有变</td></tr><tr><td>固定原续弈，去掉所有未来补分，只读截断当前分差</td><td>0</td><td>没有变</td></tr><tr><td>固定H截断，只改续弈完整链排序</td><td>7</td><td>6例资源→人物，1例人物→资源</td></tr></table><p>换用“历史Q最高人物链”参照，末端新V翻转3/19，续弈排序翻转9/19，后者方向为2例资源→人物、7例人物→资源。这说明续弈策略影响较大，但不能解释为新V策略总体更好，方向还取决于比较哪条人物路线。原MCTS包含自适应树内响应，受控P0是固定贪心续弈，两者不是精确历史轨迹重放。</p><h2>一个可重放例子：第50局首轮第2动</h2><p>差值均为“资源链−人物链”，正数偏向资源：静态H为-6.47，历史搜索Q为+3.44；原续弈到截断后H为+3.84，换新V截断仍为+3.98。只改续弈完整链排序、保留H截断后变为-9.49。这说明此例的翻转发生在到达截断以前的模拟走法，而非末端资源补分单独制造。该例用于解释机制，不是仅展示一个有利案例；全部19例见下表。</p><h2>当前价值网不能直接当动作策略</h2><p>在最初的同一对候选结束态上，静态H有13/19例偏向人物链；旧V只有6/19例，新V只有8/19例。把当前新价值网直接移到开局候选排序，并不会自然减少资源偏好。</p>'''
page+=f'<p>800对续弈的首次分歧均通过独立C++核验：分歧前状态和生成条件一致，原排序选择H更高的完整链，新排序选择新V更高的完整链。首次不同的完整链中，128对从包含人物动作变为不包含人物动作，反向仅6对；另有561对都是人物路线间切换、105对均非人物路线。它们是相关的模拟对，不能当作800局独立对战。</p><p>其中{summary["firstDivergenceRoundEndEndpoints"]}对涉及训练未覆盖的Round结束态；这也是不能直接部署该扰动策略的限制。所有控制结果都没有反事实终局真值。</p>'
page+='''<h2 id="cases">全部19例：参照静态H最高完整人物链</h2><p>所有差值为资源链−人物链。H0＝原续弈＋H截断；V旧0/V新0＝同一续弈末端改估值；H1＝只改续弈完整链排序＋H截断。每个受控值为16个共同世界的均值，不是实际终局分差。</p><section><table><tr><th>案例</th><th>种子/座位/历史版</th><th>静态H差</th><th>记录Q差</th><th>H0</th><th>V旧0</th><th>V新0</th><th>H1</th><th>V新1</th></tr>'''
for r in mechanisms['personH']['rows']:
 vals=[r['key'],f"{r['seed']}/{r['actor']}/{r['controller']}",r['static']['hand'],r['static']['recordedQ'],r['policy0']['hand'],r['policy0']['oldValue'],r['policy0']['newValue'],r['policy1']['hand'],r['policy1']['newValue']]
 page+='<tr>'+''.join('<td>'+esc(fmt(v) if isinstance(v,float) else v)+'</td>' for v in vals)+'</tr>'
page+='</table></section><p><a href="resource-case-comparisons.csv">两种人物参照的全量对照CSV</a> · <a href="candidate-rankings.csv">全部4735条已记录候选</a> · <a href="cutoff-scores.csv">1600个非终局截断的双方七项计分</a></p>'
for r in rs:
 chosen=r['candidates'][r['selectedIndex']];page+=f'<details><summary>{esc(r["key"])}：资源链与两个参照人物链</summary><p>实际资源链：{esc(path_text(chosen["path"]))}</p>'
 seen=set()
 for role in ['personQ','personH']:
  ix=r['bestCompletePersonQ'] if role=='personQ' else r['bestCompletePersonH'];c=r['candidates'][ix]
  page+=f'<p>{"记录Q最高" if role=="personQ" else "静态H最高"}人物链 #{ix}：{esc(path_text(c["path"]))}</p>'
  if ix in seen:continue
  seen.add(ix);delta=[a-b for a,b in zip(chosen['handTerms'],c['handTerms'])]
  page+='<table><tr><th>既有人工H的精确分项</th><th>资源链−人物链</th></tr>'+''.join('<tr><td>'+name+'</td><td>'+fmt(v)+'</td></tr>' for name,v in zip(terms,delta))+'</table>'
 page+=f'<p>已访首动作 {r["visitedFirstActions"]}/{r["firstActions"]}；原始根局面：<a href="{r["rootFile"]}">{esc(r["rootFile"])}</a>。候选完整路径、分数及排名见 <a href="bank.json">bank.json</a>。</p></details>'
page+='''<h2>还不能归因的部分</h2><ul><li>日志没有早期被剪掉的候选，不能排除更强人物路线没进入最终池。</li><li>原记录只保留聚合Q/N，没有每次模拟叶子、方差、初始边偏置及完整树内响应轨迹，无法把历史树内选择、采样分配和rollout逐项精确复原。</li><li>控制末端预测都不是反事实终局真值；“偏好改变”不能证明新走法更强，也不能证明原资源行动选错。</li><li>本数据来自旧的宏行动MCTS对战，正式默认A0是另一套beam搜索，不能将本次机制计数直接宣称为正式版根因。</li></ul><h2>下一处建议替换哪里</h2><p>优先针对 <code>rollout → planTurn → 已完成链排序/选择</code> 设计策略学习接口。先保持候选生成、合法动作和其余搜索不变，学习同一局面下完整行动链的相对优劣。当前标量V不直接搬作策略，更不新增“首轮派人奖励”。旧搜索Q/N只能作为有来源、不确定的教师信号，不能当作最优真值。</p><p>第三轮截断价值可继续保留为独立对照，但本诊断不支持把继续重训该末端价值作为首要工作。下一阶段若要判断是否真的改善棋力，需要另行确定公平对照；本次到离线定位为止。</p><h2 id="scores">固定旧样本10局：全部双方计分与回放</h2><p>下面是既有实际对局的C++终局计分；与前面的第三轮非终局模拟计分分开。没有挑最低分局。<a href="game-scores.csv">完整得分CSV</a>。</p><section><table><tr><th>局</th><th>种子</th><th>座位/历史版</th>'''+''.join('<th>'+x+'</th>' for x in labels)+'<th>总分</th><th>存档</th></tr>'
for g in bank['games']:
 for p in range(2):
  vals=[g['game'],g['seed'],f"{p}/{'new' if p==g['newSeat'] else 'old'}",*g['scores'][p],g['totals'][p]]
  page+='<tr>'+''.join('<td>'+esc(v)+'</td>' for v in vals)+f'<td><a href="{g["replay"]}">完整回放</a></td></tr>'
page+='</table></section><h2>核验与产物</h2>'
page+=f'<p>旧实际路径核对{bank["replayChecks"]}步，完整候选核对{bank["candidateActions"]}步，候选非法/揭牌混用错误0；全部1600条受控轨迹核对{probes["replayChecks"]}步，均停在第三轮初始。800对共同世界和首次分歧核验通过，重复固定工作量核验通过。正式规则与模型未变，无截图。</p>'
page+='''<p><a href="protocol.json">冻结范围</a> · <a href="diagnostic-freeze.json">执行文件哈希</a> · <a href="build.json">对应历史C++核心和权重来源</a> · <a href="bank.json">全部旧根和候选</a> · <a href="probes-summary.json">全部受控结果及轨迹文件名</a> · <a href="probe-audit.json">独立核验及首次分歧路径</a> · <a href="analysis.json">完整机器分析</a> · <a href="verification.json">独立汇总核验</a></p>'''
(root/'index.html').write_text(page)
status=read('status.json');status.update(status='complete',analysis='finished',independentAudit='passed',conclusion=analysis['conclusion'],finishedAt=datetime.datetime.now(datetime.timezone.utc).isoformat());(root/'status.json').write_text(json.dumps(status,ensure_ascii=False,indent=2))
files=['analysis.json','bank.json','protocol.json','build.json','diagnostic-freeze.json','probes-summary.json','probe-audit.json','index.html','game-scores.csv','candidate-rankings.csv','resource-case-comparisons.csv','cutoff-scores.csv']
manifest={'newCompleteGames':0,'newTrainingRuns':0,'files':[{'path':str((root/f).resolve()),'sha256':hashlib.sha256((root/f).read_bytes()).hexdigest()} for f in files],
 'probeTraces':[{'file':p['file'],'sha256':hashlib.sha256((root/p['file']).read_bytes()).hexdigest()} for p in probes['rawProbes']]}
(root/'artifact-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2))
print(json.dumps({'summary':summary,'report':str(root/'index.html'),'flips':{k:v['flips'] for k,v in mechanisms.items()}},ensure_ascii=False))
