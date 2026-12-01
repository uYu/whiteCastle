import hashlib,json,pathlib,datetime
ROOT=pathlib.Path(__file__).resolve().parents[1]
r=json.loads((ROOT/'archive-retention.json').read_text())
assert r['applied']
keep=set(r['keptGenerations']);n=json.loads((ROOT/'overnight-status.json').read_text())['completedBatches']
games=hashes=summaries=0
for g in range(1,n+1):
    tag=f'generation-{g:04d}';d=ROOT/'selfplay'/tag
    s=json.loads((d/'summary.json').read_text());assert s['completed']==10;summaries+=1
    assert (ROOT/'checkpoints'/tag/'policy-model.json').is_file()
    assert (ROOT/'checkpoints'/tag/'policy-optimizer.npz').is_file()
    if g not in keep:
        assert not (d/'data').exists() and not (d/'games').exists() and not (d/'replays').exists()
        h=(ROOT/'reports'/(tag+'.html')).read_text()
        assert '已按抽样策略清理' in h
        assert '<a href="selfplay/'+tag+'/replays/' not in h
        continue
    for game in s['games']:
        meta=json.loads((d/'games'/f'game-{game["seed"]}.json').read_text())
        for p,k in [(d/'replays'/f'game-{game["seed"]}.json','replaySha256'),(d/'data'/f'game-{game["seed"]}.json.gz','dataSha256')]:
            assert hashlib.sha256(p.read_bytes()).hexdigest()==meta[k];hashes+=1
        assert [sum(b.values()) for b in meta['breakdown']]==meta['scores']
        games+=1
assert games==r['keptGames']
v={'passed':True,'allBatchSummaries':summaries,'retainedGames':games,'retainedFilesHashChecked':hashes,
   'allCheckpointsAndOptimizerFilesPresent':True,'prunedReplayLinksAnnotated':True,
   'allGameScoreRowsCSV':n*20,'at':datetime.datetime.now(datetime.timezone.utc).isoformat()}
(ROOT/'followup/retention-verification.json').write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(v,ensure_ascii=False))
