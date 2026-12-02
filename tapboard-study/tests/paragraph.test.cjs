const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const P=require('../dist/paragraph.js'), M=require('../dist/metrics.js');
const FIRST_PHRASE='my watch fell in the water';
const SECOND_PHRASE='prevailing wind from the east';
const THIRD_PHRASE='never too rich and never too thin';

function homingLab(code='C',source='native',count=2,characters='fj') {
  const page=lab(code,source,null,false,false,seededRandom(42));
  page.run(`$('protocol').value='homing';$('homingCount').value=${count};$('homingCharacters').value=${JSON.stringify(characters)};$('protocol').onchange()`);
  return page;
}
async function settleHoming(run) {
  for(let i=0;i<30 && run('finalizing');i++) await run('saveQueue');
  assert.equal(run('finalizing'),false,'final save must finish');
}

for(const [code,source] of [['A','native'],['D','native'],['B','browser']]) test(code+' homing hides the target until Start and ends on the first character',async()=>{
  const {run,elements}=homingLab(code,source);
  assert.equal(elements.get('typing').disabled,true);
  assert.equal(elements.get('homingStage').hidden,false);
  assert.equal(elements.get('typingMetrics').hidden,true);
  assert.equal(elements.get('homingTarget').textContent,'·');
  run("$('start').onclick();tick('heartbeat',1000);tick('heartbeat',2000)");
  assert.equal(run('active'),null);
  assert.equal(run('snapshotRecords().length'),0);
  assert.equal(elements.get('homingTarget').textContent,'·');
  assert.equal(run('conv.typing'),false);
  run("$('begin').onclick();ready()");
  assert.equal(run('active.protocol'),'homing');
  assert.equal(run('active.homing.condition'),code);
  assert.equal(run('active.homing.startCountdownMs'),0);
  assert.equal(run('active.participantStartMs'),0);
  assert.equal(run('active.cueMs'),0);
  assert.equal(elements.get('homingTarget').textContent,run('active.prompt'));
  assert.equal(elements.get('countdown').textContent,'');
  run("tick('heartbeat',400);typeChar(active.prompt)");
  await settleHoming(run);
  assert.equal(run('records.length'),1);
  assert.equal(run('records[0].status'),'completed');
  assert.equal(run('records[0].metrics.homing_response_ms'),400);
  assert.equal(run('records[0].metrics.accuracy_pct'),100);
  assert.equal(run('records[0].metrics.wpm'),null);
  assert.equal(run('records[0].metrics.touch_quality'),'complete');
  assert.equal(run('phase'),'waiting');
  assert.equal(run('pendingStart.homing.number'),2);
  assert.equal(elements.get('trialLabel').textContent,'TRIAL 01');
  assert.equal(elements.get('records').children.length,1);
  assert.equal(run('groupedRecords()[0].status'),'running');
  assert.equal(elements.get('homingTarget').textContent,'·');
  assert.match(elements.get('homingFeedback').textContent,/정답.*400 ms/);
  assert.equal(elements.get('homingRunAccuracy').textContent,'100.0');
  run("tick('heartbeat',1000);$('begin').onclick();ready();tick('heartbeat',600);typeChar('x')");
  await settleHoming(run);
  assert.equal(run('records.length'),2);
  assert.equal(run('records[0].trial'),1);
  assert.equal(run('records[1].trial'),1);
  assert.equal(elements.get('records').children.length,1);
  assert.equal(Number(elements.get('recordCount').textContent),1);
  assert.equal(run('groupedRecords()[0].status'),'completed');
  assert.equal(run('groupedRecords()[0].metrics.homing_response_ms'),500);
  assert.equal(run('groupedRecords()[0].metrics.accuracy_pct'),50);
  assert.equal(run('nextTrialNumber()'),2);
  assert.equal(run('active'),null);
  assert.equal(run('pendingStart'),null);
  assert.equal(run('records[1].homing.correct'),false);
  assert.equal(run('records[1].metrics.homing_response_ms'),600);
  assert.equal(elements.get('homingRunAccuracy').textContent,'50.0');
  assert.equal(elements.get('homingRunMean').textContent,'400');
  assert.match(elements.get('homingRunSummary').textContent,/전체 평균 500 ms/);
});

test('homing validates settings, deduplicates letters and balances random cycles',()=>{
  const {run}=homingLab('C','native',52,'abcdefghijklmnopqrstuvwxyz');
  const targets=Array.from(run('prepareHomingRun().targets'));
  assert.equal(new Set(targets.slice(0,26)).size,26);
  assert.equal(new Set(targets.slice(26)).size,26);
  assert.notEqual(targets[25],targets[26]);
  assert.notEqual(targets.slice(0,26).join(''),'abcdefghijklmnopqrstuvwxyz');
  run("$('homingCharacters').value='f f j';$('homingCount').value=4");
  assert.deepEqual(Array.from(run('prepareHomingRun().alphabet')),['f','j']);
  for(const value of ['', 'FJ', '12', '한글']) {
    run(`$('homingCharacters').value=${JSON.stringify(value)};$('start').onclick()`);
    assert.equal(run('pendingStart'),null);
  }
  run("$('homingCharacters').value='f'");
  for(const count of ['', '0', '1.5', '521']) {
    run(`$('homingCount').value=${JSON.stringify(count)};$('start').onclick()`);
    assert.equal(run('pendingStart'),null);
  }
});

test('canceling homing waiting saves no empty response and source changes cannot start',async()=>{
  const {run}=homingLab();
  run("$('start').onclick();j.meta.sessionId='changed';$('begin').onclick()");
  assert.equal(run('active'),null);assert.equal(run('pendingStart'),null);
  run("$('start').onclick()");await run("$('abort').onclick()");
  assert.equal(run('records.length'),0);assert.equal(run('homingRun'),null);
  run("$('start').onclick();document.hidden=true;$('begin').onclick()");
  assert.equal(run('active'),null);assert.equal(run('pendingStart'),null);
});

test('aborted homing responses stay unscored and faults prevent an answer or continuation',async()=>{
  const {run,elements}=homingLab();
  run("$('start').onclick();$('begin').onclick();tick('heartbeat',300);homingFault('lost source');typeChar('f')");
  assert.equal(run('phase'),'fault');
  assert.equal(run('active.homing.response'),null);
  assert.equal(elements.get('typing').disabled,true);
  await run("$('abort').onclick()");
  assert.equal(run('records[0].status'),'aborted');
  assert.equal(run('records[0].metrics.accuracy_pct'),null);
  assert.equal(run('records[0].metrics.homing_response_ms'),null);
  assert.equal(run('pendingStart'),null);
  assert.match(elements.get('homingRunSummary').textContent,/0 \/ 2 시행/);
});

test('homing first contact ignores held fingers, palms and gaps in coverage',async()=>{
  const {run}=homingLab('C','native',1,'f');
  run(`$('start').onclick();tick('down',100,1,100,100);tick('heartbeat',200);$('begin').onclick();ready();
    tick('down',50,2,100,5000);tick('down',120,3,100,100);tick('heartbeat',300);typeChar('f')`);
  await settleHoming(run);
  assert.equal(run('records[0].metrics.homing_first_touch_ms'),120);
  assert.equal(run('records[0].metrics.homing_response_ms'),300);
  assert.equal(run('records[0].touch.seed.length'),1);
  run("const damaged=JSON.parse(JSON.stringify(records[0]));damaged.touchClockIssue=10");
  assert.equal(run('summary(damaged).homing_first_touch_ms'),null);
  assert.equal(run("homingMetrics(records[0],300,{touch_coverage_intervals:[[100,300]]}).homing_first_touch_ms"),null);
});

test('native homing commits input events, ignores repeats and rejects paste and multi-character input',async()=>{
  const {run}=homingLab('C','native',1,'f');
  run(`$('start').onclick();$('begin').onclick();
    let prevented=0;
    for(const handler of $('typing').events.keydown) handler({key:'f',code:'KeyF',repeat:true,preventDefault(){prevented++},currentTarget:$('typing')});
    for(const handler of $('typing').events.beforeinput) handler({inputType:'insertFromPaste',preventDefault(){prevented++}});
    $('typing').value='ff';commitText('insertText');`);
  assert.equal(run('prevented'),2);
  assert.equal(run('active.homing.response'),null);
  assert.equal(run("$('typing').value"),'');
  run(`tick('heartbeat',500);$('typing').value='F';
    for(const handler of $('typing').events.input) handler({inputType:'insertText',data:'F',isComposing:false});`);
  await settleHoming(run);
  assert.equal(run('records[0].homing.response'),'F');
  assert.equal(run('records[0].homing.correct'),false);
  assert.equal(run('records[0].metrics.homing_response_ms'),500);
});

test('homing IME waits for composition commit and a source change cannot score',async()=>{
  const {run}=homingLab('C','native',1,'f');
  run(`$('start').onclick();$('begin').onclick();composing=true;$('typing').value='ㅎ';commitText('insertCompositionText')`);
  assert.equal(run('active.homing.response'),null);
  run("tick('heartbeat',700);composing=false;$('typing').value='한';commitText('compositionend')");
  await settleHoming(run);
  assert.equal(run('records[0].homing.response'),'한');
  assert.equal(run('records[0].metrics.homing_response_ms'),700);
  run("$('start').onclick();$('begin').onclick();j.meta.sessionId='other';typeChar('f')");
  assert.equal(run('phase'),'fault');
  assert.equal(run('active.homing.response'),null);
});

