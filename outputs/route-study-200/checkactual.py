from explore import *
def loadact():
 rows=collections.defaultdict(list)
 for f in base.glob('real?.log'):
  for line in f.open():
   a=list(map(int,line.split(' ',27)[:27]));t,i,j,s,k,no,w,salt,width,real,first=a[:11]
   v=idx[t,i,j];assert s==v['seat']
   sc=[sum(a[11:18]),sum(a[18:25])]
   d=sc[s]-sc[1-s]
   rows[t,i,j].append([width,d,int(d>0 or (d==0 and first==s)),real,k,sc[s],a[25]])
 for key,a in rows.items():
  if len(a)!=12:continue
  x=idx[key]
  x['sim'][10]=dict(net=avg(a,1),win=avg(a,2),score=avg(a,5),n8=avg(a[::2],1),n16=avg(a[1::2],1),kind=a[0][4],same=sum(y[3]==x['k']for y in a),steps=a[0][6])
def same(x):
 return 10 in x['sim'] and x['sim'][10]['kind']==x['k'] and x['sim'][10]['same']==12
loadact()
if __name__=='__main__':
 print('all',sum(10 in x['sim']for x in M),'same',sum(same(x)for x in M))
 for k,a in grouped([x for x in M if same(x)],lambda x:x['k']if x['k'] in [0,1,2,4] else 8):
  print('actual',k,len(a))
  for j in [1,2,4,8]:
   if j==k:continue
   print(j,compare(a,j,10),[(r,compare(b,j,10)[:3]) for r,b in grouped(a,lambda x:x['r'])])
 for k,a in grouped([x for x in M if same(x) and x['k']in singles and 8 in x['sim']and late(x)],lambda x:(x['sim'][8]['gain']-x['gain']>=3,x['r'])):
  print('mix gain',k,compare(a,8,10))
