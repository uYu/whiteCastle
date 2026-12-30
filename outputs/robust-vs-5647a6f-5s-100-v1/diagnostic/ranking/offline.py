from pathlib import Path
import json,csv,math,statistics as st,collections,random
ROOT=Path(__file__).resolve().parents[2]
out=Path(__file__).resolve().parent
def read(path):return json.loads((ROOT/path).read_text())
def code(a):
    color=['coral','black','white'].index(a['color'])
    slot=['room0','room1','room2','room3','room4','well','outside0','outside1','domain-coral','domain-black','domain-white'].index(a['space'])
    return ((color*2)+['left','right'].index(a['side']))*11+slot
records=[]
for i in range(1,101):
    g=read(f'games/game-{i}.json')
    if 31<=i<=40: continue
    replay=read(g['replayPath'])
    decisions={d['step']:d for d in g['decisions']}
    j=0
    for k,m in enumerate(g['moves']):
        if m['version']!='after':continue
        j+=1
        if j%3==0:continue
        reply=g['moves'][k+1]
        assert reply['version']=='before' and reply['round']==m['round']
        a,=[a for a in replay['actions'][reply['firstStep']:reply['endStep']] if a['type']=='place']
        d=decisions[m['firstStep']]['diagnostics']
        freq={x:n for x,n in d['robustForecast'] if x<66}
        label=code(a)
        records.append(dict(id=i,seed=g['seed'],ply=j,pure=m['resource'],freq=freq,label=label))
seeds=sorted(set(t['seed'] for t in records))
assert len(seeds)==45 and len(records)==540
def feats(t,k):
    h=t['freq'];f=h[k];N=sum(h.values())
    r=sum(n>f for n in h.values())
    die,spot=divmod(k,11);color,side=divmod(die,2)
    return [(0,math.log(f/N)),(1,f/N),(2,int(r==0)),(3,1/(1+r)),
            (4,sum(n for j,n in h.items() if j//11==die)/N),
            (5,sum(n for j,n in h.items() if j%11==spot)/N),
            (6+spot,1),(17+color,1),(20+side,1)]
def dot(w,f):return sum(w[k]*x for k,x in f)
def fit(train):
    data=[[(feats(t,k),float(t['label']==k)) for k in t['freq']] for t in train if t['label'] in t['freq']]
    w=[0.]*22
    for it in range(64):
        g=[-0.015*x for x in w]
        for row in data:
            scores=[math.exp(dot(w,f))for f,y in row];z=sum(scores)
            for sc,(f,y) in zip(scores,row):
                c=(y-sc/z)/len(data)
                for k,x in f:g[k]+=c*x
        for i in range(len(w)):w[i]+=0.6*g[i]
    return w
def test(row,w):
    h=row['freq'];y=row['label']
    methods={'raw':h,'uniform':{k:1 for k in h},'rerank':{k:math.exp(dot(w,feats(row,k))) for k in h}}
    result={k:row[k] for k in ('id','seed','ply','pure','label')}
    result.update(covered=int(y in h),missing=int(not h))
    for prefix,s in methods.items():
        top=max(s.values(),default=0)
        best=[k for k in s if s[k]==top]
        result[prefix+'_top']=' '.join(map(str,best))
        result[prefix+'_first']=int(bool(best) and y==best[0])
        result[prefix+'_top3']=min(1,max(0,3-sum(n>s[y] for n in s.values()))/sum(n==s[y] for n in s.values())) if y in s else 0
        result[prefix+'_tie']=int(len(best)>1)
        result[prefix+'_win']=int(y in best)
        result[prefix+'_hits']=1/len(best) if y in best else 0
        result[prefix+'_conf']=top/sum(s.values()) if s else None
        result[prefix+'_prob']=s.get(y,0)/sum(s.values()) if s else None
        result[prefix+'_loss']=-math.log(s[y]/sum(s.values())) if y in s else None
    return result
rows=[]
for fold in range(5):
    vs=set(seeds[fold*9:fold*9+9]);train=[t for t in records if t['seed'] not in vs]
    w=fit(train)
    for t in records:
        if t['seed'] in vs:rows.append(dict(fold=fold,**test(t,w)))
def summary(rows):
    valid=[r for r in rows if r['covered']]
    result=dict(n=len(rows),missing=sum(r['missing'] for r in rows),covered=len(valid))
    for method in ['raw','rerank','uniform']:
        m=method+'_'
        result[method]=dict(first=sum(r[m+'first']for r in rows),top3=sum(r[m+'top3']for r in rows),hits=sum(r[m+'hits']for r in rows),ties=sum(r[m+'tie']for r in rows),win=sum(r[m+'win']for r in rows),confidence=st.mean(r[m+'conf']for r in valid),logloss=st.mean(r[m+'loss']for r in valid))
    paired=collections.Counter()
    for r in rows:paired[r['seed']]+=r['rerank_hits']-r['raw_hits']
    rng=random.Random(762)
    size=collections.Counter(r['seed'] for r in rows)
    boot=[]
    for _ in range(5000):
        sample=rng.choices(seeds,k=len(seeds))
        denom=sum(size[x]for x in sample)
        if denom:boot.append(sum(paired[x]for x in sample)/denom)
    boot.sort()
    result['fixed_prediction_cluster_bootstrap95']=[boot[int(len(boot)*p)]for p in (.025,.975)]
    result['changed_top']=sum(r['raw_top']!=r['rerank_top']for r in rows)
    result['improved']=sum(r['raw_hits']<r['rerank_hits']for r in rows)
    result['worsened']=sum(r['raw_hits']>r['rerank_hits']for r in rows)
    result['byfold']=[round(sum(r['rerank_hits']-r['raw_hits'] for r in rows if r['fold']==f),3)for f in range(5)]
    return result
summarydata={name:summary(r)for name,r in [('all',rows),('pure',[r for r in rows if r['pure']]),('others',[r for r in rows if not r['pure']])]}
print(summarydata)
with (out/'predictions.csv').open('w',encoding='utf-8-sig') as f:
    wr=csv.DictWriter(f,fieldnames=list(rows[0]));wr.writeheader();wr.writerows(rows)
(out/'metrics.json').write_text(json.dumps(summarydata,indent=2))