test('homing JSON and CSV retain trial metadata, responses and raw touch; mode filter separates trials',async()=>{
  const {run,elements}=homingLab('B','native',1,'f');
  run("$('start').onclick();$('begin').onclick();tick('heartbeat',250);typeChar(' ')");
  await settleHoming(run);
  run("let exported;download=(name,content)=>exported=content;exportData('json')");
  const json=JSON.parse(run('exported')),r=json.trials[0];
  assert.equal(r.protocol,'homing');assert.equal(r.condition,'B');
  assert.equal(r.homing.keyboard,'ConvBoard');assert.equal(r.homing.response,' ');
  assert.equal(r.metrics.homing_response_ms,250);assert.equal(r.metrics.homing_correct,false);
  assert.equal(r.homing.count,1);assert.ok(r.touch.events.length);assert.match(json.definitions.homing,/first committed character/);
  run("exportData('summary')");assert.match(run('exported'),/homing_response_ms/);assert.match(run('exported'),/homing_number/);
  run("exportData('events')");assert.match(run('exported'),/homing_response/);assert.match(run('exported'),/homing_cue/);
  run("$('recordProtocol').value='paragraph';renderRecords()");assert.equal(elements.get('records').children.length,0);
  run("$('recordProtocol').value='homing';$('recordCondition').value='B';renderRecords()");assert.equal(elements.get('records').children.length,1);
  run("$('recordCondition').value='single';renderRecords()");assert.equal(elements.get('records').children.length,0);
  run("$('protocol').value='paragraph';$('protocol').onchange()");assert.equal(elements.get('homingStage').hidden,true);
  assert.equal(elements.get('typingMetrics').hidden,false);assert.equal(elements.get('typing').disabled,false);
});

test('homing stops between trials if final touch coverage is incomplete',async()=>{
  const {run,elements}=homingLab();
  run(`$('start').onclick();$('begin').onclick();
    active.touchClockIssue=50;tick('heartbeat',300);typeChar(active.prompt)`);
  // A clock discontinuity can reject at response time or surface in the final capture.
  if(run('active')) await run("$('abort').onclick()");
  await settleHoming(run);
  assert.equal(run('pendingStart'),null);
  assert.notEqual(run('records[0].metrics.touch_quality'),'complete');
  assert.equal(elements.get('paragraphSettings').hidden,false);
});

test('homing restores settings if the next trial cannot connect',async()=>{
  const {run,elements}=homingLab();
  run(`$('start').onclick();$('begin').onclick();tick('heartbeat',300);
    const realPrepareHoming=prepareHoming;prepareHoming=()=>{throw new Error('connection lost')};typeChar(active.prompt)`);
  await settleHoming(run);
  assert.equal(run('records.length'),1);
  assert.equal(run('pendingStart'),null);
  assert.equal(elements.get('paragraphSettings').hidden,false);
  assert.match(elements.get('cueText').textContent,/connection lost/);
  assert.equal(run('groupedRecords()[0].status'),'interrupted');
});

test('canceling between homing samples closes the displayed run and a new logging start creates another row',async()=>{
  const {run,elements}=homingLab();
  run("$('start').onclick();$('begin').onclick();tick('heartbeat',300);typeChar(active.prompt)");
  await settleHoming(run);
  await run("$('abort').onclick();saveQueue");
  assert.equal(run('records.length'),1);
  assert.equal(run('records[0].homing.runStatus'),'aborted');
  assert.equal(run('groupedRecords()[0].status'),'aborted');
  run("$('recordStatus').value='completed';renderRecords()");
  assert.equal(elements.get('records').children.length,0);
  run("$('recordStatus').value='aborted';renderRecords()");
  assert.equal(elements.get('records').children.length,1);
  run("$('recordStatus').value='';$('start').onclick();$('begin').onclick();ready();tick('heartbeat',400);typeChar(active.prompt)");
  await settleHoming(run);
  assert.equal(run('records[1].trial'),2);
  assert.equal(elements.get('records').children.length,2);
  assert.notEqual(run('records[0].homing.runId'),run('records[1].homing.runId'));
});

test('older homing samples group without rewriting their raw trial numbers or inventing completion',async()=>{
  const {run}=homingLab();
  run("$('start').onclick();$('begin').onclick();tick('heartbeat',300);typeChar(active.prompt)");
  await settleHoming(run);
  run("tick('heartbeat',1000);$('begin').onclick();ready();tick('heartbeat',400);typeChar('x')");
  await settleHoming(run);
  run(`for(const [i,r] of records.entries()) {r.trial=10+i;delete r.homing.runTrial;delete r.homing.runStatus;}
    const beforeGrouping=JSON.stringify(records);const oldGroups=groupedRecords();`);
  assert.equal(run('oldGroups.length'),1);assert.equal(run('oldGroups[0].trial'),10);
  assert.equal(run('oldGroups[0].status'),'completed');
  assert.equal(run('JSON.stringify(records)===beforeGrouping'),true);
  assert.equal(run('groupedRecords(records.slice(1))[0].status'),'interrupted','a missing earlier sample must not count as complete');
  run("const unknown=JSON.parse(JSON.stringify(records));for(const r of unknown)delete r.homing.runId");
  assert.equal(run('groupedRecords(unknown).length'),2,'samples without a run ID must not be guessed into a shared run');
});

test('physical layout, swapped landing order and a miss retain calibrated target distances',()=>{
  const g=P.geometry(1536,307.2,19.5,true);
  assert.equal(g.pitchPx,98);assert.ok(Math.abs(g.mmPerPx-.2)<1e-10);
  const at=label=>{const k=g.keys.find(k=>k.label===label);return {x:k.x+k.w/2,y:k.y+k.h/2};};
  const [left,right]=P.homePoints([{...at('j'),id:3,t:1},{...at('d'),id:4,t:2}],g);
  assert.equal(left.target,'f');assert.equal(left.actual,'d');assert.ok(Math.abs(left.deviationMm-19.6)<1e-9);
  assert.equal(right.actual,'j');assert.equal(right.correct,true);
  assert.throws(()=>P.geometry(0,300,19.5,true));
});
test('paths use cumulative distance and strict limits and never bridge rests, missing coverage or reused IDs',()=>{
  const phases=[{name:'typing',t:0,sentence:0},{name:'inter_rest',t:2000,sentence:1},{name:'typing',t:5000,sentence:1}];
  const events=[];
  const add=(type,t,x,id=1)=>events.push({type,t,x,y:5,id});
  add('down',0,0);add('move',250,1.1);add('up',500,0); // 2.2 mm, zero displacement
  add('down',520,0);add('up',920,9); // exactly 400ms
  add('down',1000,0);add('up',1500,1.9);
  add('down',1600,0);add('up',2100,10);
  add('down',2200,0);add('up',5100,10);
  add('down',5200,0);add('up',5900,10);
  add('down',6100,0);add('reset',6300,0);add('up',6800,10);
  const trial={paragraph:{geometry:{mmPerPx:1,recordingBounds:{left:0,top:0,right:20,bottom:10}},phases},touch:{events},metrics:{touch_coverage_intervals:[[0,5400],[5800,7000]]}};
  const s=P.strokes(trial);assert.equal(s.length,1);assert.equal(s[0].mm,2.2);
  assert.equal(s[0].durationMs,500);assert.equal(s[0].sentence,0);
});
test('keyboard admission uses recorded bounds, legacy key rectangles and safe geometry fallback',()=>{
  const g=P.geometry(1920,300,19.5,true,125), expected={...g.recordingBounds};
  assert.deepEqual(P.keyboardBounds(g),expected);
  const legacy={...g};delete legacy.recordingBounds;
  assert.deepEqual(P.keyboardBounds(legacy),expected);
  const invalidRecorded={...legacy,recordingBounds:{left:0,top:0,right:Infinity,bottom:100}};
  assert.deepEqual(P.keyboardBounds(invalidRecorded),expected);
  const shiftedKeys={keys:[{x:120,y:250,w:30,h:20},{x:150,y:270,w:40,h:30}]};
  assert.deepEqual(P.keyboardBounds(shiftedKeys),{left:120,top:250,right:190,bottom:300});
  assert.deepEqual(P.keyboardBounds({left:10,top:20,pitchPx:10}),{left:10,top:20,right:160,bottom:75});
  assert.deepEqual(P.keyboardBounds({...legacy,recordingBounds:{left:1,top:2,right:3,bottom:4}}),{left:1,top:2,right:3,bottom:4});
  for(const bad of [{},{keys:[]},{left:0,top:0,pitchPx:NaN},{recordingBounds:{left:0,top:0,right:0,bottom:5}}])
    assert.equal(P.keyboardBounds(bad),null);
  assert.equal(P.withinKeyboard(legacy,{x:expected.left,y:expected.top}),true);
  assert.equal(P.withinKeyboard(legacy,{x:expected.right,y:expected.top}),false);
  assert.equal(P.withinKeyboard(legacy,{x:expected.left,y:expected.bottom}),false);
  for(const point of [{x:NaN,y:0},{x:100,y:Infinity},{x:'100',y:10},{x:100}]) assert.equal(P.withinKeyboard(legacy,point),false);
  assert.equal(P.withinKeyboard({}, {x:0,y:0}),false);
});
test('historical strokes reject outside starts and invalid samples without truncating admitted gestures',()=>{
  const geometry={mmPerPx:1,keys:[{x:100,y:200,w:200,h:200}]};
  const events=[];
  const event=(type,t,id,x,y)=>events.push({type,t,id,x,y});
  event('down',0,1,150,800);event('move',300,1,150,250);event('up',600,1,160,250);
  event('down',700,2,150,250);event('move',1000,2,150,800);event('up',1300,2,150,900);
  event('down',1400,3,300,250);event('up',2000,3,200,250);
  event('down',2100,4,150,250);event('down',2200,4,150,800);event('up',2800,4,160,250);
  event('down',2900,5,NaN,250);event('up',3500,5,150,250);
  event('down',3600,6,150,250);event('move',3800,6,Infinity,250);event('up',4200,6,170,250);
  const trial={paragraph:{geometry,phases:[{name:'typing',t:0,sentence:0}]},touch:{events},metrics:{touch_coverage_intervals:[[0,5000]]}};
  const found=P.strokes(trial);
  assert.equal(found.length,1);
  assert.equal(found[0].id,2);
  assert.equal(found[0].durationMs,600);
  assert.equal(found[0].mm,650);
  assert.deepEqual(found[0].points.map(e=>e.y),[250,800,900]);
  assert.equal(events.length,16,'raw touch samples are retained');
});
test('sentence timings exclude the rest and first character includes corrected mistakes',()=>{
  const sentences=[{index:0,prompt:'ab',text:'ab',cueMs:100,submittedMs:600},{index:1,prompt:'cd',text:'cd',cueMs:4100,submittedMs:4800}];
  const trial={paragraph:{sentences},config:{idleMs:2000},events:[]};
  for(const [sentence,t,after,added] of [[0,200,'x',1],[0,230,'',0],[0,300,'a',1],[0,500,'ab',1],[1,4400,'c',1],[1,4700,'cd',1]])
    trial.events.push({type:'text_commit',sentence,phase:'typing',t,after,added,removed:added?0:1});
  const [a,b]=P.sentenceMetrics(trial,M);
  assert.equal(a.firstCharacter,'x');assert.equal(a.transcription_ms,300);assert.equal(b.transcription_ms,300);
  assert.equal(b.first_text_after_cue_ms,300);
});

