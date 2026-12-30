import assert from 'node:assert/strict';
import {formatAction} from '../src/game/action-labels.ts';

export function openingRows(game, states) {
  const end=game.moves[0].firstStep;
  const calls=game.decisions.filter(d=>d.step<end);
  const drafts=calls.filter(d=>d.action.type==='draft');
  assert.equal(drafts.length,2);
  return drafts.map((first,index)=>{
    const own=calls.filter(d=>d.seat===first.seat);
    assert.equal(own[0],first);
    const labels=own.map(d=>formatAction(states[d.step],d.action).label);
    const moves=game.moves.filter(d=>d.seat===first.seat);
    assert.equal(moves.length,9);
    const t=first.draft;
    if(t){
      assert.equal(t.rollouts,t.responses*(t.screen*t.packages+(t.train+t.validate)*t.finalists));
      assert.equal(t.pickIndex,first.action.index);
      assert.equal(t.cards,3-index);
    }
    const times=own.filter(x=>x.diagnostics.allowanceMs>0);
    for(let i=1;i<times.length;i++)assert(times[i].diagnostics.remainingMs<times[i-1].diagnostics.remainingMs);
    const player=states[end].players[first.seat];
    const stock=['food','iron','pearl','coin','seal'].map(k=>player[k]);
    return {id:game.id,seed:game.seed,role:first.version,seat:first.seat,order:index+1,stock,
      options:states[first.step].starts.map(x=>x.name),card:labels[0],labels,stat:t,
      ms:own.reduce((s,x)=>s+x.elapsedMs,0),cache:own.slice(1).filter(x=>x.diagnostics.cacheHit).length,
      firstTurn:moves[0].labels.join(' → '),firstPure:moves[0].resource,
      r1Pure:moves.slice(0,3).filter(m=>m.resource).length,r1Main:moves.slice(0,3).filter(m=>m.main).length,
      third:moves[2].projection,total:game.totals[first.seat],win:game.winner===first.seat,
      net:game.totals[first.seat]-game.totals[1-first.seat],scores:game.scores[first.seat],
      replay:game.replayPath};
  });
}

// Summary is descriptive until both games of all 50 pairs have been replayed.
export function openingSummary(rows, summary) {
  const groups=[];
  const average=(data,k)=>data.reduce((n,p)=>n+Number(p[k]),0)/data.length;
  for(const order of [1,2])for(const role of ['after','before']){
    const data=rows.filter(r=>r.role===role && r.order===order);
    assert.equal(data.length,summary.pairCount);
    groups.push({order,role,n:data.length,wins:data.filter(r=>r.win).length,net:average(data,'net'),
      first:data.filter(r=>r.firstPure).length,pure:data.reduce((n,r)=>n+r.r1Pure,0),
      main:data.reduce((n,r)=>n+r.r1Main,0),third:average(data,'third'),total:average(data,'total'),
      ms:average(data,'ms')});
  }
  const strata=['先选牌不同','先选牌相同，起始资源不同','先选结果相同，后选结果不同','两席的牌与资源均相同']
    .map(label=>({label,seeds:[],wins:0,meanMargin:0}));
  const paired=[];
  const sameStock=(a,b)=>a.stock.every((n,i)=>n===b.stock[i]);
  for(const pair of summary.pairs){
    const [a,b]=pair.games.map(id=>rows.filter(r=>r.id===id).sort((x,y)=>x.order-y.order));
    assert.equal(a.length,2);
    assert.equal(b.length,2);
    assert.deepEqual(a[0].options,b[0].options);
    const byOrder=[a,b].sort((x,y)=>Number(y[0].role==='after')-Number(x[0].role==='after'));
    const games=byOrder.map(player=>{
      const mine=player.find(r=>r.role==='after');
      return {id:mine.id,order:mine.order,won:mine.win,net:mine.net,cards:player.map(r=>r.card),
        stock:player.map(r=>r.stock),replay:mine.replay};
    });
    assert.deepEqual(games.map(g=>g.order),[1,2]);
    const first=a[0].card!==b[0].card,second=a[1].card!==b[1].card;
    const differentStock=!sameStock(a[0],b[0]) || !sameStock(a[1],b[1]);
    const category=first?'首选牌不同':second?'仅第二张牌不同':differentStock?'选牌相同，资源不同':'牌与资源均相同';
    paired.push({seed:pair.seed,category,first,second,differentStock,games,wins:games.filter(g=>g.won).length,net:pair.meanMargin});
    const group=strata[a[0].card!==b[0].card?0:!sameStock(a[0],b[0])?1:
      a[1].card!==b[1].card || !sameStock(a[1],b[1])?2:3];
    group.seeds.push(pair.seed);
    group.wins+=[...a,...b].filter(x=>x.role==='after' && x.win).length;
    group.meanMargin+=pair.meanMargin;
  }
  for(const s of strata)if(s.seeds.length)s.meanMargin/=s.seeds.length;
  const buckets=[
    ['首选牌不同',paired.filter(p=>p.first)],
    ['首选相同，第二张不同',paired.filter(p=>!p.first && p.second)],
    ['任一选牌不同（合计）',paired.filter(p=>p.first || p.second)],
    ['两张牌相同，资源不同',paired.filter(p=>!p.first && !p.second && p.differentStock)],
    ['牌与资源均相同',paired.filter(p=>!p.first && !p.second && !p.differentStock)],
    ['全部开局',paired]
  ].filter(([,data])=>data.length).map(([label,data])=>{
    const [both,split,neither]=[2,1,0].map(n=>data.filter(p=>p.wins===n).length);
    const wins=both*2+split,losses=neither*2+split;
    return {label,n:data.length,both,split,neither,wins,losses,winRate:wins/(wins+losses),
      firstWins:data.filter(p=>p.games[0].won).length,secondWins:data.filter(p=>p.games[1].won).length,
      avg:average(data,'net')};
  });
  assert.equal(buckets.at(-1).wins,summary.summaries.find(x=>x.role==='after').wins);
  const switched=strata[0].seeds.length;
  const after=rows.filter(r=>r.role==='after');
  const times=after.map(r=>r.ms).sort((a,b)=>a-b);
  const timing={mean:average(after,'ms'),min:times[0],max:times.at(-1),
    median:(times[Math.floor((times.length-1)/2)]+times[Math.floor(times.length/2)])/2,
    maxPackages:Math.max(...after.map(r=>r.stat.packages))};
  const eligible=after.filter(x=>x.stat.validate>=3).length;
  const changed=after.filter(x=>x.stat.screenIndex!==x.stat.pickIndex).length;
  const complete=summary.gamesVerified===100 && summary.pairCount===50 && summary.verifiedScoreComponents===1400;
  const improved=summary.summaries.find(s=>s.role==='after').wins>50 && summary.interval[0]>0;
  const recommended=complete && !summary.baselineDuel ? (improved?'after':'before') : null;
  return {groups,strata,paired,buckets,switched,eligible,changed,timing,recommended,
    policy:summary.baselineDuel?'本次直接对比新老基线，选牌与后续搜索均有差异。分组无法单独估计选牌的贡献。':'100 局核验完后，联动选牌超过 50 胜且按开局换座配对的净分 95% 区间下限大于 0 时推荐采用。其余情况保留原选牌。两种方案都使用动态复评版走骰子。'};
}

