from compare import *
for j in range(2):
 m=M[j];g=G[j]; print(V[j])
 for k,subset in [('all',g),('>=2',[q for q in g if q['two']]),('consec',[q for q in g if q['consec']]),('3+',[q for q in g if q['pure']>=3]),('exact2',[q for q in g if q['pure']==2]),('exact1',[q for q in g if q['pure']==1]),('zero',[q for q in g if q['pure']==0])]:
  print(k,len(subset),total(subset,'win'),round(mean(subset,'net'),2),round(mean(subset,'score'),2))
 print('adj across', [sum(p['resource'] and q['resource'] for p,q in zip(m[i::9],m[i+1::9])) for i in range(8)])
 for k in (1,2,3,6):
  turns=m[k-1::9]
  print(k, 'nextmain',sum(y['main'] and x['resource']for x,y in zip(turns,m[k::9])),'median worlds',st.median(x['worlds']for x in turns) if 'worlds' in turns[0]else '-')
  if j:
   print('   (added,rescued)',[(sum(x[a]for x in turns if x['resource']),total(turns,a))for a in ('chainWin','rescuedWin')])
print('paired net',st.median([y['net']-x['net'] for x,y in zip(*G)]))
print('biggest',sorted([(y['net']-x['net'],x['id']) for x,y in zip(*G)])[-8:])
print('head/tail',[(sum(y['net']-x['net'] for x,y in zip(*G)if a<y['id']<=a+50),sum(y['win']-x['win'] for x,y in zip(*G)if a<y['id']<=a+50))for a in [0,50]])