// Run the public standalone scripts with deterministic DOM, sensor and time inputs.
// This exercises the same buttons, start/submit functions, exports and map drawing as the offline file.
function seededRandom(seed) {
  return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
}
function lab(code,source=['A','B'].includes(code)?'browser':'native',journalKeyboard=null,autostart=true,direct=false,random=()=>0.999999999) {
  const html=fs.readFileSync(path.join(__dirname,'../../tapboard-test.html'),'utf8');
  const elements=new Map(), timers=[];
  class Element {
    constructor(){this.checked=false;this.value='';this.children=[];this.classList={toggle(){}};this.events={};this.style={};this.width=1050;this.height=385;this.selectionStart=0;this.selectionEnd=0;this.hidden=false;}
    get value(){return this._value || '';}
    set value(value){this._value=String(value);this.selectionStart=this.selectionEnd=this._value.length;}
    get valueAsNumber(){return this.value===''?NaN:Number(this.value);}
    focus(){} append(...nodes){this.children.push(...nodes);this.textContent=(this.textContent||'')+nodes.map(n=>n.textContent||'').join('');}
    replaceChildren(...nodes){this.children=[];this.textContent='';this.append(...nodes);} remove(){} reportValidity(){return true;}
    addEventListener(name,fn){(this.events[name]??=[]).push(fn);}
    getContext(){return {fillRect(){},strokeRect(){},beginPath(){},arc(){},fill(){},stroke(){},moveTo(){},lineTo(){},fillText(){},save(){},restore(){},rect(){},clip(){}};}
    setRangeText(str,start,end){this.value=this.value.slice(0,start)+str+this.value.slice(end);this.selectionStart=this.selectionEnd=start+str.length;}
  }
  const document=new Element();
  document.body=new Element();document.createElement=()=>new Element();document.createDocumentFragment=document.createElement;
  for(const match of html.matchAll(/\bid="([^"]+)"/g)) elements.set(match[1],new Element());
  document.getElementById=id=>elements.get(id);
  for(const [id,value] of Object.entries({protocol:'paragraph',convSource:source,studyCondition:code,mapCondition:code,mapKind:'measured',paragraphCount:'1',pitchMm:'19.5',participant:'P1',block:'1',trialKind:'measured',language:'en',idleSeconds:'2',touchThreshold:'300'})) elements.get(id).value=value;
  const testMath=Object.assign(Object.create(Math),{random});
  const ctx=vm.createContext({document,console,Intl,Math:testMath,window:null,Element,performance:{now:()=>ctx.clockOffset+ctx.clock,timeOrigin:100000},
    sensorKeyboard:journalKeyboard ?? (source==='native' && ['A','B'].includes(code)?'ConvBoard':'TapBoard+'),clock:0,clockOffset:0,Date:class extends Date {static now(){return 100000+ctx.clockOffset+ctx.clock;}},
    setInterval:(fn,ms)=>{timers.push({fn,ms});},setTimeout:fn=>{fn();},clearInterval(){},crypto:require('node:crypto').webcrypto,
    timerTick:()=>timers.find(timer=>timer.ms===100).fn(),
    Blob,URL,TextDecoder,navigator:{userAgent:'test'},screen:{width:1550,height:900},innerWidth:1550,innerHeight:900,devicePixelRatio:1,
    indexedDB:{open(){return {}; }},addEventListener(){}});
  ctx.window=ctx;
  if(direct) Object.assign(ctx,{location:{origin:'http://127.0.0.1:47831'},AbortController,clearTimeout(){}});
  const run=code=>vm.runInContext(code,ctx);
  for(const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) run(match[1]);
  run(`loadingRecords=false;setPhase(phase);
       db={transaction(){const tx={objectStore(){return {put(){queue(tx)}}}};return tx}};
       const queue=tx=>Promise.resolve().then(()=>tx.oncomplete());
       const j=new TapTouch.Journal();
       j.feed(JSON.stringify({schema:'tapboard-touch/v1',type:'session',seq:0,t:0,sessionId:'s',keyboard:sensorKeyboard,widthPx:1280,widthMm:300,pitchPx:83,startedUnixMs:100000})+'\\n');
       function feed(type,t,id=0,x=0,y=0){clock=t;const e={seq:j.lastSeq+1,type,t:t+clockOffset,id,x,y,keyType:'TAPPER'};
         if(type==='heartbeat')e.wallUnixMs=Date.now();j.feed(JSON.stringify(e)+'\\n');}
       feed('heartbeat',0);
       touchLink.journal=j;touchLink.handle={};touchLink.poll=async()=>{};
       conv.win={closed:false,document:{fullscreenElement:{}},innerHeight:900};
       conv.settings=calibration();conv.geometry=P.geometry(1280,browserDisplayWidthMm,19.5,false);conv.journal=j;
       function tick(type,t,id=0,x=0,y=0){feed(type,t,id,x,y);if(pendingStart)timerTick();if(active){captureTouch(active,time());processStudyTouch();advanceStudyTimer(time());}}
       // Express test times from the immediate Start click without advancing either clock.
       function ready(){if(active){clockOffset+=clock;clock=0;}}
       function typeChar(c){if(browserTrial(active))convKey(c,false,false,'keydown',4);
         else {$('typing').value+=c;commitText('insertText');}}
       `);
  if(autostart) run("$('start').onclick();$('begin').onclick();ready()");
  return {run,elements};
}
test('paragraph setup uses MacKenzie without a sentence editor and explains blocked starts',()=>{
  const {run,elements}=lab('C','native',null,false);
  assert.equal(elements.has('paragraphText'),false);
  assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
  run("touchLink.handle=null;$('start').onclick();$('begin').onclick()");
  assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
  assert.match(elements.get('cueText').textContent,/연결/);
  assert.equal(run('active'),null);
  assert.equal(elements.has('widthMm'),false);assert.equal(elements.has('nativeWidth'),false);
  run("touchLink.handle={};$('start').onclick();$('begin').onclick()");
  assert.equal(run('pendingStart'),null);
  assert.equal(run('active.paragraph.geometry.widthMm'),300);
  assert.equal(run('active.paragraph.geometry.widthPx'),1280);
  assert.equal(run('phase'),'typing');
  assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
});
test('single sentence logging starts with a visible prompt without a native keyboard',()=>{
  const {run,elements}=lab('C','native',null,false);
  run("$('protocol').value='single';$('protocol').onchange();touchLink.handle=null;$('start').onclick();$('begin').onclick()");
  assert.equal(run('phase'),'typing');
  assert.equal(elements.get('prompt').textContent,'my watch fell in the water');
  assert.equal(run('active.config.touchEnabled'),false);
});
for(const direct of [false,true]) test((direct?'direct app':'file journal')+' connection selects the detected keyboard and preserves film choice',()=>{
  const {run,elements}=lab('D','native','ConvBoard',false,direct);
  run('renderTouchStatus()');
  assert.equal(elements.get('studyCondition').value,'B');
  assert.equal(elements.get('condition').value,'ConvBoard · 필름');
  assert.equal(elements.get('mapCondition').value,'B');
  assert.equal(elements.get('convSetup').hidden,false);
  run("j.meta.keyboard='TapBoard+';renderTouchStatus()");
  assert.equal(elements.get('studyCondition').value,'D');
  assert.equal(elements.get('condition').value,'Tapboard+ · Overlay');
  assert.equal(elements.get('convSetup').hidden,false);
  assert.match(elements.get('conditionSync').textContent,/TapBoard/);
});
test('condition changes retain the detected native keyboard while allowing film changes',()=>{
  const {run,elements}=lab('C','native','ConvBoard',false);
  run('renderTouchStatus()');
  assert.equal(elements.get('studyCondition').value,'A');
  run("$('studyCondition').value='D';$('studyCondition').onchange()");
  assert.equal(elements.get('studyCondition').value,'B');
  run("$('studyCondition').value='C';$('studyCondition').onchange()");
  assert.equal(elements.get('studyCondition').value,'A');
  run("$('protocol').value='single';$('protocol').onchange();$('condition').value='Tapboard+ · Overlay';$('condition').onchange()");
  assert.equal(elements.get('condition').value,'ConvBoard · 필름');
  assert.equal(elements.get('studyCondition').value,'B');
  run("$('touchEnabled').checked=false;$('start').onclick();$('begin').onclick()");
  assert.equal(run('active.condition'),'ConvBoard · 필름');
});
test('automatic keyboard selection ignores stale journals and never changes an in-progress trial',()=>{
  const {run,elements}=lab('D','native','ConvBoard',false);
  run('touchLink.handle=null;renderTouchStatus()');
  assert.equal(elements.get('studyCondition').value,'D');
  run("touchLink.handle={};renderTouchStatus();$('start').onclick();j.meta.keyboard='TapBoard+';renderTouchStatus()");
  assert.equal(elements.get('studyCondition').value,'B');
  assert.equal(run('pendingStart.paragraph.condition'),'B');
  run("j.meta.keyboard='ConvBoard';$('begin').onclick();ready();j.meta.keyboard='TapBoard+';renderTouchStatus()");
  assert.equal(elements.get('studyCondition').value,'B');
  assert.equal(run('active.condition'),'B');
  assert.equal(run('active.paragraph.keyboard'),'ConvBoard');
});
test('an explicit browser ConvBoard source is not replaced by the native journal',()=>{
  const {run,elements}=lab('B','browser','TapBoard+',false);
  run('renderTouchStatus()');
  assert.equal(elements.get('studyCondition').value,'B');
  run("$('studyCondition').value='D';$('studyCondition').onchange()");
  assert.equal(elements.get('studyCondition').value,'B');
  assert.equal(elements.get('convSource').value,'browser');
});
test('browser ConvBoard remains accessible while native TapBoard is connected',()=>{
  const {run,elements}=lab('D','native','TapBoard+',false);
  run('renderTouchStatus()');
  assert.equal(elements.get('convSetup').hidden,false);
  run("conv.win=null;$('convSource').value='browser';$('convSource').onchange()");
  assert.equal(elements.get('studyCondition').value,'B');
  assert.equal(elements.get('convBrowserSetup').hidden,false);
  run("$('convSource').value='native';$('convSource').onchange()");
  assert.equal(elements.get('studyCondition').value,'D');
});
for(const [code,source] of [['A','browser'],['C','native']]) test(code+' waits indefinitely and starts immediately at the participant click',()=>{
  const {run,elements}=lab(code,source,null,false);
  run("$('start').onclick()");
  assert.equal(run('phase'),'waiting');
  assert.equal(run('pendingStart.paragraph.startCountdownMs'),0);
  assert.equal(run('active'),null);
  assert.equal(elements.get('begin').hidden,false);
  assert.equal(elements.get('begin').disabled,false);
  assert.equal(elements.get('typing').disabled,true);
  assert.equal(elements.get('prompt').textContent,'');
  for(let t=1000;t<=12000;t+=1000) run(`tick('heartbeat',${t})`);
  assert.equal(run('phase'),'waiting');
  assert.equal(run('pendingStart.paragraph.startCountdownMs'),0);
  assert.equal(run('snapshotRecords().length'),0);
  assert.equal(elements.get('elapsed').textContent,'00:00.0');
  run("$('begin').onclick()");
  assert.equal(run('phase'),'typing');
  assert.equal(run('pendingStart'),null);
  assert.equal(elements.get('countdown').textContent,'');
  assert.equal(elements.get('begin').disabled,true);
  assert.equal(run('active.startedUnix'),112000);
  assert.equal(run('active.participantStartMs'),0);
  assert.equal(run('active.cueMs'),0);
  assert.equal(run('summary(active,time()).duration_ms'),0);
  assert.equal(run('summary(active,time()).task_duration_ms'),0);
  assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
  run("tick('heartbeat',13000);$('begin').onclick();$('start').onclick()");
  assert.equal(run('active.startedUnix'),112000);
  assert.equal(run('active.participantStartMs'),0);
  assert.equal(run("active.events.filter(e=>e.type==='participant_start').length"),1);
  assert.equal(run("active.events.find(e=>e.type==='participant_start').utc"),new Date(112000).toISOString());
});

