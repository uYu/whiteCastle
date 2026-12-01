import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync('scripts/live-draft-suite.html','utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)![1].replace(/poll\(\);\s*$/,'');
function page(){
 const nodes=new Map<string,any>();
 const document={getElementById(id:string){if(!nodes.has(id))nodes.set(id,{style:{},textContent:'',innerHTML:'',className:'',setAttribute(key:string,value:string){this[key]=value;}});return nodes.get(id);}};
 const context=vm.createContext({document,console,Date,Math,JSON,Number,String,Object,Array,Promise,setTimeout:()=>0});
 vm.runInContext(script,context);return {context,nodes};
}
function state(round:number,complete=false){
 return {status:complete?'complete':'running',completed:complete?2:1,wins:{new:1,old:complete?1:0},currentGame:2,updatedAt:new Date().toISOString(),
  protocol:{downloadPrefix:'test'},thinking:complete?null:{controller:'new',since:new Date().toISOString(),budgetMs:10000},
  games:Array.from({length:50},(_,i)=>({game:i+1,seed:38500+Math.floor(i/2),newSeat:i%2,status:i===0||i===1&&complete?'complete':i===1?'running':'pending',
   ...(i<2?{round:2,phase:complete?'over':'turn',totals:[52,48],scores:[[5,1,2,3,20,10,11],[6,1,1,2,18,10,10]],
    winnerController:i===0?'new':complete?'old':undefined,resources:[[2,3,4,5,6],[6,5,4,3,2]],pieces:[[1,2,3],[3,2,1]],
    history:[{controller:'new',newScore:5,oldScore:4},{controller:'old',newScore:6,oldScore:7}],drafts:[{controller:'new',text:'起始卡 · 资源'},{controller:'old',text:'起始卡 · 家臣'}],
    lastMacro:{coreMs:9420},lastAction:{controller:'old',text:'领取 2 粮食'},replay:{version:1,actions:[]}}:{})}))};
}
function fixture(){return {suite:{groups:[{id:'round-1',path:'round-1',round:1},{id:'round-2',path:'round-2',round:2}],totalGames:100},
 suiteStatus:{status:'running',activeGroup:'round-1',sleepGuardPid:123,groups:[{id:'round-1',status:'running'},{id:'round-2',status:'pending'}]},
 states:{'round-1':state(1),'round-2':{...state(2),status:'ready',completed:0,wins:{new:0,old:0},games:state(2).games.map(g=>({...g,status:'pending'}))}}};}

test('dashboard renders both experiments, full scoring tables, live resources and finite plots',()=>{
 const {context,nodes}=page();context.fixture=fixture();
 vm.runInContext('suite=fixture.suite;suiteStatus=fixture.suiteStatus;states=fixture.states;render();',context);
 assert.match(nodes.get('groups').innerHTML,/第1轮末/);assert.match(nodes.get('groups').innerHTML,/第2轮末/);
 assert.match(nodes.get('newResources').innerHTML,/>粮</);assert.match(nodes.get('newPieces').textContent,/家臣 3/);
 assert.match(nodes.get('thinking').textContent,/思考中/);assert.equal(nodes.get('guard').textContent,'防休眠已启用');
 assert.equal((nodes.get('scores').innerHTML.match(/<tr>/g)||[]).length,2);
 assert.equal((nodes.get('scores').innerHTML.match(/<td>/g)||[]).length,18);
 for(const id of ['liveChart','meanChart'])assert.doesNotMatch(nodes.get(id).innerHTML,/NaN|Infinity|undefined/);
 assert.equal((nodes.get('games').innerHTML.match(/data-game=/g)||[]).length,50);
});

test('manual group selection persists; historical games can return to live; all completed rows remain visible',()=>{
 const {context,nodes}=page();context.fixture=fixture();
 vm.runInContext('suite=fixture.suite;suiteStatus=fixture.suiteStatus;states=fixture.states;render();selectGroup("round-2");render();',context);
 assert.match(nodes.get('selectedTitle').textContent,/第2轮末/);
 vm.runInContext('selectGroup("round-1");selectGame(1);',context);
 assert.match(nodes.get('liveKicker').textContent,/历史对局/);assert.match(nodes.get('thinking').textContent,/新选牌胜/);
 nodes.get('follow').onclick();assert.match(nodes.get('liveKicker').textContent,/实时观察/);
 context.completeState=state(1,true);vm.runInContext('states["round-1"]=completeState;render();',context);
 assert.equal((nodes.get('scores').innerHTML.match(/<tr>/g)||[]).length,4);
});

test('blank, queued and failure states render without fabricated statistics or invalid geometry',()=>{
 const {context,nodes}=page();const f=fixture();
 for(const s of Object.values(f.states)){s.completed=0;s.wins={new:0,old:0};s.games=s.games.map(g=>({game:g.game,seed:g.seed,newSeat:g.newSeat,status:'pending'})) as any;}
 f.suiteStatus.status='failed';(f.suiteStatus as any).error='broken <core>';context.fixture=f;
 vm.runInContext('suite=fixture.suite;suiteStatus=fixture.suiteStatus;states=fixture.states;render();',context);
 assert.match(nodes.get('metrics').innerHTML,/—/);assert.doesNotMatch(nodes.get('metrics').innerHTML,/NaN/);
 assert.match(nodes.get('scores').innerHTML,/首局结束后/);assert.match(nodes.get('errors').innerHTML,/broken &lt;core>/);
 for(const id of ['liveChart','meanChart'])assert.doesNotMatch(nodes.get(id).innerHTML,/NaN|Infinity/);
});

test('each side updates immediately on its own action, with independent 1–9 x coordinates',()=>{
 const {context,nodes}=page();const f=fixture();
 f.states['round-1'].games[1].history=[{controller:'new',newScore:11,oldScore:5},{controller:'old',newScore:11,oldScore:9},{controller:'new',newScore:18,oldScore:9}];
 context.fixture=f;vm.runInContext('suite=fixture.suite;suiteStatus=fixture.suiteStatus;states=fixture.states;render();',context);
 const svg=nodes.get('liveChart').innerHTML;
 const newLine=svg.match(/stroke="#147d6b"[^>]*points="([^"]*)"/)![1];
 const oldLine=svg.match(/stroke="#d47b44"[^>]*points="([^"]*)"/)![1];
 assert.equal(newLine.split(' ').length,2);assert.equal(oldLine.split(' ').length,1);
 assert.equal(newLine.split(' ')[0].split(',')[0],oldLine.split(',')[0]);
 for(let n=1;n<=9;n++)assert.match(svg,new RegExp('>'+n+'<\\/text>'));
 assert.match(svg,/第一轮 · 1–3 动/);assert.match(svg,/第二轮 · 4–6 动/);assert.match(svg,/第三轮 · 7–9 动/);
});
