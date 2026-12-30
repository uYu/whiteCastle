from compare import *
stock=[read(p/'plan-audit/stock.json') for p in [T,C]]
def metrics(sub):
 r=[x for x in sub if x['nextMain']!=None]
 return [len(sub),len({x['id']for x in sub}),len(r),total(r,'nextMain'),total(r,'nextPure'),total(r,'byNext'),total(r,'byTwo'),sum(x['minScores']['units']==x['units']for x in sub)]
for j in range(2):
 t=stock[j]; print(V[j],'total games hasNext nextMain nextPure byNext byTwo all')
 for k in range(1,10):print(k,metrics([x for x in t if x['ply']==k]))
 for k in [1,2,3]:print('R',k,metrics([x for x in t if x['round']==k]))
 for ks in [[1,2],[1,2,4,5,7,8],[3,6],[1,2,4,5,6,7,8],list(range(1,10))]:print(ks,metrics([x for x in t if x['ply']in ks]))
 print('2x in 1st',collections.Counter(collections.Counter(x['id']for x in t if x['round']==1).values()))
 print('1 to 3 back to back',[(x['id'],x['ply'])for x in t if x['round']==1 and x['nextPure']])
 print('games any first round seq', len({x['id']for x in t if x['ply']in [1,2]and x['nextPure']}))
 print('65',[(x['ply'],x['byNext'],x['kind'],x.get('blockedPly')) for x in t if x['id']==65])
