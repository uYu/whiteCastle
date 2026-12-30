from data import *
n,nc=loadsim()
pref=read(base/'prefixes.json')
for x in M:
 for k,s in x['sim'].items():
  p=pref[f"{x['t']}-{x['id']}-{x['ply']}-{s['kind']}"]
  s.update(p)
  s['add']=p['strength']-x['yard']
  s['gain']=sum(p['pts'])-sum(x['before'])
  s['ds']=[a-b for a,b in zip(p['pts'],x['before'])]
def sub(q,k,l):
 return [x for x in M if k in x['sim'] and l in x['sim'] and q(x)]
def late(x):return x['r']>1
def atgate(x):return x['sim'][1]['ds'][4]==1
def gap(x,u,v):return x['sim'][u]['gain']-x['sim'][v]['gain']
def first(g,r,lo,hi):
 return next((1 if m['k']==r else 2 for m in g['m'][lo-1:hi]if m['k']&r),0)
if __name__=='__main__':
 for k,a in grouped(G,lambda x:x['lead']):print(k,summary(a),[round(avg(a,lambda x:x['sc'][i]),2)for i in range(7)])
 print('total',summary(G),[round(avg(G,lambda x:x['sc'][i]),2)for i in range(7)])
 for aa,r,lo,hi in [([g for g in G if g['m'][3]['inside']>=1 and not g['m'][3]['w']],2,4,5),([g for g in G if not g['m'][3]['g']],4,4,6),([g for g in G if g['m'][6]['inside']>=2],2,7,8)]:
  for k,a in grouped(aa,lambda x:first(x,r,lo,hi)):print(r,lo,k,summary(a))
 for u,v in [(2,1),(4,1),(8,1),(1,4),(2,4)]:
  print('PAIR',u,v)
  for k,a in grouped(sub(lambda x:True,u,v),lambda x:(x['r'],x['prev']==v)):
   if k[1]:print(k,compare(a,u,v))
  for k,a in grouped(sub(late,u,v),lambda x: (-1 if gap(x,u,v)<0 else 0 if gap(x,u,v)<3 else 3)):
   print('gap',k,compare(a,u,v))
  if v==1:
   for k,a in grouped(sub(late,u,v),lambda x:(atgate(x),x['sim'][u]['ds'][5]>=6 if u==2 else x['sim'][u]['kind'])):print('gate',k,compare(a,u,v))
 for k,a in grouped(sub(late,2,1),lambda x:(x['r'],x['sim'][2]['ds'][5]>=6)):print('war',k,compare(a,2,1))
 for k,a in grouped(sub(late,8,1),lambda x:(x['r'],x['sim'][8]['kind'])):print('mix',k,compare(a,8,1))
 for k,a in grouped(sub(lambda x:x['r']==1,4,1),lambda x:(x['g']>0,atgate(x))):print('g',k,compare(a,4,1))
 for k,a in grouped(sub(lambda x:x['r']==1,4,1),lambda x:(x['ply'],x['g']>0)):print('g',k,compare(a,4,1))
 print('mix compare to best pure')
 for k,a in grouped([x for x in M if 8 in x['sim']],lambda x:x['r']):
  print(k,len(a),cluster(a,lambda x:x['sim'][8]['net']-max(v['net']for j,v in x['sim'].items()if j!=8)))
