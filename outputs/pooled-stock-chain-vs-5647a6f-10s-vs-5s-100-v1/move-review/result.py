from stats import *
E={(a['b'],a['n'],a['i']):a for a in jread(Path('effects.json'))}
Z={(int(a['b']),int(a['n']),int(a['i'])):{k:int(v)for k,v in a.items()} for b in P for a in rows('menu%d.csv'%b)}
def people(arr):return [tuple(a.items())for a in arr if a['type'] in ['warrior','gate','garden','climb']]
def common(k):
 a=people(E[k]['alt']);n=people(E[k]['nextPath']);return len(a)>0 and len(n)>0 and a==n
def debut(k):
 x=Z.get(k)
 if not x or x['size']!=x['prior'] or x['played']==-1:return '未匹配'
 if x['alt']==-1:return '没进'
 if x['done']!=x['worlds']or x['active']!=x['activeNow']:return '无法复原'
 if x['rankAlt']==0:return '消除'
 if x['rankPlay']>0 and x['rankPlay']<x['rankAlt']:return '靠后'
 return '靠前'
def cost(k):return G[k[:2]]['net']
if __name__=='__main__':
 print(len(Z),C(debut(k)for k in D if group(k)=='推'))
 for k in D:
  if robust(k) or k in [(10,60,1),(10,84,2)]:
   x=E[k];z=Z.get(k,{})
   print(k,debut(k),z.get('rankPlay'),z.get('rankAlt'),z.get('worlds'),common(k),x['begin']['dice'],x['begin']['res'],x['end']['res'],x['after']['res'],x['begin']['score'],x['end']['score'],x['after']['score'])
 print('same actions',C(group(k)for k in E if common(k)),[k for k in E if common(k)and group(k)=='推'])
 print('same types',C(group(k)for k in E if people(E[k]['alt'])and [a[0] for a in people(E[k]['alt'])]==[a[0]for a in people(E[k]['nextPath'])]))
 print('first stage',[(k,number(k),Z[k]['rankPlay'],Z[k]['rankAlt'],Z[k]['worlds'])for k in Z if group(k)=='推' and debut(k) in ['没进','消除','靠后']])
