from pathlib import Path
import json,csv,statistics as st, math,collections,html
out=Path(__file__).resolve().parent
read=lambda f:json.loads(f.read_text())
fields=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
rows=[]
for t,label in [(5,'5s'),(10,'10s-vs-5s')]:
 d=out.parent/f'baseline-opening-vs-5647a6f-{label}-100-v1'
 s=read(d/'summary.json')
 assert s['gamesVerified']==100 and s['verifiedScoreComponents']==1400
 for i in range(1,101):
  g=read(d/f'games/game-{i}.json')
  replay=d/g['replayPath']
  assert len(read(replay)['actions'])==g['actionsVerified'] and g['hashes']==s['hashes']
  for role in ('新','老'):
   seat=g['candidateSeat']^(role=='老')
   m=[u for u in g['moves'] if u['seat']==seat]
   rounds=[u['round']for u in m if u['resource']]
   scores=g['scores'][seat]
   assert len(m)==9 and len(scores)==7 and sum(scores)==g['totals'][seat]
   rows.append(dict(t=t,i=i,role=role,seed=g['seed'],seat=seat,n=len(rounds),win=int(g['winner']==seat),score=sum(scores),opp=g['totals'][1-seat],margin=sum(scores)-g['totals'][1-seat],main=sum(u['main']for u in m),rounds=rounds,steps=[j for j,u in enumerate(m,1)if u['resource']],link='../'+d.name+'/'+g['replayPath'],**dict(zip(fields,scores))))
 for role,r in zip(('新','老'),s['summaries']):
  a=[x for x in rows if x['t']==t and x['role']==role]
  assert sum(x['n']for x in a)==r['pure'] and sum(x['win']for x in a)==r['wins']
new=rows[::2]; old=rows[1::2]
def avg(a,k):return st.mean(x[k]for x in a)
def describe(a):
 return [len(a),sum(x['win']for x in a),*[round(avg(a,k),2)for k in ['win','score','opp','margin','main',*fields]]]
def groups(a,fn):
 q=collections.defaultdict(list)
 for x in a:q[fn(x)].append(x)
 return sorted(q.items())
def slope(a,k):
 mx=avg(a,'n'); my=avg(a,k)
 ss=sum((x['n']-mx)**2 for x in a)
 b=sum((x['n']-mx)*(x[k]-my) for x in a)/ss
 z=collections.Counter()
 for x in a:z[x['seed']]+=(x['n']-mx)*(x[k]-my-b*(x['n']-mx))
 half=2.01*math.sqrt(len(z)/(len(z)-1)*(len(a)-1)/(len(a)-2)*sum(v*v for v in z.values()))/ss
 return [round(v,4)for v in (b,b-half,b+half)]
pairs=[]
for x,y in zip(new[:100],new[100:]):
 assert all(x[k]==y[k]for k in ('i','seed','seat'))
 pairs.append(dict(seed=x['seed'],**{k:y[k]-x[k]for k in ['n','win','score','opp','margin','main',*fields]}))
if __name__=='__main__':
 for name,a in [('新',new),('5',new[:100]),('10',new[100:]),('老',old),('配对',pairs)]:
  print(name,[(k,slope(a,k)) for k in ('win','score','margin')])
  for key,v in groups(a,lambda x:x['n']):print(key,describe(v)[:14 if name=='新' else 7])
 for key,v in groups(new,lambda x:tuple(x['rounds'])):print(key,describe(v)[:7])
 print('relative')
 for k,a in groups([dict(x,d=x['n']-y['n'])for x,y in zip(new,old)],lambda x:(x['d']>0)-(x['d']<0)): print(k,describe(a)[:7])
 print('paired',[(k,slope(pairs,k))for k in fields+['main']])
