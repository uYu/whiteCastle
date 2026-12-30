import json,math,csv,statistics as st
from pathlib import Path
from collections import Counter,defaultdict
home=Path(__file__).resolve().parent
root=home.parent.parent/'route-search-vs-opening-5s-100-v1'
s=json.load((root/'summary.json').open())
G=[];M=[]
for g in s['games']:
 d=json.load((root/f"games/game-{g['id']}.json").open())
 for h in g['entries']:
  ms=[m for m in d['moves'] if m['version']==h['role']]
  assert sum(x['resource']for x in ms)==h['pure']and len(ms)==9
  G.append(h)
  for j,m in enumerate(ms):
   nextm=ms[j+1]if j<8 else None
   M.append(dict(h,ply=j+1,round=m['round'],take=m['resource'],has=j<8,main=m['main'],next=nextm and nextm['main'],nextpure=nextm and nextm['resource'],other=nextm and nextm['other']and not nextm['main'],next2=any(x['main']for x in ms[j+1:j+3]),m=m,nm=nextm))
def ci(rows,fn):
 def est(rs):
  a=[[x for x in rs if x['role']==role]for role in ['after','before']]
  return fn(a[0])-fn(a[1])
 t=est(rows)
 b=[est([x for x in rows if x['seed']!=sd]) for sd in sorted({x['seed']for x in G})]
 se=math.sqrt(49/50*sum((v-st.mean(b))**2 for v in b))
 return [round(v,3)for v in [t,t-2.0096*se,t+2.0096*se]]
for role in ['after','before']:
 gs=[x for x in G if x['role']==role]
 m=[x for x in M if x['role']==role]
 a=[x for x in m if x['take']]
 print(role,sorted(Counter(x['pure']for x in gs).items()))
 for i in [0,1,2]:
  r=[x for x in gs if min(2,x['pure'])==i];print(i,len(r),sum(x['win']for x in r),round(st.mean(x['total']for x in r),2))
 print('by ply',Counter(x['ply']for x in a))
 for i in [0,1,2,3]:
  f=[x for x in a if not i or x['round']==i]
  b=[x for x in f if x['has']]
  c=[x for x in b if x['ply']<8]
  print(i,'n',len(f),len(b),'next main',sum(x['next']for x in b),'non-main',sum(not x['next']for x in b),'nextpure',sum(x['nextpure']for x in b),'next2',sum(x['next2']for x in c),len(c),'other',sum(x['other']for x in b))
 print('order non-main',Counter((x['ply'],x['nextpure'],x['other'])for x in a if x['has']and not x['next']))
 print('other when no pure',sum(x['next']for x in m if not x['take']and x['has']),len([x for x in m if not x['take']and x['has']]))
 print('nongain',sum(not x['main'] and not x['take']for x in m))
 print('nomain nonpure',[(x['id'],x['ply'],x['nm']['labels'][:3])for x in a if x['has']and not x['next'] and not x['nextpure']][:4])
 print('after pure avg resource gain',[round(st.mean(x['m']['end']['resources'][k]-x['m']['start']['resources'][k]for x in a),2)for k in range(5)])
 print('after pure avg resource spend next',[round(st.mean(x['nm']['spent'][k]for x in a if x['has']),2)for k in range(5)])
for i in [0,1,2,3]:
 print(i,'take',ci([x for x in M if not i or x['round']==i],lambda a:st.mean(x['take']for x in a)),'next',ci([x for x in M if x['has'] and x['take'] and (not i or x['round']==i)],lambda a:st.mean(x['next']for x in a)))
print('more equal less',Counter((g['entries'][0]['pure']>g['entries'][1]['pure'])-(g['entries'][0]['pure']<g['entries'][1]['pure'])for g in s['games']))
for ix in [-1,0,1]:
 r=[g for g in s['games']if ((g['entries'][0]['pure']>g['entries'][1]['pure'])-(g['entries'][0]['pure']<g['entries'][1]['pure']))==ix]
 print(ix,len(r),sum(g['entries'][0]['win']for g in r),round(st.mean(g['margin']for g in r),2))
