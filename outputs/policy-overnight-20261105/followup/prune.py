"""Explicitly authorized retention of ~1/10 of this completed run's self-play files."""
import datetime, html, json, pathlib, re, shutil, sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT/'followup'
analysis = json.loads((OUT/'analysis.json').read_text())
assert json.loads((ROOT/'overnight-status.json').read_text())['status'] == 'complete'
assert json.loads((ROOT/'swanlab.json').read_text())['status'] == 'finished'
keep = set(analysis['retention']['keptGenerations'])
n = analysis['completedBatches']
assert {1,2,n} <= keep
plan = []
for g in range(1,n+1):
    d = ROOT/'selfplay'/f'generation-{g:04d}'
    assert d.is_dir() and not d.is_symlink()
    if g in keep:
        assert len(list((d/'replays').glob('game-*.json'))) == 10
        assert len(list((d/'data').glob('game-*.json.gz'))) == 10
        continue
    assert (d/'summary.json').is_file()
    for f in d.rglob('*'):
        assert not f.is_symlink()
        if f.is_file() and f.name not in {'summary.json','batch-plan.json','policy-input.json','retention.json'}:
            assert f.suffix in {'.json','.gz','.wasm','.npz'}
            plan.append({'path':str(f.relative_to(ROOT)),'bytes':f.stat().st_size})
manifest = OUT/'cleanup-files.jsonl'
with manifest.open('w') as f:
    for item in plan: f.write(json.dumps(item)+'\n')
result = {'userRequest':'Delete intermediate game data, or keep 1/10 for analysis',
          'scope':'Only selfplay files of non-retained generations; all model/optimizer checkpoints untouched',
          **analysis['retention'], 'plannedFiles':len(plan),'plannedBytes':sum(x['bytes'] for x in plan),
          'manifest':str(manifest),'applied':False,'diskFreeBefore':shutil.disk_usage(ROOT).free}
(OUT/'cleanup-plan.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print(json.dumps({k:v for k,v in result.items() if k != 'keptGenerations'},ensure_ascii=False),flush=True)
if '--apply' not in sys.argv: raise SystemExit(0)
deleted = 0
for i,item in enumerate(plan):
    f = ROOT/item['path']
    assert f.is_relative_to(ROOT/'selfplay') and f.stat().st_size == item['bytes']
    f.unlink(); deleted += item['bytes']
    if i and i % 100000 == 0: print(f'deleted {i} files',flush=True)
notice = '<p style="padding:12px;background:#fff1c8">存档已按用户要求抽样：每十批保留一批完整对局，另保留首两批与末批。此批详细轨迹与重放已清理，逐局七项得分仍完整保留。<a href="followup/index.html">训练结果与清理记录</a></p>'
for g in range(1,n+1):
    if g in keep: continue
    d = ROOT/'selfplay'/f'generation-{g:04d}'
    for sub in ['data','games','replays']:
        if (d/sub).exists(): (d/sub).rmdir()
    (d/'retention.json').write_text(json.dumps({'detailRetained':False,'reason':'User-authorized 1-in-10 retention','scores':'summary.json'},ensure_ascii=False)+'\n')
    report = ROOT/'reports'/f'generation-{g:04d}.html'
    s = report.read_text()
    s = re.sub(r'<a href="selfplay/generation-\d+/replays/[^"]+">(.*?)</a>',r'<span>\1（已按抽样策略清理）</span>',s)
    s = s.replace('</h1>','</h1>'+notice,1)
    report.write_text(s)
result.update(applied=True,deletedFiles=len(plan),deletedBytes=deleted,diskFreeAfter=shutil.disk_usage(ROOT).free,
              completedAt=datetime.datetime.now(datetime.timezone.utc).isoformat())
(ROOT/'archive-retention.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
for name in ['overnight.html','overnight-reports.html']:
    p = ROOT/name
    s = p.read_text().replace('保留全部逐项计分与重放','保留全部逐项计分；详细对局与重放按十分之一抽样保留')
    s = s.replace('</h1>','</h1><p style="padding:12px;background:#fff1c8"><a href="followup/index.html">查看训练结果与存档清理情况</a>：全部得分汇总保留；完整对局保留约十分之一。</p>',1)
    p.write_text(s)
print(json.dumps({k:v for k,v in result.items() if k != 'keptGenerations'},ensure_ascii=False),flush=True)
