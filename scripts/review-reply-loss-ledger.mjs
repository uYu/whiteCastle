import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { formatAction } from '../src/game/action-labels.ts';

const source=resolve('outputs/mcts-reply-ab-v1');
const out=resolve('outputs/mcts-reply-loss-review-v1/ledger');
const read=name=>JSON.parse(readFileSync(join(source,name),'utf8'));
const save=(name,value)=>writeFileSync(join(out,name),JSON.stringify(value,null,2)+'\n');
const sha=b=>createHash('sha256').update(b).digest('hex');
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const sub=(xs,ys)=>xs.map((x,i)=>x-ys[i]);
const columns=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const goods=['food','iron','pearl','coin','seal'];
const number=x=>x>0?'+'+x:String(x);
const keys=['courtiers','warriors','gardeners'];
const kinds=['家臣','武士','园丁'];
const role=(seat,own)=>seat===own?'新版':'旧版';
const pieceLabel=(s,k,index,p)=>k===0?'家臣 '+(index+1):k===1?s.yards[p].cost+' 铁演武场':s.gardens[p].name;
const reference=readFileSync(join(source,'rules.wasm'));
assert.equal(sha(reference),read('mcts-build.json').rulesHash);
const rules=await instantiateCore(reference);
mkdirSync(join(out,'replays'),{recursive:true});
const scoreRows=[], atomicRows=[], pieceRows=[], ledgerRows=[], reports=[];
function csv(file,columns,rows) {
  const quote=v=>'"'+String(v??'').replaceAll('"','""')+'"';
  writeFileSync(join(out,file),'\uFEFF'+[columns,...rows].map(r=>r.map(quote).join(',')).join('\n')+'\n');
}
function resources(s,seat){return goods.map(r=>s.players[seat][r]);}
function heading(round,turn,type){return type==='opening'?'开局选牌':type==='gardens'?'第'+round+'轮庭园结算':'第'+round+'轮第'+(turn+1)+'动';}
function balance(matrix,own){return sub(matrix[own],matrix[1-own]);}
function die(state,a){
  const dice=state.bridges[a.color];
  return a.side==='left'?dice[0]:dice.at(-1);
}
// Remove one piece in a reporting-only terminal copy and ask the referee for
// that piece's own category. A courtier's effect on warriors has its own row.
function individual(s,seat,k,index) {
  const other=structuredClone(s);
  other.players[seat][keys[k]].splice(index,1);
  return rules.scores(s)[seat][4+k]-rules.scores(other)[seat][4+k];
}
for(let id=1;id<=10;id++) {
  const g=read('games/game-'+id+'.json'),own=g.candidateSeat;
  if(g.winner===own)continue;
  const replay=read(g.replayPath), replayFile='replays/game-'+id+'.json';
  copyFileSync(join(source,g.replayPath),join(out,replayFile));
  let s=newGame(replay.config),scores=rules.scores(s),cur=null;
  const initialScores=scores,segments=[],steps=[],personnel=[],direct=[],denials=[];
  const states=[s];
  const pieces=Array.from({length:2},()=>[[],[],[]]);
  const fresh=(type,round,turn,step,seat)=>({
    type,round,turn,step,seat,role:type==='die'?role(seat,own):null,label:heading(round,turn,type),
    before:scores,resourceStart:[resources(s,0),resources(s,1)],steps:[],personnel:[],gardenEligibility:[]});
  for(const [i,a] of replay.actions.entries()) {
    const m=g.moves.find(m=>m.firstStep===i);
    let start=null;
    if(m)start=fresh('die',s.round,s.turn,i,s.actor);
    else if(i===0)start=fresh('opening',s.round,s.turn,i,s.actor);
    else if(a.type==='next'){
      start=fresh('gardens',s.round,s.turn,i,s.actor);
      start.gardenEligibility=s.players.flatMap((p,seat)=>p.gardeners.map(index=>{
        const garden=s.gardens[index];
        return {seat,index,name:garden.name,bridge:garden.bridge,eligible:s.bridges[garden.bridge].length>0,effect:garden.effect};
      }));
    }
    if(start){cur=start;segments.push(cur);}
    assert(cur);
    const legal=rules.actions(s);
    assert(legal.some(l=>JSON.stringify(l)===JSON.stringify(a)));
    const next=rules.advance(s,a),after=rules.scores(next),delta=scores.map((r,j)=>sub(after[j],r));
    const label=formatAction(s,a).label,actor=s.actor;
    const row={step:i,segment:cur.step,actor,label,action:a,delta};
    if(a.type==='place')row.die=die(s,a);
    if(cur.type==='die' && actor===own && s.round>=2) {
      const alternatives=legal.filter(l=>(l.type==='garden'||l.type==='warrior')&&JSON.stringify(l)!==JSON.stringify(a));
      if(alternatives.length)direct.push({step:i,root:cur.step,actual:label,alternatives:alternatives.map(l=>{
        const ns=rules.advance(s,l), d=sub(rules.scores(ns)[own],scores[own]);
        return {action:l,label:formatAction(s,l).label,immediateScoreDelta:d};
      })});
    }
    for(let seat=0;seat<2;seat++) {
      const prev=s.players[seat],now=next.players[seat],d=delta[seat];
      for(let kind=0;kind<3;kind++) {
        const k=keys[kind];
        assert(now[k].length>=prev[k].length);
        for(let j=prev[k].length;j<now[k].length;j++){
          const token={kind:kinds[kind],index:j,seat,location:pieceLabel(next,kind,j,now[k][j]),
            placementStep:i,root:cur.step,label:cur.label,categoryAtPlacement:d[4+kind],history:[]};
          const ev={step:i,root:cur.step,seat,role:role(seat,own),label,action:a,kind:kinds[kind],index:j,delta:d};
          if(kind===1){token.yard=now[k][j];token.weight=s.yards[token.yard].value;ev.weight=token.weight;}
          if(kind===2){token.garden=now[k][j];token.gardenPoints=s.gardens[token.garden].points;}
          token.history.push(ev);pieces[seat][kind].push(token);
          personnel.push(ev);cur.personnel.push(ev);
        }
      }
      for(let j=0;j<prev.courtiers.length;j++) {
        const from=prev.courtiers[j].floor,to=now.courtiers[j].floor;
        if(to===from)continue;
        assert(to>from);
        const ev={step:i,root:cur.step,seat,role:role(seat,own),label,action:a,kind:'晋升',index:j,from,to,delta:d};
        pieces[seat][0][j].history.push(ev);
        personnel.push(ev);cur.personnel.push(ev);
        if(d[5]) {
          assert.equal(from,0);
          let credited=0;
          for(const warrior of pieces[seat][1]) {
            const amount=individual(next,seat,1,warrior.index)-individual(s,seat,1,warrior.index);
            warrior.history.push({step:i,root:cur.step,label:label+'带动',amount});credited+=amount;
          }
          assert.equal(credited,d[5]);
        }
      }
      atomicRows.push([id,cur.label,cur.step,i,role(actor,own),label,role(seat,own),...d,...after[seat]]);
    }
    steps.push(row);cur.steps.push(i);cur.after=after;cur.end=i+1;
    cur.resourceEnd=[resources(next,0),resources(next,1)];
    s=next;scores=after;states.push(s);
  }
  assert.equal(s.phase,'over');assert.deepEqual(scores,g.scores);
  assert.deepEqual([0,1].map(seat=>sum(scores[seat])),g.totals);
  assert.equal(g.winner,g.totals[0]===g.totals[1]?s.order[0]:+(g.totals[1]>g.totals[0]));
  const second=segments.find(seg=>seg.type==='die'&&seg.round===2);
  for(const seg of segments){
    seg.delta=seg.before.map((_,seat)=>sub(seg.after[seat],seg.before[seat]));
    seg.marginal=balance(seg.delta,own);
    seg.resources=seg.resourceStart.map((rs,i)=>sub(seg.resourceEnd[i],rs));
    const entry=steps.slice(seg.step,seg.end);
    seg.actions=entry.map(r=>r.label);
    for(let seat=0;seat<2;seat++){
      scoreRows.push([id,g.seed,seg.label,seg.step,seg.end,role(seat,own),...seg.delta[seat],...seg.after[seat]]);
    }
    const m=g.moves.find(m=>m.firstStep===seg.step);
    if(m){assert.equal(seg.end,m.endStep);assert.equal(seg.seat,m.seat);}
  }
  for(let seat=0;seat<2;seat++)for(let k=0;k<3;k++) {
    const all=pieces[seat][k];
    assert.equal(all.length,s.players[seat][keys[k]].length);
    for(const p of all){
      p.terminalCategory=individual(s,seat,k,p.index);
      if(k===0){p.terminalFloor=s.players[seat].courtiers[p.index].floor;p.terminalRoom=s.players[seat].courtiers[p.index].room;}
      if(k===1){p.laterConverted=p.terminalCategory-p.categoryAtPlacement;assert.equal(p.laterConverted,sum(p.history.slice(1).map(e=>e.amount)));}
      if(k===2){p.eligibleRounds=segments.filter(seg=>seg.gardenEligibility.some(e=>e.seat===seat&&e.index===p.garden&&e.eligible)).map(seg=>seg.round);}
      pieceRows.push([id,role(seat,own),kinds[k],p.index+1,p.location,p.label,p.root,p.placementStep,p.categoryAtPlacement,p.terminalCategory,p.terminalFloor??'',p.laterConverted??'',p.eligibleRounds?.join('/')??'',p.history.map(e=>e.step+':'+e.label).join(' → ')]);
    }
    assert.equal(sum(all.map(p=>p.terminalCategory)),scores[seat][4+k]);
  }
  for(let j=0;j+1<segments.length;j++){
    const mine=segments[j],enemy=segments[j+1];
    if(mine.role!=='新版'||mine.round<2||enemy.role!=='旧版'||enemy.round!==mine.round||!enemy.personnel.some(e=>e.delta[5]||e.delta[6]))continue;
    const pl=steps.slice(enemy.step,enemy.end).find(r=>r.action.type==='place');
    if(!pl)continue;
    const root=states[mine.step],legal=rules.actions(root),target=pl.action;
    const matches=legal.filter(l=>l.type==='place'&&die(root,l)?.id===pl.die.id);
    const same=matches.some(l=>l.space===target.space);
    if(matches.length)denials.push({step:mine.step,enemyStep:enemy.step,enemyPlaceStep:pl.step,enemyPlace:pl.label,
      dieId:pl.die.id,canTakeSameDieByAnyPlacement:true,canPlaceSameDieAtSameSpace:same,
      exclusivePublicSpace:!target.space.startsWith('domain') && target.space!=='well',
      enemyWarrior:enemy.delta[1-own][5],enemyGarden:enemy.delta[1-own][6]});
  }
  for(let seat=0;seat<2;seat++)for(let k=0;k<7;k++)assert.equal(initialScores[seat][k]+sum(segments.map(x=>x.delta[seat][k])),scores[seat][k]);
  const r={id,seed:g.seed,own,other:1-own,order:s.order,winner:g.winner,replay:replayFile,replaySha256:sha(readFileSync(join(out,replayFile))),originalSteps:steps.length,scoreNames:columns,
    scores,totals:g.totals,round2StartStep:second.step,round2StartScores:second.before,round2StartDiff:balance(second.before,own),
    terminalDiff:balance(scores,own),remainingDiffChange:sub(balance(scores,own),balance(second.before,own)),segments,steps,personnel,pieces,direct,denials};
  for(let seat=0;seat<2;seat++)ledgerRows.push([id,g.seed,role(seat,own),seat,...scores[seat],g.totals[seat],...second.before[seat],replayFile]);
  save('game-'+id+'.json',r);reports.push(r);
}
assert.deepEqual(reports.map(r=>r.id),[1,5,6,7,8,9,10]);
const notes={
  1:'第 2 轮开始时，新版园丁已落后 8 分。第 56、62 步双方各种 3 分的灯影。第 150 步旧版种花见得 5 分，第 163、184 步双方先后种青枫，各得 9 分。后两轮园丁净差扩大 5 分。新版第 124、138、173 步谒见的家臣终局均停在城门。',
  5:'新版带着 5 分园丁优势进入第二轮。旧版第 98、128 步各种一张 5 分庭，新版到第 191 步种灯影补 3 分。旧版第 126 步的武士落位即加 4 分，第 162 步家臣入城让两名已有武士合计再得 3 分。新版第 188 步的武士贡献 4 分，终局前没有新的家臣从门口入城。',
  6:'新版全局没有派园丁。旧版首轮的一名园丁带来 5 分，后来第 79、105、138 步分别种出 1、3、5 分庭。第 87 步新版选 1 铁演武场，当时 5 铁场也是合法选项。第 127 步家臣进城，两名武士各增 1 分，双方武士终局同为 4 分。新版三名家臣留在城门。',
  7:'新版首轮园丁领先 5 分，余下两轮没有再派园丁，旧版第 85、169 步各添 5 分。第 129 步起旧版同一整动中，第 130 步投 5 铁场得 2 分，第 135 步另一个家臣首次入城，已有四名武士合计再得 5 分。新版第 27 步的武士刚到场时为 0 分，终局已贡献 3 分。',
  8:'5 分园丁差全部形成在共同首轮。第 98、115 步双方又各得 5 分花见。新版第 98 步当时也可种 7 分苔绿。武士方面，新版第 102、160、184 步三度让家臣首次入城，每次已有武士合计加 2 分，第 201 步再投 1 铁场当即加 4 分，最终领先旧版 6 分。',
  9:'双方各从 1 分园丁和 0 分武士起步。新版第 69、126、183 步依次种 5、9、7 分庭，园丁终局领先 5 分。旧版入场时暂不计分的两名武士随后各收 4 分，第 164 步在 5 铁场再投一名，即加 6 分，第 169 步第四名家臣入城，全体武士再加 4 分。新版第 49、185 步进门的家臣终局均停在城门。',
  10:'第 74、113 步双方各得 5 分竹影，第 177、195 步又各得 9 分青枫。拉开园丁差额的是旧版第 103 步在第二轮庭园结算中追加砂纹得 1 分，以及第 130 步种山樱得 7 分。新版第 113 步另有 9 分青枫可选，但原局已在第 177 步种了青枫。终局武士是新版 15 对旧版 12。'
};
const populations=['own','other'].map(side=>{
  const parties=reports.map(r=>r.pieces[r[side]]);
  const flatten=k=>parties.flatMap(p=>p[k]);
  return {label:side==='own'?'新版':'旧版',kinds:kinds.map((kind,i)=>({kind,count:flatten(i).length,points:sum(flatten(i).map(p=>p.terminalCategory))})),
    atGate:flatten(0).filter(p=>!p.terminalFloor).length,zero:parties.flat(2).filter(p=>p.terminalCategory===0).length,
    zeroAtWarriorPlacement:flatten(1).filter(p=>p.categoryAtPlacement===0&&p.terminalCategory>0).length};
});
save('highlights.json',{populations,notes});
csv('scores.csv',['局','种子','版本','座位',...columns,'总分',...columns.map(c=>'第二轮初'+c),'重放'],ledgerRows);
csv('moves.csv',['局','种子','阶段','首步（0起）','末步（不含）','计分方',...columns.map(c=>'变化'+c),...columns.map(c=>'累计'+c)],scoreRows);
csv('steps.csv',['局','阶段','整动首步','存档步（0起）','行动方','动作','计分方',...columns.map(c=>'变化'+c),...columns.map(c=>'累计'+c)],atomicRows);
csv('pieces.csv',['局','版本','人物','序号','位置','派出阶段','整动首步','派出步（0起）','落位时本项增加','终局本项贡献','终局楼层','后续家臣入城增加武士分','符合轮末发奖条件的轮次','该人物的事件（0起步号）'],pieceRows);
const esc=t=>String(t??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const table=(cols,rows)=>'<div class="scroll"><table><thead><tr>'+cols.map(c=>'<th>'+esc(c)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+esc(c)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
let html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>七场败局的人物计分账本</title><style>body{font:16px/1.6 system-ui;color:#18382f;max-width:78rem;margin:auto;padding:2rem 1rem}.scroll{overflow:auto}th,td{text-align:left;padding:.35rem .55rem;border-bottom:1px solid #ccd7d2;white-space:nowrap}td:last-child{white-space:normal}table{border-collapse:collapse;font-size:.88rem}a{color:#075945}h2{margin-top:2.5rem}details{margin:1rem 0}</style><h1>七场败局的人物计分账本</h1>';
html+='<p>所有存档步号从 0 起，轮内动次从 1 起。七项分逐步由原 C++ 裁判重算。首轮为两版共用的固定开局。城门家臣值 1 分，进入一、二、三层分别值 3、6、10 分。每名武士按演武场倍率乘城内家臣人数。已有家臣升得更高不会再提高这个乘数。园丁按所在庭园面值结算，两个玩家可各自派人到同一庭园。</p><p>每个人物的终局贡献只记到其自身类别。武士的末值已包含后来家臣进城的加成。按动作的表则只记当步变化，两种表应分别阅读。园丁在第一、二轮轮末所属桥仍留骰时具备发奖条件，玩家可有支付或跳过选择。轮末的库存、家族分和连锁人物均按实走类别和步骤记录。</p>';
html+=table(['七场合计','家臣枚数 / 分','武士枚数 / 分','园丁枚数 / 分','终局停在门口的家臣','终局本项为 0 的人物'],populations.map(p=>[p.label,...p.kinds.map(k=>k.count+' / '+k.points),p.atGate,p.zero]));
html+='<p><a href="scores.csv">七场双方终局七项分</a> · <a href="pieces.csv">每枚人物末值</a> · <a href="moves.csv">逐整动七项变化</a> · <a href="steps.csv">逐原子步七项变化</a></p>';
for(const r of reports){
  const own=r.own,enemy=r.other;
  html+='<h2>第 '+r.id+' 局 · '+r.totals[own]+'–'+r.totals[enemy]+'</h2><p>'+ (r.totals[own]===r.totals[enemy]?'终局同分，旧版依终局行动顺位获胜。 ':'')+'<a href="'+r.replay+'">原比赛重放</a> · <a href="game-'+r.id+'.json">逐步计分与合法选择</a></p>';
  html+='<p>'+esc(notes[r.id])+'</p>';
  html+=table(['阶段',...columns,'净分'],[[ '第二轮开始，新减旧',...r.round2StartDiff,sum(r.round2StartDiff)],['从第二轮到终局的差额变化',...r.remainingDiffChange,sum(r.remainingDiffChange)],['终局，新减旧',...r.terminalDiff,sum(r.terminalDiff)]]);
  html+=table(['对局方',...columns,'总分'],[own,enemy].map(seat=>[role(seat,own),...r.scores[seat],r.totals[seat]]));
  html+='<h3>武士与园丁在哪里得分</h3>'+table(['阶段','整动首步','存档步','行动方','实际步骤','武士分变化','园丁分变化'],r.personnel.filter(p=>p.delta[5]||p.kind==='武士'||p.kind==='园丁').map(p=>[r.segments.find(s=>s.step===p.root).label,p.root,p.step,p.role,p.label,number(p.delta[5]),number(p.delta[6])]));
  html+='<details><summary>每枚人物的最终贡献</summary>'+table(['对局方','人物','派出步','首次落位时','终局本项分','后续说明'],[own,enemy].flatMap(seat=>r.pieces[seat].flatMap((ps,k)=>ps.map(p=>[role(seat,own),p.location,p.placementStep,p.categoryAtPlacement,p.terminalCategory,k===0?'末层 '+p.terminalFloor:k===1?'以后家臣入城追加 '+p.laterConverted:'轮末符合条件 '+(p.eligibleRounds.join('、')||'0 次')]))))+'</details>';
  html+='<details><summary>轮末庭园与两方实得变化</summary>'+table(['轮末','对局方','符合条件的庭园','七项分净变化','库存净变化（粮铁珠钱印）'],r.segments.filter(s=>s.type==='gardens').flatMap(seg=>[own,enemy].map(seat=>[seg.round,role(seat,own),seg.gardenEligibility.filter(g=>g.seat===seat&&g.eligible).map(g=>g.name).join('、')||'无',seg.delta[seat].map(number).join(' / '),seg.resources[seat].map(number).join(' / ')])))+'</details>';
  html+='<details><summary>对手下一动带来园丁或武士分时，前一动可用的同一颗骰子</summary><p>只检查同轮相邻整动。是否能落在同一处由新版当时的合法列表核对。双方库存、奖励和私有领地均可能不同。</p>'+table(['新版整动首步','旧版下一整动','旧版落骰','新版当时可拿同骰落同点','可被先占的公共点位','旧版武士/园丁增分'],r.denials.map(d=>[d.step,d.enemyStep,d.enemyPlace,d.canPlaceSameDieAtSameSpace?'是':'否',d.exclusivePublicSpace?'是':'否',d.enemyWarrior+'/'+d.enemyGarden]))+'</details>';
}
html+='<p><a href="moves.csv">全部整动账本</a> · <a href="steps.csv">全部原子步账本</a></p></html>';
writeFileSync(join(out,'index.html'),html);
save('validation.json',{ids:reports.map(r=>r.id),scores:columns,replayHashes:reports.map(r=>r.replaySha256),rulesSha256:sha(reference),steps:reports.reduce((n,r)=>n+r.originalSteps,0),scoreRows:ledgerRows.length,pieceRows:pieceRows.length,atomicRows:atomicRows.length,segments:scoreRows.length/2});
console.log(reports.map(r=>[r.id,r.round2StartDiff.slice(5),r.remainingDiffChange.slice(5),r.terminalDiff.slice(5)]));
