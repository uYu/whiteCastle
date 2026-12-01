import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {instantiateCore, Codec, Reader, decodeAction} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';

const prior = 'outputs/opening-select-value-20261118';
const paired = 'outputs/opening-prefix-paired-20261118';
const output = 'outputs/opening-ranking-20261119/factor';
mkdirSync(output, {recursive: true});
const read = path => JSON.parse(readFileSync(path));
const write = (name, data) => writeFileSync(join(output, name), JSON.stringify(data, null, 2));
const digest = data => createHash('sha256').update(data).digest('hex');
const hash = data => digest(JSON.stringify(data));
const root = read(join(prior,'roots/case-22.json')).state;
const previous = read(join(paired,'case-22.json'));
const actor = previous.actor;
const prefix = previous.prefixes[1];
const probeBytes = readFileSync(join(paired,'probe.wasm'));
const refereeBytes = readFileSync(join(prior,'cores/audit.wasm'));
const probe = await instantiateCore(probeBytes);
const referee = await instantiateCore(refereeBytes);
const worlds = ['archive',101,202,303,...Array.from({length:8}, (_,i)=>1001+i)];
const actionsEqual = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const conditions = [{name:'baseline',first:false,second:false},{name:'first',first:true,second:false},
    {name:'second',first:false,second:true},{name:'both',first:true,second:true}];
const firstLead = [{type:'place',color:'white',side:'right',space:'outside0'},{type:'choose',index:0},{type:'garden',index:0}];
const firstTarget = {type:'resource',resource:'food'};
const secondTarget = {type:'place',color:'coral',side:'right',space:'room3'};
const protocol = {game:22, seed:previous.seed, actor, prefix, worlds, conditions, firstLead, firstTarget, secondTarget,
    firstDefinition:'First resource choice after the own first macro starts with the archived white-right outside0 / gardener / garden 0 chain. Require the natural policy to take pearl and food to be legal. Change it to food, then clear cached suffix and resume fixed policy.',
    secondDefinition:'At the beginning of own second macro before any exchanges, choose the exact legal coral-right die value 2 on room3. Compare against natural continuation under that A level. The natural second move can differ at A=0 and A=1. If action or die value unavailable, report NA.',
    stop:'Round 2 initial state including complete garden settlement, six round-one dice placements, no subsequent dice.',
    rootSha256:hash(root), probeSha256:digest(probeBytes), refereeSha256:digest(refereeBytes)};
