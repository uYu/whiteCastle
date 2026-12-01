"""Statistical analysis of fixed C++ rollout matrices, never rules or search."""
import json
import math
import statistics
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT/'outputs/pruning-continuation-20261117'
SRC = ROOT/'outputs/main-action-search-trace-20261116'
bank = json.loads((OUT/'bank.json').read_text())

def load_rows(root,policy,first=0,end=256):
    rows=[]
    for world in range(first,end,8):
        path=OUT/'chunks'/f'r{root}-p{policy}-w{world}.json'
        if not path.is_file(): break
        rows.extend(json.loads(path.read_text())['rows'])
    return rows

def paired(xs):
    n=len(xs)
    if not n:return None
    mean=statistics.fmean(xs)
    se=statistics.stdev(xs)/math.sqrt(n) if n>1 else 0
    return {'n':n,'mean':mean,'mc95':[mean-1.96*se,mean+1.96*se]}

def pruning_replay(case,rows):
    count=len(case['plans']);active=list(range(count));eliminated={};sums=[0.0]*count
    for world,row in enumerate(rows[:case['worlds']]):
        n=world+1
        for i in active:sums[i]+=row['candidates'][i]['value']
        active.sort(key=lambda i:-sums[i]/n)
        best=active[0]
        if len(active)>2:
            kept=[]
            for i in active:
                worse=False
                if n>=6:
                    ds=[r['candidates'][best]['value']-r['candidates'][i]['value'] for r in rows[:n]]
                    mean=sum(ds)/n
                    variance=max(0,(sum(d*d for d in ds)-sum(ds)**2/n)/(n-1))
                    worse=mean>2.5*math.sqrt(variance/n)+1
                if len(kept)<2 or not worse:kept.append(i)
                else:eliminated[i]=n
            active=kept
    original={p['index']:p['eliminatedWorld'] for p in case['plans'] if p['eliminatedWorld']>=0}
    assert eliminated==original, f"Pruning replay differs for root {case['id']}: {eliminated} / {original}"
    assert set(active)=={p['index'] for p in case['plans'] if p['active']}
    assert abs(sums[active[0]]/case['worlds']-case['numericBestMean'])<1e-12
    return {'exact':True,'eliminatedCandidates':len(eliminated),'mainEliminated':sum(case['plans'][i]['publicMain'] for i in eliminated),'throughWorld':case['worlds']}

