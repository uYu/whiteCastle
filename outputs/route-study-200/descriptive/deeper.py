from stats import *
for g in d:
 g['dual']=sum(len(m['key'])==2 for m in g['moves'])
 g['tri']=sum(len(m['key'])==3 for m in g['moves'])
 g['acted']=sum(len(m['key'])>0 for m in g['moves'])
 g['involvement']=sum(g['allc'])
 g['nonturn']=[sum(u['after']['score'][i]-u['prior']['score'][i] for u in g['extra']) for i in range(7)]
 g['side_coup']=sum(u['after']['score'][5]-u['prior']['score'][5] for u in g['extra'] if u['a']['type']=='climb')
 g['side_own']=sum(u['after']['score'][5]-u['prior']['score'][5] for u in g['extra'] if u['a']['type']=='warrior')
 assert g['own']+g['coup']+g['side_own']+g['side_coup']==g['scores'][5]
 assert all(g['scores'][i]==g['nonturn'][i]+sum(m['gainvector'][i]for m in g['moves'])for i in range(7))
 for i,k in enumerate(groups):g[k]=g['scores'][i]
 for i,l in enumerate(L):g[l+'moves']=g['allc'][i]
 for r in [1,2,3]:
  g['mixed'+str(r)]=sum(len(m['key'])>=2 and m['round']==r for m in g['moves'])
  g['inside'+str(r)]=g['moves'][r*3-1]['ledger'][-1]['inside']
  g['garden'+str(r)]=len(g['moves'][r*3-1]['ledger'][-1]['garden'])
  g['strength'+str(r)]=sum(g['moves'][r*3-1]['ledger'][-1]['warrior'])
 g['in3']=int(g['inside']>=3)
 g['str3']=int(g['strength']>=3)
 g['ga3']=int(g['gcnt']>=3)
 g['full_mix']=sum(n>0 for n in g['allc'])
 g['turnwin']=int(g['margin']>0)
pairs=[]
for g,h in zip(d[:100],d[100:]):
 assert (g['seed'],g['id'],g['seat'])==(h['seed'],h['id'],h['seat'])
 pairs.append({k:h[k]-g[k]for k in h if isinstance(h[k],(int,float))}|{'seed':g['seed']})
def slope(a,f,k):
 x=avg(a,f); y=avg(a,k)
 ss=sum((v[f]-x)**2 for v in a)
 b=sum((v[f]-x)*(v[k]-y) for v in a)/ss
 z=collections.Counter()
 for v in a:z[v['seed']]+=(v[f]-x)*(v[k]-y-b*(v[f]-x))
 half=2.01*math.sqrt(len(z)/(len(z)-1)*(len(a)-1)/(len(a)-2)*sum(v*v for v in z.values()))/ss
 return [round(v,4)for v in (b,b-half,b+half)]
if __name__=='__main__':
 print('nonturn',sum(sum(g['nonturn'][4:])>0 for g in d),[sum(g['nonturn'][i]for g in d)for i in range(7)],{k:sum(g[k]for g in d) for k in ['coup','own','side_coup','side_own']})
 for k in ['alllead','within','full_mix','1lead','mix','mix3','inside','strength','garden']:
  print(k)
  fn={'alllead':lambda x:x['alllead'] if len(x['alllead'])==1 else 'tie','within':lambda x:(x['in3'],x['str3']),'full_mix':lambda x:x['full_mix'],'1lead':lambda x:x['1lead'] if len(x['1lead'])==1 else 'tie','mix':lambda x:min(max(1,x['mixed']),3),'mix3':lambda x:x['mixed1']+x['mixed2'],'inside':lambda x:(x['inside1'],),'strength':lambda x:(x['strength1'],),'garden':lambda x:(x['garden1'],)}[k]
  for key,a in grp(d,fn):print(key,desc(a,k=='mix'))
 for k in ['Cmoves','Wmoves','Gmoves','mixed','inside','strength','gcnt','acted','involvement','mixed1','mixed2','mixed3','in3','ga3','str3']:
  print(k,[slope(pairs,k,l)for l in ['won','total','margin']])
 for k,a in grp(pairs,lambda x:x['mixed']):print('mixed diff',k,desc(a))
 for i in [1,2,3]:
  for l,a in grp([m for m in moves if m['round']==i],lambda m:m['key']):print(i,l,len(a),avg(a,'gainpoint'),avg(a,'off'))