test('canceling while waiting for participant Start restores practice without a trial',async()=>{
  const {run,elements}=lab('A','browser',null,false);
  run("$('start').onclick();tick('heartbeat',1000)");
  assert.equal(run('phase'),'waiting');
  await run("$('abort').onclick()");
  assert.equal(run('active'),null);
  assert.equal(run('pendingStart'),null);
  assert.equal(run('studyRun'),null);
  assert.equal(run('records.length'),0);
  assert.equal(run('conv.locked'),false);
  assert.equal(run('conv.typing'),true);
  assert.equal(elements.get('typing').disabled,false);
  assert.equal(elements.get('settings').disabled,false);
  run("$('start').onclick();tick('heartbeat',2000)");
  assert.equal(run('phase'),'waiting');
  assert.equal(run('pendingStart.paragraph.startCountdownMs'),0);
  run("$('begin').onclick();ready()");
  assert.equal(run('phase'),'typing');
  assert.equal(run('active.trial'),1);
});

test('changing the native source during participant waiting cannot start recording',()=>{
  const {run,elements}=lab('C','native',null,false);
  run("$('start').onclick();tick('heartbeat',1000);j.meta.sessionId='replacement';$('begin').onclick();ready()");
  assert.equal(run('active'),null);
  assert.equal(run('pendingStart'),null);
  assert.equal(run('records.length'),0);
  assert.equal(elements.get('settings').disabled,false);
  assert.match(elements.get('cueText').textContent,/연결/);
});

test('Start records immediately at the cue and excludes earlier waiting input and touch',()=>{
  const {run,elements}=lab('C','native',null,false);
  run("$('start').onclick()");
  assert.equal(elements.get('countdown').textContent,'');
  assert.equal(elements.get('typing').disabled,true);
  assert.equal(elements.get('settings').disabled,true);
  assert.equal(elements.get('abort').disabled,false);
  assert.equal(run('active'),null);
  assert.equal(run('snapshotRecords().length'),0);
  run("tick('down',100,1);tick('up',200,1);logEvent('keydown',{key:'x'});$('nextPrompt').onclick()");
  run("tick('heartbeat',1000);$('begin').onclick()");
  assert.equal(run('phase'),'typing');
  assert.equal(run('pendingStart'),null);
  assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
  assert.equal(elements.get('typing').disabled,false);
  assert.equal(elements.get('countdown').textContent,'');
  assert.equal(run('active.startedUnix'),101000);
  assert.equal(run('active.cueMs'),0);
  assert.equal(run('active.paragraph.phases[0].name'),'typing');
  assert.equal(run('active.paragraph.phases[0].t'),0);
  assert.equal(run('active.paragraph.homeTask'),'none');
  assert.equal(run('active.paragraph.home.length'),0);
  assert.equal(run('active.rests.length'),0);
  assert.equal(run("active.events.filter(e=>e.type!=='participant_start').every(e=>e.t>=0)"),true);
  assert.equal(run('active.participantStartMs'),0);
  assert.equal(run('active.paragraph.startCountdownMs'),0);
  assert.equal(run("active.events.find(e=>e.type==='participant_start').t"),0);
  assert.equal(run("active.events.find(e=>e.type==='participant_start').utc"),new Date(101000).toISOString());
  assert.equal(run("active.events.some(e=>e.type==='keydown'||e.type==='home_pair')"),false);
  run(`tick('down',1020,2);clock=1025;
    for(const handler of $('typing').events.keydown)handler({key:'a',code:'KeyA',repeat:false});
    typeChar('a');tick('up',1100,2);tick('heartbeat',1150)`);
  assert.equal(run('summary(active,time()).first_key_after_cue_ms'),25);
  assert.equal(run('summary(active,time()).first_text_after_cue_ms'),25);
  assert.equal(run('summary(active,time()).duration_ms'),150);
  assert.equal(run('summary(active,time()).task_duration_ms'),150);
  assert.equal(run('summary(active,time()).first_key_after_participant_start_ms'),25);
  assert.equal(run('active.touch.seed.length'),0);
  assert.equal(run("active.touch.events.filter(e=>['down','up'].includes(e.type)).every(e=>e.id===2 && e.t>=0)"),true);
});

test('Start never waits for F/J contacts or for a contact release',()=>{
  const {run}=lab('C','native',null,false);
  run("$('start').onclick();tick('down',100,7);tick('heartbeat',200);$('begin').onclick();ready()");
  assert.equal(run('phase'),'typing');
  assert.equal(run('active.touch.seed.length'),1);
  assert.equal(run('active.paragraph.home.length'),0);
  run("tick('up',20,7);tick('heartbeat',100)");
  assert.equal(run('phase'),'typing');
  assert.equal(run('active.paragraph.failure'),undefined);
});

test('exports preserve historical preparation timing while new trials have no delay',()=>{
  const {run}=lab('C','native');
  run(`tick('heartbeat',100);
    const previous=JSON.parse(JSON.stringify(active));
    previous.id='historical-preparation';previous.status='completed';previous.endMs=100;
    previous.paragraph.startCountdownMs=5000;previous.participantStartMs=-5000;
    previous.events.find(e=>e.type==='participant_start').t=-5000;
    previous.metrics=summary(previous,100);records.push(previous);
    let exported;download=(name,content)=>exported=JSON.parse(content);exportData('json');`);
  assert.equal(run('exported.trials[0].paragraph.startCountdownMs'),5000);
  assert.equal(run('exported.trials[0].participantStartMs'),-5000);
  assert.equal(run('exported.trials[0].metrics.task_duration_ms'),5100);
  assert.equal(run('exported.trials[1].paragraph.startCountdownMs'),0);
  assert.equal(run('exported.trials[1].participantStartMs'),0);
  assert.equal(run('exported.trials[1].metrics.task_duration_ms'),100);
});