cases=[];all_prefix=[]
anchors_path=OUT/'anchors.json'
anchors=json.loads(anchors_path.read_text()) if anchors_path.is_file() else []
for c in bank:
    p0=load_rows(c['id'],0);plans=c['plans'];curves=[]
    for n in [6,12,24,48,64,96,128,192,256]:
        if len(p0)<n:continue
        means=[sum(row['candidates'][p['index']]['value'] for row in p0[:n])/n for p in plans]
        main=max((means[p['index']],-p['index']) for p in plans if p['publicMain'])
        other=max((means[p['index']],-p['index']) for p in plans if not p['publicMain'])
        curves.append({'worlds':n,'mainMean':main[0],'mainIndex':-main[1],'otherMean':other[0],'otherIndex':-other[1],'mainDeficit':other[0]-main[0]})
    prefix=[]
    for p in plans:
        if len(p0)<p['samples']:continue
        actual=sum(row['candidates'][p['index']]['value'] for row in p0[:p['samples']])
        check={'candidate':p['index'],'main':p['publicMain'],'n':p['samples'],'expected':p['sum'],'actual':actual,'exact':actual==p['sum']}
        prefix.append(check);all_prefix.append({'root':c['id'],**check})
    replay=pruning_replay(c,p0) if len(p0)>=c['worlds'] else None
    item={'id':c['id'],'seed':c['seed'],'turn':c['turn'],'sources':c['sources'],'sampledWorlds':len(p0),
          'originalMainCount':c['trialsMain'],'originalWorlds':c['worlds'],'curves':curves,'prefix':prefix,'pruningReplay':replay,'policies':{},'traceSummary':{}}
    anchor=next((x for x in anchors if x['root']==c['id']),None)
    if anchor and len(p0)==256:
        item['anchors']=anchor;mi=anchor['main']['index'];oi=anchor['other']['index']
        baseline={row['world']:{p['candidate']:p for p in row['candidates']} for row in p0[128:256]}
        base_diff=[baseline[w][mi]['value']-baseline[w][oi]['value'] for w in range(128,256)]
        for policy in [0,1,2,3]:
            raw=p0[128:256] if policy==0 else load_rows(c['id'],policy,128,256)
            if len(raw)!=128:continue
            rows={row['world']:{p['candidate']:p for p in row['candidates']} for row in raw}
            main=[rows[w][mi] for w in range(128,256)];other=[rows[w][oi] for w in range(128,256)]
            for w in range(128,256):
                for i in [mi,oi]:
                    assert rows[w][i]['prefixOwn']==baseline[w][i]['prefixOwn']
                    assert rows[w][i]['prefixOpponent']==baseline[w][i]['prefixOpponent']
            ds=[m['value']-o['value'] for m,o in zip(main,other)]
            own_delta=[sum(m['own'])-sum(o['own']) for m,o in zip(main,other)]
            opp_delta=[sum(m['opponent'])-sum(o['opponent']) for m,o in zip(main,other)]
            item['policies'][str(policy)]={'mainMinusOther':paired(ds),'changeVersusP0':paired([x-y for x,y in zip(ds,base_diff)]),
                'ownScoreDifference':paired(own_delta),'opponentScoreDifference':paired(opp_delta),
                'mainOwnScores':[statistics.fmean(m['own'][i] for m in main) for i in range(7)],
                'otherOwnScores':[statistics.fmean(m['own'][i] for m in other) for i in range(7)],
                'mainOpponentScores':[statistics.fmean(m['opponent'][i] for m in main) for i in range(7)],
                'otherOpponentScores':[statistics.fmean(m['opponent'][i] for m in other) for i in range(7)],
                'mainFinalPieces':[statistics.fmean(m['ownSummary']['pieces'][i] for m in main) for i in range(4)],
                'otherFinalPieces':[statistics.fmean(m['ownSummary']['pieces'][i] for m in other) for i in range(4)],
                'mainPrefixOwnScores':[statistics.fmean(m['prefixOwn'][i] for m in main) for i in range(7)],
                'otherPrefixOwnScores':[statistics.fmean(m['prefixOwn'][i] for m in other) for i in range(7)]}
        trace_summary={};first_divergences=[]
        for policy in [0,1]:
            files=list((OUT/'traces').glob(f"r{c['id']}-p{policy}-*.json"));stats=Counter()
            for file in files:
                data=json.loads(file.read_text());candidate=data['candidate'];is_main=candidate==mi
                role='main' if is_main else 'other';steps=data['row']['candidates'][0]['steps']
                stats[f'{role}Traces']+=1;stats[f'{role}Segments']+=len(steps)
                stats[f'{role}Fallbacks']+=sum(step['fallback'] for step in steps)
                stats[f'{role}RootActorMainActions']+=sum(a['type'] in ['garden','warrior','gate','climb'] for step in steps if step['actor']==c['actor'] for a in step['path'])
            trace_summary[str(policy)]=dict(stats)
        for candidate in [mi,oi]:
            for world in [128,144,160,176,192,208,224,240]:
                fs=[OUT/'traces'/f"r{c['id']}-p{p}-c{candidate}-w{world}.json" for p in [0,1]]
                if not all(f.is_file() for f in fs):continue
                aa,bb=[json.loads(f.read_text())['row']['candidates'][0]['steps'] for f in fs]
                for index,(a,b) in enumerate(zip(aa,bb)):
                    if (a['round'],a['turn'],a['actor'],a['phase'],a['path'])!=(b['round'],b['turn'],b['actor'],b['phase'],b['path']):
                        assert (a['round'],a['turn'],a['actor'],a['phase'],a['beforeOwn'],a['beforeOpponent'])==(b['round'],b['turn'],b['actor'],b['phase'],b['beforeOwn'],b['beforeOpponent'])
                        first_divergences.append({'candidate':candidate,'main':candidate==mi,'world':world,'segment':index,'actor':a['actor'],'rootActor':a['actor']==c['actor'],'round':a['round'],'turn':a['turn'],'p0Fallback':a['fallback'],'p1Fallback':b['fallback'],'p0Path':a['path'],'p1Path':b['path']});break
        item['traceSummary']=trace_summary;item['firstDivergences']=first_divergences
        anchor_rows=load_rows(c['id'],1,128,256)
        other_main=[p['index'] for p in plans if p['publicMain'] and p['index']!=mi]
        all_rows=load_rows(c['id'],'1all',128,256) if other_main else []
        if len(anchor_rows)==128 and (not other_main or len(all_rows)==128):
            merged={row['world']:{p['candidate']:p for p in row['candidates']} for row in anchor_rows}
            for row in all_rows:
                for p in row['candidates']:merged[row['world']][p['candidate']]=p
            deeper_main=[]
            for p in plans:
                if not p['publicMain']:continue
                i=p['index'];ds=[]
                for w in range(128,256):
                    assert merged[w][i]['prefixOwn']==baseline[w][i]['prefixOwn']
                    assert merged[w][i]['prefixOpponent']==baseline[w][i]['prefixOpponent']
                    ds.append(merged[w][i]['value']-merged[w][oi]['value'])
                deeper_main.append({'candidate':i,'mainMinusFrozenOther':paired(ds)})
            deeper_main.sort(key=lambda p:-p['mainMinusFrozenOther']['mean'])
            baseline_main=[]
            for p in plans:
                if p['publicMain']:
                    i=p['index'];ds=[baseline[w][i]['value']-baseline[w][oi]['value'] for w in range(128,256)]
                    baseline_main.append({'candidate':i,'mainMinusFrozenOther':paired(ds)})
            baseline_main.sort(key=lambda p:-p['mainMinusFrozenOther']['mean'])
            item['allMainDeeper']={'candidates':deeper_main,'best':deeper_main[0],
                'baselineBestSameWorlds':baseline_main[0],
                'anyObservedMeanAboveOther':any(p['mainMinusFrozenOther']['mean']>0 for p in deeper_main),
                'selectionCaution':'Best chosen on these heldout worlds; its interval is descriptive, not selection-adjusted.'}
    cases.append(item)
