"""Audit goal alignment using frozen logs only; no searches or rule implementation."""
import hashlib
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
SRC=ROOT/'outputs/opening-joint-20261117'
OUT=ROOT/'outputs/opening-joint-intent-audit-20261117'
OUT.mkdir(exist_ok=True)
main_types={'garden','warrior','gate','climb'}
resources=[];examples=[]
for seed in [41600,41601,41602,41603,41604]:
    d=json.loads((SRC/f'branches/joint-{seed}.json').read_text())
    root=json.loads((SRC/f'roots/seed-{seed}.json').read_text())
    times={t['step']:t for t in d['timings']}
    for actor in [0,1]:
        t=next(t for t in d['timings'] if t['phase']=='draft' and t['actor']==actor)
        c=t['candidates'][t['diagnostics']['chosen']];path=c['example']
        starts=[i for i,a in enumerate(path) if a['type']=='place']
        end=next((i for i,a in enumerate(path) if a['type']=='next'),len(path))
        assert len(starts)==6
        groups=[path[start:starts[i+1] if i+1<len(starts) else end] for i,start in enumerate(starts)]
        # First-round order alternates until all six dice actions finish.
        # All example actions have already passed the C++ replay checker.
        own=[any(a['type'] in main_types for a in g) for i,g in enumerate(groups) if root['order'][i%2]==actor]
        examples.append({'seed':seed,'actor':actor,'status':'last logged scenario, not an executable policy commitment',
                         'sampleMainPattern':own,'actualMainPattern':[m['main'] for m in d['macros'] if m['actor']==actor]})
    for m in d['macros']:
        if not m['resource']:continue
        t=times[m['startStep']];candidates=t['candidates'];assert t['diagnostics']['root']>=0
        eligible=[c for c in candidates if any(a['type'] in main_types for a in c['path'])]
        chosen=candidates[t['diagnostics']['chosen']]
        assert not any(a['type'] in main_types for a in chosen['path'])
        resources.append({'seed':seed,'actor':m['actor'],'ownAction':m['turn']//2+1,
            'publicMainPrefixes':len(eligible),'visitedPublicMainPrefixes':sum(c['visits']>0 for c in eligible),
            'chosenCandidate':chosen['index'],'chosenVisits':chosen['visits'],'chosenMean':chosen['mean'],
            'source':f'../opening-joint-20261117/branches/joint-{seed}.json'})
assert len(resources)==9
assert sum(r['publicMainPrefixes']>0 for r in resources)==8
summary={'newGames':0,'newSearches':0,'resourceOnlyActions':9,'withMainPrefixes':8,
    'withVisitedMainPrefixes':sum(r['visitedPublicMainPrefixes']>0 for r in resources),
    'implementationMismatch':'Terminal score drives UCT; final selection uses visits. Opening-main linkage/independent-preparation count is neither an eligibility condition nor a selection objective.',
    'planningMismatch':'Only the current macro prefix is cached. A root edge example is its last completed Monte Carlo trajectory, not a certified/adopted complete three-action policy.',
    'scopeCaution':'A missing public-main prefix does not prove no legal main continuation exists. Main prefixes stop at the first unknown reveal, per the C++ generator.',
    'status':'v1 is a joint-search prototype, not an implementation validated for the requested linkage objective; do not promote as such.'}
(OUT/'analysis.json').write_text(json.dumps({'summary':summary,'resourceCases':resources,'draftExamples':examples},ensure_ascii=False,indent=2))
(OUT/'manifest.json').write_text(json.dumps({'analysis.json':hashlib.sha256((OUT/'analysis.json').read_bytes()).hexdigest()},indent=2))
print(json.dumps(summary,ensure_ascii=False))