export function openingReport({rows,summary,names,esc,table,csv,components,relative}) {
  const s=summary.opening;
  const order=n=>n===1?'先选牌 · 后行动':'后选牌 · 先行动';
  const signed=v=>(v>0?'+':'')+v.toFixed(2);
  const cols=['局','种子','版本','顺序','可选牌','选中组合','起始奖励与兑换','起始粮食','起始铁','起始珍珠母','起始钱币','起始印章','起始方案','对手牌数','初筛批数','探索批数','验证批数','选牌与起始资源 ms','首动','首动纯拿','首轮纯拿','首轮派人或晋升','第三动投影','净分','结果',...components,'总分','回放'];
  csv('opening.csv',cols,rows.map(r=>[r.id,r.seed,names[r.role],order(r.order),r.options.join(' / '),r.card,r.labels.slice(1).join(' → '),...r.stock,
    r.stat?.packages,r.order===1?r.stat?.responses:0,r.stat?.screen,r.stat?.train,r.stat?.validate,r.ms.toFixed(1),r.firstTurn,+r.firstPure,
    r.r1Pure,r.r1Main,r.third,r.net,r.win?'胜':'负',...r.scores,r.total,relative+r.replay]));
  csv('opening-pairs.csv',['种子','换座差异','首选牌不同','第二张不同','联动方胜局','联动方场均净分',
    ...['联动方先选','联动方后选'].flatMap(x=>['局号','第一张','第二张','先选资源','后选资源','联动方胜负','联动方净分','回放'].map(k=>x+' · '+k))],
    s.paired.map(p=>[p.seed,p.category,+p.first,+p.second,p.wins,p.net,...p.games.flatMap(g=>[
      g.id,...g.cards,...g.stock.map(q=>q.join('/')),g.won?'胜':'负',g.net,relative+g.replay])]));
  const conclusion=summary.baselineDuel ? '联动选牌与动态复评已作为新基线。' : s.recommended ? '推荐新基线采用动态复评版，搭配'+(s.recommended==='after'?'联动选牌。':'原选牌。') : '阶段数据，等全部 50 组换座对局核验完再作选择。';
  const intro=summary.baselineDuel?'新基线用联动选牌和动态复评，老基线全程使用 5647a6f。':'双方从首次骰子行动起使用同一份动态复评版。';
  return '<h2 id="opening">初始选牌与首轮表现</h2><p><strong>'+conclusion+'</strong> '+s.policy+'</p>'+
    '<details><summary>联动选牌如何选，实测用了多久</summary>'+
    '<p>选牌和领取起始奖励共用 5 秒。首次搜索分配 4.4 秒，保留 0.6 秒用于可能发生的重规划。核心计时包含领取和兑换，平均 '+
    (s.timing.mean/1000).toFixed(3)+' 秒，中位数 '+(s.timing.median/1000).toFixed(3)+' 秒，最长 '+(s.timing.max/1000).toFixed(3)+' 秒。</p>'+
    '<p>先枚举每张可选牌与合法资源、兑换组合，合并同一张牌下到达相同局面的方案。本轮单次最多有 '+s.timing.maxPackages+
    ' 种。初筛约用三成时间，每张牌至少保留一个方案。先选最多保留 4 种，后选最多 5 种。</p>'+
    '<p>先选时，分别给对手剩余的两张牌找一套起始分配。比较双方行动后继续模拟到终局，先求每种对手选牌下的净分估计，再给较低的估计 75% 权重、较高的 25%。后选时对手起手已知，直接比较各方案的净分。最后冻结后续走法，换新情景复评。复评至少 3 批才使用该阶段的结果。</p></details>'+
    '<p>'+intro+summary.pairCount+' 组中，面对相同三张牌时两版首选不同的有 '+s.switched+
    ' 组。联动选牌完成至少 3 批独立复评的有 '+s.eligible+' 局，最终选择和初筛首选不同的有 '+s.changed+
    ' 局。后选者面对的剩余牌可能不同。第三动投影按该动结束时的局面计分。</p>'+
    table(['顺序','版本','胜场','场均净分','首动纯拿','首轮纯拿','首轮派人或晋升','第三动投影均分','终局均分','平均选牌毫秒'],
      s.groups.map(g=>[order(g.order),names[g.role],g.wins+' / '+g.n,signed(g.net),g.first,g.pure,g.main,g.third.toFixed(2),g.total.toFixed(2),Math.round(g.ms)]))+
    '<h3 id="pairs">换座后初始选牌不同的对局</h3><p>以下均从 '+esc(names.after)+' 的视角统计，每个开局包含两局。比较同一选牌顺序拿到的组合。只改变资源分配不算换牌。同分时按终局顺位判胜。</p>'+
    table(['口径','开局对数','胜负','胜率','双胜','各胜一局','双负','先选胜局','后选胜局','场均净分'],
      s.buckets.map(g=>[g.label,g.n,g.wins+' 胜 '+g.losses+' 负',(100*g.winRate).toFixed(1)+'%',g.both,g.split,g.neither,g.firstWins,g.secondWins,signed(g.avg)]))+
    '<p><a href="opening-pairs.csv">下载每对开局的选牌、资源、胜负和回放路径</a>　资源顺序为粮食、铁、珍珠母、钱币、印章。</p>'+
    '<details><summary>逐对查看先后选牌与胜负</summary>'+table(['种子','差异','联动方先选局','第一张 → 第二张','联动方结果','联动方后选局','第一张 → 第二张','联动方结果'],
      s.paired.map(p=>[p.seed,p.category,...p.games.flatMap(g=>['<a href="'+g.replay+'">'+g.id+'</a>',esc(g.cards.join(' → ')),(g.won?'胜 ':'负 ')+g.net])]))+'</details>'+
    '<h3>同一开局，换座后从哪里开始不同</h3>'+
    table(['最早差异','开局数','联动选牌胜场','联动选牌场均净分'],s.strata.filter(g=>g.seeds.length)
      .map(g=>[g.label,g.seeds.length,g.wins+' / '+(2*g.seeds.length),signed(g.meanMargin)]))+
    '<p>按开局中最早出现的差异分组。首轮资源比较包括粮、铁、珍珠母、钱和印章，在选牌奖励结算完毕后取值。相同开局也可能因限时搜索的批数不同而走出不同结果。分组仅用于诊断。</p>'+
    '<p><a href="opening.csv">下载选牌、起始资源、第一动与终局七项得分</a></p>'+
    '<details><summary>逐局初始组合及首动</summary>'+table(['局','选牌次序','策略','选中组合','起始选择','第一动','首轮纯拿','净分','回放'],
      rows.map(r=>[r.id,order(r.order),names[r.role],esc(r.card),esc(r.labels.slice(1).join(' → ')),esc(r.firstTurn),r.r1Pure,r.net,'<a href="'+r.replay+'">回放</a>']))+'</details>';
}