test('canceling and restarting the participant wait creates no empty trial',async()=>{
  const {run,elements}=lab('A','browser',null,false);
  run("$('start').onclick();tick('heartbeat',1000)");
  await run("$('abort').onclick()");
  assert.equal(run('pendingStart'),null);
  assert.equal(run('active'),null);
  assert.equal(run('records.length'),0);
  assert.equal(run('studyRun'),null);
  assert.equal(run('conv.locked'),false);
  assert.equal(run('conv.typing'),true);
  assert.equal(elements.get('typing').disabled,false);
  assert.equal(elements.get('settings').disabled,false);
  run("$('start').onclick();tick('heartbeat',2000);$('begin').onclick()");
  assert.equal(run('phase'),'typing');
  assert.equal(elements.get('countdown').textContent,'');
  assert.equal(run('active.startedUnix'),102000);
  assert.equal(run('active.trial'),1);
});

test('a hidden participant wait is canceled without recording or starting when the tab returns',()=>{
  const {run,elements}=lab('C','native',null,false);
  run("$('start').onclick();tick('heartbeat',1000);document.hidden=true;document.events.visibilitychange.forEach(fn=>fn())");
  assert.equal(run('pendingStart'),null);
  assert.equal(run('records.length'),0);
  assert.equal(elements.get('typing').disabled,false);
  assert.match(elements.get('cueText').textContent,/숨겨져/);
  run("document.hidden=false;clock=6000;timerTick()");
  assert.equal(run('active'),null);
});

test('Start rechecks visibility even before a visibility-change callback runs',()=>{
  const {run,elements}=lab('C','native',null,false);
  run("$('start').onclick();document.hidden=true;$('begin').onclick()");
  assert.equal(run('active'),null);
  assert.equal(run('pendingStart'),null);
  assert.equal(run('records.length'),0);
  assert.match(elements.get('cueText').textContent,/숨겨져/);
});

test('a disconnected, stale or changed native source cannot start a trial on Start',()=>{
  for(const mutation of ['touchLink.handle=null','j.meta.sessionId="changed"','clock=5000','j.integrityFault=true',"feed('end',1001)"]) {
    const {run,elements}=lab('C','native',null,false);
    run("$('start').onclick();tick('heartbeat',1000)");
    run(`${mutation};$('begin').onclick()`);
    assert.equal(run('active===null'),true,mutation);
    assert.equal(run('pendingStart'),null);
    assert.equal(run('records.length'),0);
    assert.equal(elements.get('settings').disabled,false);
    assert.ok(elements.get('cueText').textContent.length>0);
  }
});

test('a browser keyboard resize or touch failure cancels waiting without a partial trial',()=>{
  const {run,elements}=lab('A','browser',null,false);
  run("$('start').onclick();studyFault('ConvBoard 화면 크기가 바뀌었습니다.')");
  assert.equal(run('pendingStart'),null);
  assert.equal(run('active'),null);
  assert.equal(run('records.length'),0);
  assert.equal(run('conv.locked'),false);
  assert.match(elements.get('cueText').textContent,/크기/);
});

test('paragraph practice accepts input without a sensor and starts a clean recorded trial',()=>{
  const {run,elements}=lab('C','native',null,false);
  run(`touchLink.handle=null;
    const practiceInput=$('typing');
    const practiceType=value=>{practiceInput.value=value;practiceInput.events.input[0]({inputType:'insertText',data:value,isComposing:false})};
    const practiceKey=(key,extra={})=>{
      let prevented=false;
      const event={key,currentTarget:practiceInput,repeat:false,preventDefault(){prevented=true},...extra};
      for(const handler of practiceInput.events.keydown) handler(event);
      return prevented;
    };
    practiceType('m');`);
  assert.equal(elements.get('typing').disabled,false);
  assert.equal(elements.get('typing').readOnly,false);
  assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
  assert.equal(elements.get('progressLabel').textContent,'1 / '+FIRST_PHRASE.length);
  assert.equal(elements.get('nextPrompt').hidden,false);
  assert.equal(run('active'),null);
  assert.equal(run('records.length'),0);
  assert.equal(run("practiceKey(' ')") ,false);
  assert.equal(run("practiceKey('Enter',{isComposing:true})"),false);
  assert.equal(run("practiceKey('Enter',{repeat:true})"),true);
  assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
  run("practiceType(mackenziePhrases[0])");
  assert.equal(run("practiceKey(' ')") ,true);
  assert.equal(elements.get('prompt').textContent,SECOND_PHRASE);
  assert.equal(elements.get('typing').value,'');
  run("practiceType('practice only');$('start').onclick();$('begin').onclick()");
  assert.equal(run('active'),null);
  assert.equal(elements.get('typing').disabled,false);
  assert.equal(elements.get('typing').value,'practice only');
  run("touchLink.handle={};$('start').onclick()");
  assert.equal(run('phase'),'waiting');
  assert.equal(run('active'),null);
  assert.equal(run('pendingStart.paragraph.sentences[0].prompt'),FIRST_PHRASE);
  assert.equal(run('records.length'),0);
  assert.equal(elements.get('typing').value,'');
  assert.equal(elements.get('typing').disabled,true);
  assert.equal(elements.get('nextPrompt').hidden,true);
  run("$('begin').onclick()");
  assert.equal(run('phase'),'typing');
  assert.equal(run('active.text'),'');
  assert.equal(run("active.events.some(e=>e.type==='input'||e.type==='text_commit')"),false);
  assert.equal(elements.get('typing').disabled,false);
});
test('practice uses every shuffled phrase once, stays stable while rendering and reshuffles after 500',()=>{
  const {run,elements}=lab('C','native',null,false,false,seededRandom(17));
  assert.equal(run('mackenziePhrases.length'),500);
  const first=elements.get('prompt').textContent, seen=[];
  assert.notEqual(first,FIRST_PHRASE);
  for(let i=0;i<500;i++) {
    seen.push(elements.get('prompt').textContent);
    run('renderPrompt();previewParagraph();renderTouchStatus()');
    assert.equal(elements.get('prompt').textContent,seen.at(-1));
    if(i===499) break;
    run("$('nextPrompt').onclick()");
  }
  assert.equal(new Set(seen).size,500);
  assert.deepEqual([...seen].sort(),JSON.parse(run('JSON.stringify(mackenziePhrases)')).sort());
  assert.match(elements.get('phraseLabel').textContent,/500 \/ 500/);
  run("$('nextPrompt').onclick()");
  const next=elements.get('prompt').textContent;
  assert.notEqual(next,seen.at(-1));
  assert.equal(elements.get('typing').value,'');
  run("$('typing').value='my';$('paragraphCount').value='2';$('paragraphCount').onchange()");
  assert.equal(elements.get('typing').value,'my');
  assert.equal(elements.get('prompt').textContent,next);
  assert.equal(elements.get('typing').disabled,false);
  assert.equal(run('records.length'),0);
});
test('browser ConvBoard can practice before logging and stops typing while waiting for Start',()=>{
  const {run,elements}=lab('A','browser',null,false);
  assert.equal(run('conv.typing'),true);
  run("for(const key of mackenziePhrases[0]) convKey(key===' '?'Space':key,false,false,'keydown',1)");
  assert.equal(elements.get('typing').value,FIRST_PHRASE);
  assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
  assert.equal(run('active'),null);
  assert.equal(run('records.length'),0);
  run("convKey('Space',false,false,'keydown',3)");
  assert.equal(elements.get('typing').value,'');
  assert.equal(elements.get('prompt').textContent,SECOND_PHRASE);
  run("convKey('c',false,false,'keydown',4);convKey('Enter',false,false,'keydown',5)");
  assert.equal(elements.get('prompt').textContent,THIRD_PHRASE);
  run("$('start').onclick();convKey('x',false,false,'keydown',6)");
  assert.equal(run('phase'),'waiting');
  assert.equal(run('conv.typing'),false);
  assert.equal(run('active'),null);
  assert.equal(elements.get('typing').value,'');
  run("$('begin').onclick();convKey('a',false,false,'keydown',7)");
  assert.equal(run('conv.typing'),true);
  assert.equal(run('active.text'),'a');
});
for(const code of ['A','C']) test(code+' native Space submits a completed sentence without affecting spaces, edits or IME',()=>{
  const {run,elements}=lab(code,'native');
  run(`function nativePress(key,extra={}) {
    let prevented=false;
    const event={target:$('typing'),currentTarget:$('typing'),key,code:key===' '?'Space':key,
      repeat:false,preventDefault(){prevented=true},...extra};
    for(const handler of $('typing').events.keydown)handler(event);
    for(const handler of document.events.keydown)handler(event);
    return prevented;
  }
  $('typing').value='my';commitText();`);
  assert.equal(run("nativePress(' ')") ,false);
  assert.equal(run('phase'),'typing');
  run("clock=100;$('typing').value=active.prompt;commitText();$('typing').selectionStart=$('typing').selectionEnd=3");
  assert.equal(run("nativePress(' ')") ,false);
  run("$('typing').selectionStart=0;$('typing').selectionEnd=$('typing').value.length");
  assert.equal(run("nativePress(' ')") ,false);
  run("$('typing').selectionStart=$('typing').selectionEnd=$('typing').value.length");
  for(const flag of ['ctrlKey','altKey','metaKey','shiftKey','isComposing'])
    assert.equal(run(`nativePress(' ',{${flag}:true})`),false);
  assert.equal(run("nativePress(' ',{keyCode:229})"),false);
  run('composing=true');assert.equal(run("nativePress(' ')") ,false);run('composing=false');
  assert.equal(run("nativePress(' ',{repeat:true})"),true);
  assert.equal(run('phase'),'typing');
  assert.equal(run('active.paragraph.index'),0);
  run('clock=300');assert.equal(run("nativePress(' ')") ,true);
  assert.equal(run('phase'),'inter_rest');
  assert.equal(run('active.paragraph.sentences[0].text'),FIRST_PHRASE);
  assert.equal(run('active.paragraph.sentences[0].submittedMs'),300);
  assert.equal(run("active.events.filter(e=>e.type==='sentence_submit').length"),1);
  assert.equal(elements.get('typing').value,'');
  run("tick('heartbeat',1000);tick('heartbeat',2000);tick('heartbeat',3000);tick('heartbeat',3299)");
  assert.equal(run('phase'),'inter_rest');
  run("tick('heartbeat',3300)");
  assert.equal(run('phase'),'typing');
  assert.equal(elements.get('prompt').textContent,SECOND_PHRASE);
  assert.equal(run("nativePress(' ',{repeat:true})"),true);
  assert.equal(run('active.paragraph.index'),1);
  run("clock=3400;$('typing').value='typo';commitText()");
  assert.equal(run("nativePress('Enter')"),true);
  assert.equal(run('active.paragraph.sentences[1].text'),'typo');
  assert.equal(run('phase'),'inter_rest');
});

