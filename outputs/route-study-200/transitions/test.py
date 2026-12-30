from explore import *
import random
def compare(a,f):
 z=gp(a,f)
 if len(z)!=2:return
 print([(i,len(q),sum(v['win']for v in q),*[round(av(q,k),2)for k in ('score','margin','gap','future','net')]) for i,q in sorted(z.items())])
 for col in ['score','margin','win','net','future']:
  delta=av(z[True],col)-av(z[False],col)
  v=c.Counter()
  for x in a:
   q=z[f(x)]
   v[x['seed']]+=(1 if f(x)else -1)*(x[col]-av(q,col))/len(q)
  ci=2.01*math.sqrt(sum(u*u for u in v.values())*len(v)/(len(v)-1))
  print(col,*[round(v,3)for v in (delta,delta-ci,delta+ci)])
 print('timed')
 for t,q in gp(a,lambda x:x['t']).items(): print(t,[(i,len(k),sum(v['win']for v in k),*[round(av(k,j),2)for j in ('score','net')])for i,k in sorted(gp(q,f).items())])
 print('pairs')
 same=[]
 for q in gp(a,lambda x:x['id']).values():
  if len(q)<2 or f(q[0])==f(q[1]):continue
  l,m=sorted(q,key=f)
  same.append({k:m[k]-l[k]for k in ('score','win','net','gap','margin','future')})
 if same:print(len(same),[round(av(same,k),2)for k in same[0]])
def w2(x):return 'W' in mask(x['nextms'][:2])
def cwg(x):return x['n']=='CWG'
if __name__=='__main__':
 a=roundrows(3);b=roundrows(6)
 for title,L,f in [('second early W with court in',[x for x in a if x['inc']>=1],w2),('r1 no W with court in',[x for x in a if x['inc']>=1 and x['yard']==0],w2),('r1 no W whole r2',[x for x in a if x['yard']==0],lambda x:'W'in x['n']),('r1 no G then garden',[x for x in a if x['garden']==0],lambda x:'G'in x['n']),('r2 cwg',a,cwg),('r3 if inside>=2 early W',[x for x in b if x['inc']>=2],w2),('r3 if inside>=2 and no W before', [x for x in b if x['inc']>=2 and x['yard']==0],w2)]:
  print(title);compare(L,f)
