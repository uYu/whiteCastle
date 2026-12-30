from checkactual import *
assert all(same(x)for x in M)
arr=collections.defaultdict(dict)
for f in sorted(base.glob('again?.log')):
 for l in f.open():
  a=list(map(int,l.split(' ',27)[:27]))
  t,i,j,s,k,no,w,salt,width,real,first=a[:11]
  assert s==idx[t,i,j]['seat'] and k==real
  sc=[sum(a[11:18]),sum(a[18:25])]
  d=sc[s]-sc[1-s]
  arr[t,i,j,no][w,width]=(d,int(d>0 or(d==0 and first==s)),sc[s])
cases=[]
for (t,i,j,v),a in arr.items():
 if v==10:continue
 b=arr[t,i,j,10]
 assert len(a)==len(b)==24 and a.keys()==b.keys()
 x=idx[t,i,j];y=x['sim'][v]
 df=[a[k][0]-b[k][0]for k in a]
 pair=[st.mean(a[w,h][0]-b[w,h][0]for w in range(40,52))for h in (32,64)]
 cases.append(dict(x=x,v=v,u=x['k'],seed=x['seed'],r=x['r'],first=y['net']-x['sim'][10]['net'],diff=st.mean(df),dw=st.mean(a[k][1]-b[k][1]for k in a),ds=st.mean(a[k][2]-b[k][2]for k in a),lo=pair[0],hi=pair[1],dual=min(pair)>0,freq=sum(z>0 for z in df)))
cases.sort(key=lambda z:-z['diff'])
assert len(cases)==142 and len(arr)==259
if __name__=='__main__':
 for fn in [lambda z:0,lambda z:(z['u'],z['v']),lambda z:z['r'],lambda z:z['v']]:
  for k,a in grouped(cases,fn):
   print(k,len(a),sum(x['diff']>0 for x in a),sum(x['dual']for x in a),*[round(avg(a,q),2) for q in ['first','diff','dw']])
 for z in [x for x in cases if x['dual']][:15]:
  x=z['x']
  print(x['t'],x['id'],x['ply'],x['k'],x['sim'][z['v']]['kind'],round(z['diff'],2),z['freq'],x['net'],x['gain'],x['sim'][z['v']]['gain'],x['inside'],x['yard'])
