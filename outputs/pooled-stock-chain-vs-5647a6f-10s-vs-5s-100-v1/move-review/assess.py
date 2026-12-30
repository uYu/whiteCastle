from review import *
D={(b,x['id'],x['ply']):x for b in P for x in jread(P[b]/'plan-audit/alternative.json')}
def group(k):
 x=D[k]
 if not x['n']:return '无'
 a,c=x['delta'],x['deltaAlt']
 if a>0 and c>0:return '推'
 if a<0 and c<0:return '拿'
 return '异'
def robust(k):
 x=D[k]
 return x['n'] and min(x['delta']-2*x['se'],x['deltaAlt']-2*x['seAlt'])>0
def number(k):
 x=D[k]
 return round(x['delta'],1)if x['n']else '-',round(x['deltaAlt'],1)if x['n']else '-'
if __name__=='__main__':
 print('robust',len([k for k in D if robust(k)]))
 for k in D:
  x=D[k];b,n,i=k
  if robust(k) or (b,n,i+1) in pure or (b,n,i-1) in pure or i==9:
   print(k,number(k),x['actualLabel'][:14],x['label'][:30],x['truncated'],R[k]['下一动派人或晋升'],R[k]['撤去正净增后'][:9],G[b,n]['net'])
 for r in [1,2,3]:
  L=[k for k in D if M[k]['round']==r];print(r,len(L),C(group(k)for k in L),sum(bool(robust(k))for k in L))
 for n,(i,t)in F.items():
  if t in ['拿进','进拿']:
   b=5 if t=='拿进' else 10;k=b,n,i;print(k,number(k),D[k]['label'][:23])