test('browser ConvBoard uses ordinary spaces inside a sentence and Space submits all three sentences',async()=>{
  const {run,elements}=lab('A','browser');
  run("convKey('m',false,false,'keydown',1);convKey('y',false,false,'keydown',1);convKey('Space',false,false,'keydown',1)");
  assert.equal(run('active.text'),'my ');
  assert.equal(run('phase'),'typing');
  run("$('typing').value=active.prompt;commitText();$('typing').selectionStart=$('typing').selectionEnd=2;convKey('Space',false,false,'keydown',1)");
  assert.equal(run('active.text'),'my  watch fell in the water');
  assert.equal(run('phase'),'typing');
  run("$('typing').value='';commitText()");
  for(const prompt of [FIRST_PHRASE,SECOND_PHRASE,THIRD_PHRASE]) {
    run("for(const key of active.prompt){clock+=10;convKey(key===' '?'Space':key,false,false,'keydown',1)}");
    assert.equal(run('active.text'),prompt);
    assert.equal(run('phase'),'typing');
    run("tick('heartbeat',clock);convKey('Space',false,false,'keydown',1)");
    if(prompt!==THIRD_PHRASE) {
      assert.equal(run('phase'),'inter_rest');
      run("convKey('Space',false,false,'keydown',1)");
      assert.equal(elements.get('typing').value,'');
      run("tick('heartbeat',clock+1000);tick('heartbeat',clock+1000);tick('heartbeat',clock+1000)");
    }
  }
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('records.length'),1);
  assert.equal(run('records[0].status'),'completed');
  assert.equal(run('records[0].text'),[FIRST_PHRASE,SECOND_PHRASE,THIRD_PHRASE].join(' '));
  assert.equal(run("records[0].events.filter(e=>e.type==='sentence_submit').length"),3);
  assert.equal(run('records[0].metrics.accuracy_pct'),100);
});

for(const code of ['A','B','C','D']) test(code+' accepts 1920px native coordinates with a 150% scaled browser',()=>{
  const {run,elements}=lab(code,'native',null,false);
  run(`j.meta.widthPx=1920;j.meta.pitchPx=125;
    screen.width=1280;screen.height=800;devicePixelRatio=1.5;
    renderTouchStatus();$('start').onclick();$('begin').onclick();ready()`);
  assert.equal(run('phase'),'typing');
  assert.equal(run('active.paragraph.geometry.widthPx'),1920);
  assert.equal(run('active.paragraph.displayWidthPx'),1920);
  assert.equal(run('active.paragraph.geometry.pitchPx'),125);
  assert.equal(run('active.paragraph.geometry.mmPerPx'),300/1920);
  assert.equal(run('active.touch.nativeWidthPx'),1920);
  assert.equal(run('active.touch.nativeWidthMm'),300);
  assert.match(elements.get('displayCalibration').textContent,/300mm/);
  assert.match(elements.get('displayCalibration').textContent,/1920 px/);
  assert.equal(run('active.paragraph.home.length'),0);
});
test('browser keyboard calibration and recorded width stay in the lower window CSS coordinates',()=>{
  const {run,elements}=lab('A','browser',null,false);
  run(`conv.geometry=P.geometry(1440,browserDisplayWidthMm,19.5,false);
    devicePixelRatio=1.5;renderTouchStatus();$('start').onclick();$('begin').onclick();ready()`);
  assert.equal(run('phase'),'typing');
  assert.equal(run('active.paragraph.geometry.widthPx'),1440);
  assert.equal(run('active.paragraph.displayWidthPx'),1440);
  assert.equal(run('active.paragraph.geometry.mmPerPx'),302/1440);
  assert.equal(run('active.paragraph.geometry.coordinateSpace'),'ConvBoard CSS pixels');
  assert.match(elements.get('displayCalibration').textContent,/1440 CSS px/);
});
test('missing or invalid native width blocks calibrated logging instead of guessing 1280px',()=>{
  const {run,elements}=lab('C','native',null,false);
  for(const width of ['undefined','null','0','-1','1920.5','"1920"']) {
    run(`j.meta.widthPx=${width};renderTouchStatus();$('start').onclick();$('begin').onclick()`);
    assert.equal(run('active'),null);
    assert.match(elements.get('cueText').textContent,/가로 해상도/);
    assert.match(elements.get('displayCalibration').textContent,/자동 감지/);
  }
});
test('native calibration follows the app monitor width and explicit overrides',()=>{
  const {run,elements}=lab('A','native',null,false);
  for(const [widthMm,pitchPx] of [[302,124],[310,121]]) {
    run(`j.meta.widthPx=1920;j.meta.widthMm=${widthMm};j.meta.pitchPx=${pitchPx};
      renderTouchStatus();var prepared=prepareParagraph(prepareStudyRun())`);
    assert.equal(run('prepared.geometry.widthMm'),widthMm);
    assert.equal(run('prepared.geometry.pitchPx'),pitchPx);
    assert.equal(run('prepared.geometry.mmPerPx'),widthMm/1920);
    assert.match(elements.get('displayCalibration').textContent,new RegExp(widthMm+'mm'));
  }
});
test('missing physical calibration blocks a new paragraph without guessing a monitor width',()=>{
  const {run,elements}=lab('C','native',null,false);
  for(const width of ['undefined','null','0','-1','NaN','"300"']) {
    run(`j.meta.widthMm=${width};renderTouchStatus();$('start').onclick();$('begin').onclick()`);
    assert.equal(run('active'),null);
    assert.match(elements.get('cueText').textContent,/보정값/);
    assert.match(elements.get('displayCalibration').textContent,/자동 감지/);
  }
});
for(const code of ['A','B','C','D'])test(code+' standalone paragraph from Start to typing, maps and export',async()=>{
  const {run,elements}=lab(code);
  assert.equal(run('phase'),'typing');assert.equal(run('active.paragraph.home.length'),0);
  run("tick('heartbeat',300);clock=330;typeChar('a');clock=370;typeChar('b')");
  assert.equal(run('phase'),'typing');assert.equal(run('active.text'),'ab');
  run("tick('down',400,3,550,310);tick('move',600,3,565,310);tick('up',900,3,550,310);tick('heartbeat',950);clock=1000;submitSentence()");
  assert.equal(run('phase'),'inter_rest');assert.equal(elements.get('prompt').textContent||'','');
  // The first rest has no contacts. The second has three, including a contact on Enter.
  run("tick('heartbeat',2000);tick('heartbeat',3000);tick('heartbeat',3999)");
  assert.equal(run('phase'),'inter_rest');
  run("tick('heartbeat',4000);clock=4100;typeChar('c');clock=4200;typeChar('d');tick('heartbeat',4300);submitSentence()");
  assert.equal(run('phase'),'inter_rest');
  run("tick('down',4400,1);tick('down',4420,2);tick('down',4440,3);tick('heartbeat',5300);tick('heartbeat',6300);tick('heartbeat',7299)");
  assert.equal(run('phase'),'inter_rest');
  run("tick('heartbeat',7300)");
  assert.equal(run('phase'),'typing');
  run("tick('up',7310,1);tick('up',7320,2);tick('up',7330,3);clock=7400;typeChar('e');clock=7500;typeChar('f');tick('heartbeat',7600);submitSentence()");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('records[0].status'),'completed');assert.equal(run('records[0].text'),'ab cd ef');
  assert.equal(run('records[0].metrics.touch_quality'),'complete');assert.equal(run('P.strokes(records[0]).length'),1);
  assert.equal(run('records[0].metrics.transcription_ms'),240);
  assert.equal(elements.get('maps').hidden,false);
  assert.equal(elements.get('homeMap').hidden,true);
  assert.equal(elements.get('homeMapTitle').hidden,true);
  assert.equal(elements.get('saveHome').hidden,true);
  run("let exported;download=(name,content)=>exported=content;exportData('json')");
  const trial=JSON.parse(run('exported')).trials[0];
  assert.equal(trial.sentenceMetrics.length,3);assert.equal(trial.sentenceMetrics[1].first_text_after_cue_ms,100);
  assert.equal(trial.paragraph.geometry.keys.length,79);assert.equal(trial.paragraph.condition,code);
  assert.equal(trial.explorationStrokes.length,1);
  assert.equal(trial.explorationStrokes[0].durationMs,500);
  await run("const json=exported;const input={files:[{name:'export.json',text:async()=>json}]};$('mapFile').onchange({target:input})");
  assert.equal(elements.get('mapSource').textContent,'export.json');
  assert.equal(elements.get('maps').hidden,false);
  run("$('localMaps').onclick()");
  run("exportData('events')");assert.match(run('exported'),/keyboard_geometry/);assert.match(run('exported'),/inter_rest/);
});
test('a lost stream faults the study and a legacy record never appears on a calibrated map',()=>{
  const {run,elements}=lab('C');
  run("tick('heartbeat',100);tick('reset',200)");
  assert.equal(run('phase'),'fault');assert.ok(run('active.paragraph.failure'));
  run("active=null;records=[{condition:'C',status:'completed',kind:'measured',metrics:{touch_quality:'complete'}}];renderMaps()");
  assert.equal(elements.get('maps').hidden,true);
});
test('ConvBoard pointer callbacks capture untyped movement, reuse contact IDs and enter text only in the typing phase',()=>{
  const {run}=lab('A','browser',null,false);
  // Reopen a real ConvBoardWindow controller against a small popup DOM.
  run(`const pad=new ConvBoardWindow(), nodes=[], keys=[], faults=[];
    const doc=new Element();doc.body=new Element();doc.documentElement=new Element();
    doc.createElement=()=>{const el=new Element();nodes.push(el);return el};
    const popup={document:doc,innerWidth:1550,innerHeight:900,screen:{width:1550,height:900},
      performance:{timeOrigin:100000},setInterval:()=>1,clearInterval(){},addEventListener(){},closed:false};
    window.open=()=>popup;pad.open({widthMm:310,pitchMm:19.5},(...args)=>keys.push(args),s=>faults.push(s));
    const surface=nodes[0];surface.setPointerCapture=()=>{};
    const keyF=pad.geometry.keys.find(k=>k.label==='f');
    function point(type,t,dx=0){clock=t;surface.events[type][0]({preventDefault(){},pointerType:'touch',
      pointerId:2,timeStamp:t,clientX:keyF.x+keyF.w/2+dx,clientY:keyF.y+keyF.h/2})}
    point('pointerdown',100);point('pointermove',400,12);point('pointerup',600);
    pad.typing=true;point('pointerdown',700);point('pointerup',740);`);
  assert.equal(run("pad.journal.rows.filter(e=>['down','move','up'].includes(e.type)).length"),5);
  assert.equal(run("keys.map(k=>k[0]+':'+k[3]).join(',')"),'f:keydown,f:keyup');
  assert.equal(run('faults.length'),0);
});