write('protocol.json',protocol);
function restore(core,salt) {
    if(salt==='archive')return structuredClone(root);
    const codec=new Codec(root), input=codec.encode();
    input.push(salt,0);
    new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
    const n=core.exports.run(7,input.length,1);
    assert(n>0);
    const reader=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice());
    const state=codec.decode(reader);
    assert.equal(reader.index,n);
    return state;
}
const list = reader=> Array.from({length:reader.n()},()=>decodeAction(reader));
const signature=(s,p)=>{const x=s.players[p];return x.courtiers.length+x.gardeners.length+x.warriors.length+x.courtiers.reduce((v,c)=>v+c.floor,0);};
function possible(s){const r=probe.run(s,9).reader;const truncated=r.n(),expanded=r.n(),witness=list(r);return {status:witness.length?'yes':truncated?'unknown':'no', expanded, witness};}
const resources=(s,p)=>['food','iron','pearl','coin','seal'].map(k=>s.players[p][k]);
const totals=scores=>scores.map(row=>row.reduce((a,b)=>a+b,0));
function play(salt,condition) {
    let s=restore(probe,salt), queue=[...prefix], plannedAt=0, macro=null;
    const initialHash=hash(s), trace=[], moves=[], targets={};
    let moveNo=0;
    const missing=reason=>({salt,condition:condition.name,initialHash,comparable:false,reason,targets,moves,trace});
    while(s.round===1){
        assert(trace.length<400);
        if(s.phase==='turn'&&!macro){
            if(s.actor===actor)moveNo++;
            macro={actor:s.actor,turn:s.turn,start:trace.length,signature:signature(s,s.actor),
                ownMove:s.actor===actor?moveNo:null,resources:resources(s,s.actor),feasibility:s.actor===actor?possible(s):null};
            moves.push(macro);
        }
        if(!queue.length){
            plannedAt=trace.length;
            const seek=macro?.actor===actor && signature(s,actor)===macro.signature;
            queue=s.phase==='round'?[{type:'next'}]:list(probe.run(s,8,undefined,seek?2:1).reader);
        }
        let action=queue.shift();assert(action);
        const natural=action, startPlan=plannedAt;
        const currentSize=macro?trace.length-macro.start:0;
        const firstSite=macro?.ownMove===1 && currentSize===firstLead.length &&
            firstLead.every((a,i)=>actionsEqual(a,trace[macro.start+i].action));
        const secondSite=macro?.ownMove===2 && currentSize===0;
        if(firstSite||secondSite){
            const key=firstSite?'first':'second',alternative=firstSite?firstTarget:secondTarget;
            const available=probe.actions(s).some(a=>actionsEqual(a,alternative));
            const label=available?formatAction(s,alternative).label:null;
            const sameSite=firstSite?actionsEqual(natural,{type:'resource',resource:'pearl'}):label==='珊瑚 2 → 鹤之间';
            targets[key]={step:trace.length,planFrom:plannedAt,natural,alternative,available,sameSite,naturalLabel:formatAction(s,natural).label,
                alternativeLabel:label,resources:resources(s,actor),forced:condition[key]};
            if(condition[key]){
                if(!sameSite||!available)return missing(key+' target unavailable or semantic site mismatch');
                if(!actionsEqual(action,alternative)){action=alternative;queue=[];}
            }
        }
        trace.push({action,actor:s.actor,label:formatAction(s,action).label,planFrom:startPlan});
        const next=probe.advance(s,action);
        if(macro&&(next.turn!==macro.turn||next.round!==s.round||next.phase==='round')){
            macro.end=trace.length;
            macro.main=signature(next,macro.actor)>macro.signature;
            macro.resourcesAfter=resources(next,macro.actor);
            if(macro.ownMove===1&&condition.first&&!targets.first)return missing('first target not found on observed route');
            macro=null;
        }
        s=next;
    }
    const own=moves.filter(m=>m.actor===actor);
    assert.equal(own.length,3);assert.equal(moves.length,6);assert.equal(s.round,2);assert.equal(s.turn,0);assert.equal(s.phase,'turn');assert.equal(s.pending.length,0);
    const scores=probe.scores(s);
    let replay=restore(referee,salt);
    for(const t of trace)replay=referee.advance(replay,t.action);
    assert.deepEqual(replay,s);assert.deepEqual(referee.scores(replay),scores);
    return {salt,condition:condition.name,initialHash,comparable:true,targets,trace,moves,ownMain:own.map(m=>m.main),
        threeLinked:own.every(m=>m.main),scores,totals:totals(scores),endHash:hash(s),round2Dice:s.bridges};
}
const results=[];
const oldDouble=read(join(paired,'case22-double.json'));
for(const salt of worlds){
    let dice=null;
    for(const condition of conditions){
        const result=play(salt,condition);
        if(result.comparable){
            if(dice)assert.deepEqual(result.round2Dice,dice);else dice=result.round2Dice;
            const old=previous.pairs.find(q=>q.salt===salt);
            if(old&&condition.name==='baseline')assert.deepEqual(result.trace.map(t=>t.action),old.branches[1].steps.map(t=>t.a));
            if(old&&condition.name==='both'){
                const expected=oldDouble.find(d=>d.salt===salt).result.steps;
                assert.deepEqual(result.trace.slice(0,expected.length).map(t=>t.action),expected);
            }
        }
        results.push(result);
    }
}
write('branches.json',results);
const summary=[];
for(const block of ['known','holdout'])for(const condition of conditions){
    const scenarios=block==='known'?worlds.slice(0,4):worlds.slice(4);
    const data=results.filter(r=>r.condition===condition.name&&scenarios.includes(r.salt));
    const counts={};
    for(const r of data){const shape=r.comparable?r.ownMain.map(Number).join(''):'NA';counts[shape]=(counts[shape]??0)+1;}
    summary.push({block,condition:condition.name,count:data.length,counts});
}
write('summary.json',summary);
const header=['case','world','condition','main1','main2','main3','seat','role','家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','第二轮初总分'];
const rows=[header];
for(const r of results)if(r.comparable)for(const [seat,score] of r.scores.entries()){
    rows.push([22,r.salt,r.condition,...r.ownMain.map(Number),seat,seat===actor?'选牌方':'对手',...score,r.totals[seat]]);
}
writeFileSync(join(output,'score-components.csv'),'\ufeff'+rows.map(row=>row.join(',')).join('\n')+'\n');
console.log(JSON.stringify(summary));
