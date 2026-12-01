import csv, datetime, hashlib, html, json, math, pathlib, statistics

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / 'followup'
LABELS = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁']
status = json.loads((ROOT/'overnight-status.json').read_text())
assert status['status'] == 'complete'
rows = []
accepted = rejected = restored_errors = step_errors = chain_errors = kl_errors = nonfinite = 0
previous_hash = None
step = 0
with (OUT/'all-game-scores.csv').open('w', newline='', encoding='utf-8-sig') as f:
    writer = csv.writer(f)
    writer.writerow(['批次','种子','席位',*LABELS,'总分'])
    for line in (ROOT/'overnight-batches.jsonl').open():
        e = json.loads(line)
        g = e['generation']
        assert g == len(rows)+1 and len(e['scores']) == 10
        m = json.loads(pathlib.Path(e['metricsPath']).read_text())
        ok = m.get('updateAccepted', True)
        accepted += ok
        rejected += not ok
        step += ok
        step_errors += m['optimizerStep'] != step
        restored_errors += m['optimizerRestored'] != (g > 1)
        if previous_hash is not None:
            chain_errors += previous_hash != m['inputModelSha256']
        previous_hash = m['outputModelSha256']
        kl_errors += ok and m['weightedKLOldToNew'] > .003+1e-12
        for k in ['gradientNorm','totalParameterDeltaL2','weightedKLOldToNew','normalizedEntropy','rootNormalizedEntropy']:
            nonfinite += not math.isfinite(m[k])
        totals, components = [], []
        for game in e['scores']:
            for seat in [0,1]:
                b = game['breakdown'][seat]
                assert set(b) == set(LABELS)
                assert sum(b.values()) == game['scores'][seat]
                vals = [b[k] for k in LABELS]
                writer.writerow([g,game['seed'],seat,*vals,game['scores'][seat]])
                totals.append(game['scores'][seat]); components.append(vals)
        row = {'generation':g,'meanScore':statistics.mean(totals),'scoreMin':min(totals),'scoreMax':max(totals),
               'components':[statistics.mean(x[i] for x in components) for i in range(7)],
               'accepted':ok, 'optimizerStep':m['optimizerStep'], 'normalizedEntropy':m['normalizedEntropy'],
               'rootNormalizedEntropy':m['rootNormalizedEntropy'], 'kl':m['weightedKLOldToNew'],
               'rootKL':m['weightedRootKLOldToNew'], 'totalVariation':m['weightedProbabilityTotalVariation'],
               'gradientNorm':m['gradientNorm'],'parameterDeltaL2':m['totalParameterDeltaL2'],
               'positiveAdvantageChange':m['positiveAdvantageChosenProbabilityChange'],
               'negativeAdvantageChange':m['negativeAdvantageChosenProbabilityChange']}
        rows.append(row)
assert len(rows) == status['completedBatches']
n = len(rows)
keep = {1,2,n} | {g for g in range(1,n+1) if g % 10 == 0}
def window(lo,hi):
    r = rows[lo-1:hi]
    return {'start':lo,'end':hi,'games':len(r)*10,
            **{k:statistics.mean(x[k] for x in r) for k in ['meanScore','normalizedEntropy','rootNormalizedEntropy','kl','rootKL','gradientNorm']},
            'components':dict(zip(LABELS,[statistics.mean(x['components'][i] for x in r) for i in range(7)])),
            'accepted':sum(x['accepted'] for x in r)}
windows = [window(1,100),window(1,1000),window(3001,4000),window(6001,7000),window(9001,10000),window(n-999,n),window(n-99,n)]
latest = ROOT/'checkpoints'/f'generation-{n:04d}'/'policy-model.json'
assert hashlib.sha256(latest.read_bytes()).hexdigest() == previous_hash
result = {'completedBatches':n,'games':n*10,'startedAt':status['startedAt'],'finishedAt':status['finishedAt'],
          'elapsedHours':status['elapsedMs']/3600000,'acceptedUpdates':accepted,'rejectedUpdates':rejected,
          'optimizerStep':step,'latestModelSha256':previous_hash,'latestCheckpoint':str(latest.parent),
          'integrity':{'scoreTotalsChecked':n*20,'optimizerStepErrors':step_errors,'optimizerRestoreErrors':restored_errors,
                       'modelHashChainErrors':chain_errors,'klLimitErrors':kl_errors,'nonfiniteScalars':nonfinite,
                       'finalModelFileHashVerified':True},
          'windows':windows,'maximumAcceptedKL':max(x['kl'] for x in rows if x['accepted']),
          'retention':{'rule':'Every tenth batch, plus first two verified batches and the final batch',
                       'keptBatches':len(keep),'keptGames':len(keep)*10,'keptGenerations':sorted(keep),
                       'allGameScoresRetained':True,'allCheckpointsRetained':True},
          'limits':'Fresh seeds and a changing self-play opponent; descriptive training distribution, not a controlled playing-strength estimate.'}
(OUT/'analysis.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
(OUT/'batch-metrics.json').write_text(json.dumps(rows,ensure_ascii=False,separators=(',',':'))+'\n')
print(json.dumps({k:v for k,v in result.items() if k != 'retention'},ensure_ascii=False,indent=2))