test('browser keyboard excludes lower-screen palms from contacts, trial seeds and resting metrics',()=>{
  const {run}=lab('A','browser',null,false);
  run(`const pad=new ConvBoardWindow(), nodes=[], faults=[];
    const doc=new Element();doc.body=new Element();doc.documentElement=new Element();
    doc.createElement=()=>{const el=new Element();nodes.push(el);return el};
    const popup={document:doc,innerWidth:1550,innerHeight:900,screen:{width:1550,height:900},
      performance:{timeOrigin:100000},setInterval:()=>1,clearInterval(){},addEventListener(){},closed:false};
    window.open=()=>popup;pad.open({widthMm:310,pitchMm:19.5},()=>{},s=>faults.push(s));
    const surface=nodes[0];surface.setPointerCapture=()=>{};
    const bounds=pad.geometry.recordingBounds;
    function point(type,t,id,x,y){clock=t;surface.events[type][0]({preventDefault(){},pointerType:'touch',
      pointerId:id,timeStamp:t,clientX:x,clientY:y})}
    point('pointerdown',50,7,600,850);
    point('pointermove',100,7,600,200);
    point('pointerdown',200,2,bounds.left,0);
    point('pointermove',400,2,500,800);
    point('pointerup',800,2,500,850);
    point('pointerup',900,7,600,200);
    point('pointerdown',910,8,bounds.right,100);
    surface.events.pointercancel[0]({pointerId:8});
    point('pointerdown',920,9,600,bounds.bottom);
    surface.events.lostpointercapture[0]({pointerId:9});
    pad.journal.feed(JSON.stringify({seq:pad.journal.lastSeq+1,type:'heartbeat',t:1000,wallUnixMs:101000})+'\\n');
    const capture=pad.journal.capture(100000,1000,300);
    const measured=TapTouch.summarize(capture,1000);`);
  assert.equal(run("capture.events.filter(e=>['down','move','up'].includes(e.type)).length"),3);
  assert.equal(run("capture.events.filter(e=>['down','move','up'].includes(e.type)).every(e=>e.id===2)"),true);
  assert.equal(run('capture.recordingPolicy'),'contact-down-in-keyboard');
  assert.equal(run('capture.recordingBounds.bottom'),run('pad.geometry.recordingBounds.bottom'));
  assert.equal(run('measured.touch_contact_count'),1);
  assert.equal(run('measured.physical_contact_ms'),600);
  assert.equal(run('measured.physical_rest_ms'),300);
  assert.equal(run('measured.touch_quality'),'complete');
  assert.equal(run('faults.length'),0);
  assert.equal(run('pad.journal.capture(100500,400,300).seed.map(e=>e.id).join()'),'2');
  run("point('pointerdown',1100,7,600,200);point('pointerup',1150,7,600,200)");
  assert.equal(run("pad.journal.rows.filter(e=>e.id===7).length"),2);
});

for(const code of ['A','B']) test(code+' Windows ConvBoard uses native geometry, typing and touch stream',async()=>{
  const {run,elements}=lab(code,'native');
  assert.equal(run('phase'),'typing');
  assert.equal(run('active.paragraph.touchSource'),'windows-touch');
  assert.equal(run('active.paragraph.geometry.pitchPx'),83);
  assert.equal(run('phase'),'typing');assert.equal(elements.get('typing').readOnly,false);
  run("clock=300;typeChar('a');tick('heartbeat',350);const handleEnter=()=>document.events.keydown[0]({target:$('typing'),key:'Enter',preventDefault(){}});handleEnter()");
  assert.equal(run('phase'),'inter_rest');
  run("tick('heartbeat',1200);tick('heartbeat',2100);tick('heartbeat',3100);tick('heartbeat',3350);clock=3420;typeChar('c');tick('heartbeat',3500);handleEnter()");
  assert.equal(run('phase'),'inter_rest');
  run("tick('heartbeat',4500);tick('heartbeat',5500);tick('heartbeat',6500);clock=6600;typeChar('e');tick('heartbeat',6700);handleEnter()");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('records[0].touch.source'),'windows-touch');
  assert.equal(run('records[0].status'),'completed');assert.equal(run('records[0].metrics.touch_quality'),'complete');
});
test('native A/B and C/D use the actual journal keyboard before starting a trial',()=>{
  for(const [code,sensor,expected] of [['A','TapBoard+','C'],['C','ConvBoard','A']]) {
    const labState=lab(code,'native',sensor);
    assert.equal(labState.run('active.condition'),expected);
    assert.equal(labState.run('active.paragraph.keyboard'),sensor);
  }
});

test('the served standalone uses the direct feed to start, show a sentence and detect an app switch',async()=>{
  const {run,elements}=lab('C','native',null,false,true);
  assert.equal(elements.get('connectTouch').hidden,true);
  await run(`delete touchLink.poll;touchLink.journal=new TapTouch.Journal();
    let reply={session:j.meta,seed:[],heartbeat:j.heartbeat,cursor:j.lastSeq};
    window.fetch=async()=>({ok:true,json:async()=>reply});touchLink.poll()`);
  run("$('start').onclick();$('begin').onclick()");assert.equal(run('phase'),'typing');
  async function batch(events,at) {
    await run(`clock=${at};reply={events:${JSON.stringify(events)}.map(([type,t,id=0],i)=>({type,t,id,seq:touchLink.journal.lastSeq+i+1,
        keyType:'TAPPER',x:530+id*80,y:290,...(type==='heartbeat'?{wallUnixMs:100000+t}:{})}))};
      touchLink.poll()`);
    run("timerTick();if(active){captureTouch(active,time());processStudyTouch()}");
  }
  await batch([['heartbeat',100]],100);
  assert.equal(run('phase'),'typing');assert.equal(elements.get('prompt').textContent,FIRST_PHRASE);
  await run("reply={session:{...j.meta,sessionId:'other'},seed:[],cursor:0,heartbeat:null};touchLink.poll()");
  run("captureTouch(active,time());processStudyTouch()");
  assert.equal(run('phase'),'fault');assert.equal(run('active.touch.sessionId'),'s');
});

