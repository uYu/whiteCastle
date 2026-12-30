from assess import *
U={(int(z['b']),int(z['n']),int(z['i'])):{a:int(v) for a,v in z.items() if a.startswith('need')or a=='units'} for z in rows('units.csv')}
X={}
for line in open('cross.jsonl'):
 a=json.loads(line);k=a['b'],a['n'],a['i'];s,t=a['scores'];X.setdefault(k,[{},{}])[a['policy']].setdefault(a['w'],[]).append(sum(s)-sum(t))
X={k:[st.mean(z[1]-z[0]for z in d.values()) for d in v]for k,v in X.items()}
def nxt(k):return k[:2]+(k[2]+1,)
def role(k):return M[k]['labels'][0].split(' → ')[-1]
def deps(k):return (U[k]['need1']>0,M[nxt(k)]['main'] if k[2]<9 else None)
if __name__=='__main__':
 print(len(U),len(X))
 for b in P:
  ks=[k for k in D if k[0]==b]
  print(b,C(deps(k)for k in ks),C(group(k)for k in ks),sum(bool(robust(k))for k in ks))
  for field in ['need1','need2','needEnd','needScore']:
   z=[k for k in ks if k[2]<9 or field not in ['need1','need2']];print(field,len(z),sum(U[k]['units']for k in z),sum(U[k][field]for k in z),C(U[k][field]for k in z))
 for k in sorted(X):
  b,n,i=k
  print(k,'实战推进−拿',*[round(x,1)for x in X[k]],'结果',G[5,n]['net'],G[10,n]['net'],'推进',label(M[15-b,n,i])[:30])
 print('rollout',C(tuple(1 if x>0 else -1 if x<0 else 0 for x in v)for v in X.values()))
 for f in [lambda k:deps(k),lambda k:role(k)=='御菊井',lambda k:D[k]['sameDie'],lambda k:k[2]]:
  for t in sorted(set(f(k)for k in D),key=str):
   z=[k for k in D if f(k)==t];print(t,len(z),C(group(k)for k in z),sum(bool(robust(k))for k in z))
