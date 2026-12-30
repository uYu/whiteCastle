from explore import *
for ii in [3,6]:
 a=roundrows(ii)
 print('ROUND',ii//3+1)
 print('inside',c.Counter(x['inc']for x in a),'yard',c.Counter(x['yard']for x in a))
 for cut in [1,2,3]:
  def G(x):return mask(x['nextms'][:cut])
  print('num moves',cut)
  for k,cat in [('W','inc'),('G','garden'),('C','yard')]:
   for q,L in sorted(gp(a,lambda x:(x[cat]>=(1 if ii==3 else 2))).items()):
    sub=gp(L,lambda x:k in G(x))
    print(k,cat,q,*[stats(sub[i])[:9]if sub[i] else '-'for i in (True,False)])
 print('absent')
 for k in ['W','G','C']:
  absent=[x for x in a if k not in x['p']]
  print(k,len(absent))
  show(absent,lambda x:k in x['n'])
 print('strict')
 show(a,lambda x:(x['prev']=='C',x['nxt']=='C',x['n']=='CWG'))