function firstParagraph(run) {
  run("clock=250;typeChar('a');tick('heartbeat',300);submitSentence();tick('heartbeat',1300);tick('heartbeat',2300);tick('heartbeat',3300)");
  run("clock=3350;typeChar('c');tick('heartbeat',3400);submitSentence();tick('heartbeat',4400);tick('heartbeat',5400);tick('heartbeat',6400)");
  run("clock=6450;typeChar('e');tick('heartbeat',6500);submitSentence()");
}
test('each paragraph starts immediately on its Start click and advances MacKenzie phrases',async()=>{
  const {run,elements}=lab('C','native',null,false);
  run("$('paragraphCount').value='2';$('paragraphCount').onchange();$('start').onclick();$('begin').onclick();ready()");
  assert.equal(run('active.paragraph.count'),2);assert.equal(run('active.paragraph.number'),1);
  firstParagraph(run);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('records.length'),1);assert.equal(run('records[0].status'),'completed');
  assert.equal(run('active'),null);
  assert.equal(run('pendingStart.paragraph.number'),2);assert.equal(run('phase'),'waiting');
  assert.equal(run('pendingStart.paragraph.startCountdownMs'),0);
  assert.equal(elements.get('elapsed').textContent,'00:00.0');
  run("tick('heartbeat',7500);tick('heartbeat',8500)");
  assert.equal(run('phase'),'waiting');
  assert.equal(run('active'),null);
  assert.equal(elements.get('elapsed').textContent,'00:00.0');
  run("$('begin').onclick()");
  assert.equal(run('phase'),'typing');
  assert.equal(elements.get('typing').disabled,false);
  assert.equal(elements.get('countdown').textContent,'');
  assert.equal(elements.get('prompt').textContent,'breathing is difficult');
  assert.equal(run('active.cueMs'),0);
  assert.equal(run('active.participantStartMs'),0);
  run("clock=8650;typeChar('x');tick('heartbeat',8700);submitSentence();tick('heartbeat',9700);tick('heartbeat',10700);tick('heartbeat',11700)");
  run("clock=11750;typeChar('y');tick('heartbeat',11800);submitSentence();tick('heartbeat',12800);tick('heartbeat',13800);tick('heartbeat',14800)");
  run("clock=14850;typeChar('z');tick('heartbeat',14900);submitSentence()");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('active'),null);assert.equal(run('records.length'),2);assert.equal(run('studyRun'),null);
  assert.equal(run('records[0].paragraph.runId'),run('records[1].paragraph.runId'));
  assert.equal(run('records[1].paragraph.sentences.length'),3);
  assert.equal(run('records[1].startedUnix-records[0].startedUnix-records[0].endMs'),2000);
  assert.equal(run('records[1].rests.some(r=>r.kind==="inter_paragraph")'),false);
  assert.equal(run('records[1].paragraph.startCountdownMs'),0);
  assert.equal(run('records[1].metrics.touch_quality'),'complete');
  run("let exported;download=(name,content)=>exported=content;exportData('json')");
  const exported=JSON.parse(run('exported'));
  assert.equal(exported.trials[1].paragraph.number,2);assert.equal(exported.trials[1].paragraph.count,2);
});
test('aborting the paragraph break stops the remaining run',async()=>{
  const {run}=lab('A','native',null,false);
  run("$('paragraphCount').value='3';$('paragraphCount').onchange();$('start').onclick();$('begin').onclick();ready()");
  firstParagraph(run);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('phase'),'waiting');
  await run("finish('aborted')");
  run("tick('heartbeat',7500);tick('heartbeat',8500);tick('heartbeat',9500);tick('heartbeat',10500);tick('heartbeat',11500);tick('heartbeat',12500)");
  assert.equal(run('active'),null);assert.equal(run('pendingStart'),null);assert.equal(run('studyRun'),null);
  assert.equal(run('records.length'),1);assert.equal(run('records[0].status'),'completed');
});
test('paragraph count validates and reserves stable shuffled three-phrase paragraphs with source indices',()=>{
  const {run,elements}=lab('C','native',null,false,false,seededRandom(45));
  run("$('paragraphCount').value='0';$('start').onclick();$('begin').onclick()");assert.equal(run('active'),null);
  assert.match(elements.get('cueText').textContent,/문단/);
  run("$('paragraphCount').value='2';$('paragraphCount').onchange();var plan=prepareStudyRun()");
  const reserved=run('JSON.stringify(plan.paragraphs)');
  assert.equal(run('plan.paragraphs.length'),2);
  assert.equal(run('plan.paragraphs.every(p=>p.length===3)'),true);
  assert.equal(run('new Set(plan.paragraphs.flat()).size'),6);
  assert.notEqual(run('plan.paragraphs[0][0]'),FIRST_PHRASE);
  assert.equal(run('plan.phraseOrder'),'shuffled-cycle');
  assert.equal(run('plan.paragraphs.flat().every((phrase,i)=>phrase===mackenziePhrases[plan.phraseIndices.flat()[i]])'),true);
  assert.equal(run('JSON.stringify(prepareStudyRun().paragraphs)'),reserved);
  run("$('paragraphCount').value='100';$('paragraphCount').onchange();plan=prepareStudyRun()");
  assert.equal(run('plan.paragraphs.length'),100);
  assert.equal(run('plan.paragraphs.every(p=>p.length===3)'),true);
  assert.equal(run('new Set(plan.paragraphs.flat()).size'),300);
  assert.equal(run('JSON.stringify(plan.paragraphs.slice(0,2))'),reserved);
  assert.equal(run('plan.paragraphs.flat().every((phrase,i)=>phrase===mackenziePhrases[plan.phraseIndices.flat()[i]])'),true);
  run("$('paragraphCount').value='3';$('paragraphCount').onchange()");
  run("$('start').onclick();$('begin').onclick();ready()");assert.equal(run('active.paragraph.sentences.length'),3);
  assert.equal(run('active.paragraph.phraseOrder'),'shuffled-cycle');
  assert.equal(run('active.paragraph.sentences.every(s=>s.prompt===mackenziePhrases[s.sourceIndex])'),true);
  const other=lab('C','native',null,false,false,seededRandom(46));
  assert.notEqual(other.run('JSON.stringify(prepareStudyRun().paragraphs)'),JSON.stringify(JSON.parse(reserved).slice(0,1)));
});

test('failed and canceled starts preserve the random plan while displayed aborted sentences advance it',async()=>{
  const {run}=lab('C','native',null,false,false,seededRandom(99));
  run("$('paragraphCount').value='3';var reservedPlan=prepareStudyRun();var expected=reservedPlan.paragraphs.flat();var expectedIndices=reservedPlan.phraseIndices.flat()");
  run("touchLink.handle=null;$('start').onclick()");
  assert.equal(run('active'),null);assert.equal(run('pendingStart'),null);
  assert.equal(run('prepareStudyRun().paragraphs[0][0]'),run('expected[0]'));
  run("touchLink.handle={};$('start').onclick()");
  assert.equal(run('pendingStart.paragraph.sentences[0].prompt'),run('expected[0]'));
  await run("$('abort').onclick()");
  assert.equal(run('records.length'),0);
  assert.equal(run('prepareStudyRun().paragraphs[0][0]'),run('expected[0]'));
  for(let i=0;i<8;i++) {
    run("$('start').onclick();$('begin').onclick()");
    assert.equal(run('active.prompt'),run(`expected[${i}]`));
    assert.equal(run('active.paragraph.sentences[0].sourceIndex'),run(`expectedIndices[${i}]`));
    const current=run('active.prompt');
    run('renderPrompt();renderTouchStatus();renderMetrics(active,time())');
    assert.equal(run('active.prompt'),current);
    await run("finish('aborted')");
    assert.equal(run('prepareStudyRun().paragraphs[0][0]'),run(`expected[${i+1}]`));
  }
  assert.equal(run('new Set(records.map(r=>r.paragraph.sentences[0].sourceIndex)).size'),8);
  assert.equal(run('records.every(r=>r.paragraph.sentences[0].prompt===mackenziePhrases[r.paragraph.sentences[0].sourceIndex])'),true);
});

test('completed runs draw the next unused shuffled sentences and preserve their order in export',async()=>{
  const {run}=lab('C','native',null,false,false,seededRandom(53));
  run("$('paragraphCount').value='2';var planned=prepareStudyRun();var expectedRun=planned.paragraphs;var expectedSource=planned.phraseIndices;$('paragraphCount').value='1';$('start').onclick();$('begin').onclick();ready()");
  firstParagraph(run);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('phase'),'done');assert.equal(run('studyRun'),null);
  assert.equal(run('JSON.stringify(records[0].paragraph.sentences.map(s=>s.prompt))'),run('JSON.stringify(expectedRun[0])'));
  run("$('start').onclick();$('begin').onclick();ready()");
  assert.equal(run('active.prompt'),run('expectedRun[1][0]'));
  assert.equal(run('JSON.stringify(active.paragraph.sentences.map(s=>s.sourceIndex))'),run('JSON.stringify(expectedSource[1])'));
  run("let randomExport;download=(name,content)=>randomExport=content;exportData('json')");
  const exported=JSON.parse(run('randomExport'));
  assert.equal(exported.trials[0].paragraph.phraseOrder,'shuffled-cycle');
  assert.equal(exported.trials[1].paragraph.phraseOrder,'shuffled-cycle');
  assert.deepEqual(exported.trials[0].paragraph.sentences.map(s=>s.sourceIndex),JSON.parse(run('JSON.stringify(expectedSource[0])')));
  assert.deepEqual(exported.trials[1].paragraph.sentences.map(s=>s.prompt),JSON.parse(run('JSON.stringify(expectedRun[1])')));
});

test('failed automatic reconnection restores setup after the completed paragraph',async()=>{
  const {run,elements}=lab('C','native',null,false);
  run("$('paragraphCount').value='2';$('paragraphCount').onchange();$('start').onclick();$('begin').onclick();ready()");
  firstParagraph(run);
  run('touchLink.handle=null');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('records.length'),1);
  assert.equal(run('records[0].status'),'completed');
  assert.equal(run('records[0].metrics.touch_quality'),'complete');
  assert.equal(run('active'),null);assert.equal(run('studyRun'),null);
  assert.equal(elements.get('paragraphSettings').hidden,false);
  assert.equal(elements.get('settings').disabled,false);
  assert.equal(elements.get('start').disabled,false);
  assert.match(elements.get('cueText').textContent,/연결/);
});