complete=all(c['sampledWorlds']==256 and len(c['policies'])==4 and 'allMainDeeper' in c and len(c.get('firstDivergences',[])) for c in cases)
summary={'complete':complete,'newGames':0,'oldCases':5,'p0CandidateWorlds':sum(c['sampledWorlds']*len(b['plans']) for c,b in zip(cases,bank)),
    'historicalPrefixChecks':len(all_prefix),'historicalPrefixExact':sum(c['exact'] for c in all_prefix),
    'historicalMainPrefixChecks':sum(c['main'] for c in all_prefix),'historicalMainPrefixExact':sum(c['main'] and c['exact'] for c in all_prefix),
    'exactPruningReplays':sum(bool(c['pruningReplay']) for c in cases),
    'scope':'Monte Carlo and continuation-policy sensitivity within the frozen candidate pools. Confidence intervals quantify paired sampling variation only, not policy bias or true game-theoretic value.'}
(OUT/'analysis.json').write_text(json.dumps({'summary':summary,'cases':cases},ensure_ascii=False,indent=2))
print(json.dumps({'summary':summary,'cases':[{'id':c['id'],'worlds':c['sampledWorlds'],'last':c['curves'][-1] if c['curves'] else None,'policies':{k:v['mainMinusOther'] for k,v in c['policies'].items()}} for c in cases]},ensure_ascii=False))
