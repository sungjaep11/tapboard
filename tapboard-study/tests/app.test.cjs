const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dist = path.join(__dirname, '..', 'dist');

function testStorage() {
  const data=new Map();
  const storage={data,failNext:false,open(){
    const request={};
    queueMicrotask(()=>{request.result=database;request.onsuccess();});
    return request;
  }};
  const database={close(){},transaction(name,mode){
    assert.equal(name,'trials');
    const changes=[],tx={error:null,objectStore(){return {
      getAll(){const request={};queueMicrotask(()=>{request.result=structuredClone([...data.values()]);request.onsuccess();});return request;},
      put(record){changes.push(['put',structuredClone(record)]);},
      delete(id){changes.push(['delete',id]);}
    };}};
    if(mode==='readwrite') queueMicrotask(()=>{
      if(storage.failNext){storage.failNext=false;tx.error=new Error('Simulated storage failure');tx.onabort();return;}
      for(const [op,value] of changes) {if(op==='put')data.set(value.id,value);else data.delete(value);}
      tx.oncomplete();
    });
    return tx;
  }};
  return storage;
}

async function recordedPage() {
  const storage=testStorage(),page=await app(false,{indexedDB:storage});
  for(const participant of ['P01','P02','P03']) {
    page.get('participant').value=participant;
    await page.click('start');await page.click('begin');await page.click('finish');
  }
  return {page,storage};
}

async function groupedHomingPage() {
  const {page,storage}=await recordedPage();
  page.read(`for(const [i,r] of records.slice(0,2).entries()) {
    r.protocol='homing';r.trial=1;r.participant='P01';r.condition='C';r.prompt='f';r.text=i?'j':'f';
    r.cueMs=0;r.endMs=400+i*200;
    r.homing={runId:'saved-homing-run',runTrial:1,number:i+1,count:2,target:'f',response:r.text,responseMs:r.endMs,
      correct:i===0,keyboard:'TapBoard+',condition:'C',touchSource:'windows-touch',geometry:{},phases:[]};
    r.metrics=summary(r);persist(r);
  }renderRecords()`);
  await page.read('saveQueue');
  return {page,storage};
}

test('homing run rows and summary exports aggregate answers while JSON keeps each original sample',async()=>{
  const {page,storage}=await groupedHomingPage();
  assert.equal(page.get('records').children.length,2);
  assert.equal(Number(page.get('recordCount').textContent),2);
  assert.match(page.get('recordSelection').textContent,/전체 2개/);
  assert.equal(page.read('groupedRecords()[0].metrics.accuracy_pct'),50);
  assert.equal(page.read('groupedRecords()[0].metrics.homing_response_ms'),500);
  assert.equal(page.read('groupedRecords()[0].metrics.homing_mean_correct_response_ms'),400);
  const reloaded=await app(false,{indexedDB:storage});
  assert.equal(reloaded.get('records').children.length,2);
  assert.equal(reloaded.read('groupedRecords()[0].members.length'),2);
  page.get('recordProtocol').value='homing';page.get('recordProtocol').onchange();
  page.get('selectRecords').checked=true;page.get('selectRecords').onchange();
  page.read('download=(name,content)=>{globalThis.exported=JSON.parse(content);}');
  await page.click('exportSelected');
  assert.equal(page.context.exported.trials.length,2);
  assert.equal(page.context.exported.homingRuns.length,1);
  assert.equal(page.context.exported.homingRuns[0].accuracy_pct,50);
  assert.equal(page.context.exported.homingRuns[0].trial_ids.length,2);
  assert.equal(page.context.exported.trials[1].homing.response,'j');
  page.read('download=(name,content)=>{globalThis.exported=content;}');
  await page.click('exportSummary');
  assert.equal(page.context.exported.trim().split('\r\n').length,3,'CSV has a header, one homing run and one sentence');
  assert.match(page.context.exported,/homing_answered_count/);
  assert.match(page.context.exported,/homing_mean_correct_response_ms/);
});

test('homing details show every sample and can return from raw details to the run',async()=>{
  const {page}=await groupedHomingPage();
  page.read('showDetail(groupedRecords()[0])');
  assert.match(page.get('detailBody').children[0].textContent,/2 \/ 2 시행 완료/);
  const scroll=page.get('detailBody').children.at(-1),table=scroll.children[0],rows=table.children[1].children;
  assert.equal(rows.length,2);
  assert.equal(rows[0].children[3].textContent,'정답');
  assert.equal(rows[1].children[3].textContent,'오답');
  await rows[1].children.at(-1).children[0].onclick();
  const back=page.get('detailBody').children.find(e=>e.textContent==='← 회차 전체 보기');
  assert.ok(back);back.onclick();
  assert.match(page.get('detailBody').children[0].textContent,/2 \/ 2 시행 완료/);
});

test('deleting a selected homing run removes all its samples atomically and keeps other trials',async()=>{
  const {page,storage}=await groupedHomingPage();
  page.get('recordProtocol').value='homing';page.get('recordProtocol').onchange();
  page.get('selectRecords').checked=true;page.get('selectRecords').onchange();
  await page.click('deleteSelected');
  assert.equal(page.read('pendingDeleteIds.length'),2);
  assert.match(page.get('deleteRecordsMessage').textContent,/2개 시행이 함께/);
  storage.failNext=true;await page.click('confirmDeleteRecords');
  assert.equal(storage.data.size,3);assert.equal(page.get('records').children.length,1);
  await page.click('confirmDeleteRecords');
  assert.equal(storage.data.size,1);assert.equal(page.read('records.length'),1);
  assert.match(page.get('notice').textContent,/1개 기록/);
  const reloaded=await app(false,{indexedDB:storage});
  assert.equal(reloaded.read('records[0].participant'),'P03');
  assert.equal(reloaded.get('records').children.length,1);
});

test('homing mode opens safely with existing sentence records and returns to normal typing',async()=>{
  const {page}=await recordedPage();
  page.get('protocol').value='homing';page.get('protocol').onchange();
  assert.equal(page.get('homingTarget').textContent,'·');
  assert.equal(page.get('homingRunAccuracy').textContent,'—');
  assert.equal(page.get('typing').disabled,true);
  assert.equal(page.get('homingStage').hidden,false);
  assert.equal(page.get('nextPrompt').hidden,true);
  assert.equal(page.get('records').children.length,3);
  page.get('protocol').value='single';page.get('protocol').onchange();
  assert.equal(page.get('typing').disabled,false);
  assert.equal(page.get('homingStage').hidden,true);
  assert.equal(page.get('prompt').hidden,false);
});

async function app(standalone = false, options = {}) {
  let now = 10000, sequence = 0;
  const epoch = 1800000000000, intervals = [], elements = new Map();
  const document = {hidden: false, activeElement: null, addEventListener() {}};
  function element() {
    const listeners = new Map(), classes = new Set();
    return {
      get value() {return this._value || '';},
      set value(value) {this._value = String(value); this.selectionStart = this.selectionEnd = this._value.length;},
      get valueAsNumber() {return this.value === '' ? NaN : Number(this.value);},
      textContent: '', innerHTML: '', disabled: false, hidden: false,
      checked: false, children: [], style: {}, selectionStart: 0, selectionEnd: 0,
      classList: {toggle(name, enabled) {if (enabled) classes.add(name); else classes.delete(name);}},
      append(...children) {this.children.push(...children);},
      replaceChildren(...children) {this.children = children;},
      reportValidity() {return true;},
      addEventListener(type, listener) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(listener);
      },
      dispatch(type, data = {}) {
        const event = {target: this, currentTarget: this, preventDefault() {}, ...data};
        for (const listener of listeners.get(type) || []) listener(event);
      },
      click() {if (!this.disabled) return this.onclick?.();},
      focus() {document.activeElement = this; this.dispatch('focus');},
      showModal() {this.open=true;}, close() {this.open=false;}, remove() {}
    };
  }
  const html = fs.readFileSync(standalone ? path.join(dist, '..', '..', 'tapboard-test.html') : path.join(dist, 'index.html'), 'utf8');
  for (const [tag, id] of html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    const node = element();
    node.disabled = /\sdisabled(?:\s|>)/.test(tag);
    node.hidden = /\shidden(?:\s|>)/.test(tag);
    node.value = tag.match(/\bvalue="([^"]*)"/)?.[1] || '';
    elements.set(id, node);
  }
  Object.assign(document, {
    getElementById: id => elements.get(id) || null,
    createElement: element, createDocumentFragment: element, body: element()
  });
  for (const [id, value] of Object.entries({protocol: 'single', studyCondition: 'C', convSource: 'native',
    mapCondition: 'C', mapKind: 'measured', paragraphCount: '1', pitchMm: '19.5',
    condition: 'Tapboard+', trialKind: 'measured', language: 'en'})) elements.get(id).value = value;
  class ClockDate extends Date {
    constructor(...args) {super(...(args.length ? args : [ClockDate.now()]));}
    static now() {return epoch + now - 10000;}
  }
  const context = vm.createContext({
    document, Date: ClockDate, performance: {now: () => now},
    navigator: {userAgent: 'node:test'}, innerWidth: 1280, innerHeight: 800,
    screen: {width: 1280, height: 800}, devicePixelRatio: 1,
    crypto: {randomUUID: () => `test-${++sequence}`}, TextDecoder, Blob,
    indexedDB: {open() {throw new Error('Storage unavailable in test');}},
    setInterval(callback, delay) {intervals.push({callback, delay});},
    setTimeout() {}, clearTimeout() {}, addEventListener() {}, AbortController,
    ...options
  });
  context.window = context;
  const files = ['metrics.js', 'touch.js', 'phrases.js', 'paragraph.js', 'convboard.js', 'maps.js', 'launcher.js', 'homing.js', 'protocol.js', 'app.js'];
  const bundled = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  if (standalone) assert.equal(bundled.length, files.length);
  for (const [index, file] of files.entries()) {
    const source = fs.readFileSync(path.join(dist, file), 'utf8');
    if (standalone) assert.ok(bundled[index].replaceAll('\r\n', '\n') === source.replaceAll('\r\n', '\n'), `${file} must be rebuilt into tapboard-test.html`);
    await vm.runInContext(standalone ? bundled[index] : source, context, {filename: file});
  }
  const read = expression => vm.runInContext(expression, context);
  return {
    get: id => elements.get(id), read, context,
    async click(id) {
      assert.ok(elements.has(id), `Missing #${id} in index.html`);
      await elements.get(id).click();
      await read('saveQueue');
    },
    async tick(ms) {
      now += ms;
      for (const {callback} of intervals) await callback();
      await read('saveQueue');
    }
  };
}

test('logging waits for the participant and Start immediately enables typing after a long wait', async () => {
  const page = await app();
  assert.ok(page.get('begin').hidden);
  await page.click('start');
  assert.equal(page.read('phase'), 'waiting');
  assert.equal(page.read('active.participantStartMs'), null);
  assert.equal(page.get('begin').hidden, false);
  assert.equal(page.get('begin').disabled, false);
  for (const id of ['typing', 'rest', 'finish', 'settings', 'start']) assert.equal(page.get(id).disabled, true, id);
  assert.equal(page.get('abort').disabled, false);

  const loggingUnix = page.read('active.startedUnix');
  await page.tick(12000);
  assert.equal(page.read('phase'), 'waiting');
  assert.equal(page.get('elapsed').textContent, '00:00.0');
  assert.equal(page.read('active.rests.length'), 0);
  assert.equal(page.read('active.cueMs'), null);
  assert.equal(page.read('active.lastSavedMs'), 12000);

  await page.click('begin');
  assert.equal(page.read('phase'), 'typing');
  assert.equal(page.read('active.participantStartMs'), 12000);
  assert.equal(page.read('active.rests.length'), 0);
  assert.equal(page.read('active.config.restMs'), 0);
  assert.equal(page.read('active.startedUnix'), loggingUnix);
  assert.equal(page.read("active.events.find(e => e.type === 'participant_start').utc"), new Date(loggingUnix + 12000).toISOString());
  assert.equal(page.get('countdown').textContent, '');
  assert.equal(page.get('elapsed').textContent, '00:00.0');
  assert.equal(page.read('active.cueMs'), 12000);
  assert.equal(page.read('summary(active, time()).instructed_rest_ms'), 0);
  assert.equal(page.get('typing').disabled, false);
  assert.equal(page.context.document.activeElement, page.get('typing'));
});

test('immediate typing still requires participant start and key latency uses the resulting cue', async () => {
  const page = await app();
  await page.click('start');
  await page.tick(8000);
  assert.equal(page.read('phase'), 'waiting');
  assert.equal(page.get('typing').disabled, true);
  await page.click('begin');
  assert.equal(page.read('phase'), 'typing');
  assert.equal(page.read('active.participantStartMs'), 8000);
  assert.equal(page.read('active.cueMs'), 8000);
  assert.equal(page.read('active.rests.length'), 0);
  await page.tick(250);
  page.get('typing').dispatch('keydown', {key: 'a', code: 'KeyA', repeat: false});
  assert.equal(page.read('summary(active, time()).first_key_after_cue_ms'), 250);
  assert.equal(page.read('summary(active, time()).first_key_from_start_ms'), 8250);
  assert.equal(page.get('elapsed').textContent, '00:00.3');
});

test('repeated participant starts cannot reset the cue or add a rest', async () => {
  const page = await app();
  await page.click('start');
  await page.tick(1000);
  await page.click('begin');
  assert.equal(page.get('begin').hidden, false);
  assert.equal(page.get('begin').disabled, true);
  await page.tick(1000);
  // Invoke the handler directly as well as checking the disabled control.
  await page.get('begin').onclick();
  assert.equal(page.read('active.participantStartMs'), 1000);
  assert.equal(page.read('active.rests.length'), 0);
  assert.equal(page.read("active.events.filter(e => e.type === 'participant_start').length"), 1);
  await page.tick(2000);
  assert.equal(page.read('phase'), 'typing');
  await page.get('begin').onclick();
  assert.equal(page.read('active.cueMs'), 1000);
  assert.equal(page.read("active.events.filter(e => e.type === 'typing_cue').length"), 1);
});

test('aborting before participant start saves the log and the next trial waits again', async () => {
  const page = await app();
  await page.click('start');
  await page.tick(9000);
  await page.click('abort');
  assert.equal(page.read('active'), null);
  assert.equal(page.read('records[0].status'), 'aborted');
  assert.equal(page.read('records[0].endMs'), 9000);
  assert.equal(page.read('records[0].participantStartMs'), null);
  assert.equal(page.read('records[0].metrics.instructed_rest_ms'), 0);
  assert.equal(page.get('elapsed').textContent, '00:00.0');
  assert.equal(page.get('begin').hidden, true);
  await page.click('start');
  assert.equal(page.read('phase'), 'waiting');
  assert.equal(page.read('active.trial'), 2);
  assert.equal(page.read('active.participantStartMs'), null);
  await page.tick(5000);
  assert.equal(page.read('phase'), 'waiting');
  assert.equal(page.get('elapsed').textContent, '00:00.0');
  await page.click('begin');
  assert.equal(page.read('active.participantStartMs'), 5000);
  assert.equal(page.read('phase'), 'typing');
});

test('manual rest and resume preserve the participant start and original cue', async () => {
  const page = await app();
  await page.click('start');
  await page.tick(2000);
  await page.click('begin');
  await page.tick(500);
  await page.click('rest');
  assert.equal(page.read('phase'), 'rest');
  await page.tick(1000);
  await page.click('rest');
  assert.equal(page.read('phase'), 'typing');
  assert.equal(page.read('active.participantStartMs'), 2000);
  assert.equal(page.read('active.cueMs'), 2000);
  assert.equal(page.read('summary(active, time()).instructed_rest_ms'), 1000);
  assert.equal(page.get('elapsed').textContent, '00:01.5');
});

test('the standalone bundle refuses hidden-tab Start and starts immediately when visible', async () => {
  const page = await app(true);
  await page.click('start');
  await page.tick(5000);
  assert.equal(page.read('phase'), 'waiting');
  assert.equal(page.get('elapsed').textContent, '00:00.0');
  page.context.document.hidden = true;
  await page.click('begin');
  await page.tick(4000);
  assert.equal(page.read('phase'), 'waiting');
  assert.equal(page.read('active.participantStartMs'), null);
  assert.equal(page.read('active.cueMs'), null);
  assert.equal(page.get('typing').disabled, true);
  assert.equal(page.get('countdown').textContent, '');
  page.context.document.hidden = false;
  await page.tick(100);
  assert.equal(page.read('phase'), 'waiting');
  await page.click('begin');
  assert.equal(page.read('phase'), 'typing');
  assert.equal(page.read('active.participantStartMs'), 9100);
  assert.equal(page.read('active.cueMs'), 9100);
  assert.equal(page.read('summary(active, time()).instructed_rest_ms'), 0);
});

test('free practice remains editable before logging and after a finished trial', async () => {
  const page = await app();
  const input = page.get('typing');
  assert.equal(page.read('phase'), 'ready');
  assert.equal(input.disabled, false);
  input.value = 'practice';
  input.dispatch('input', {inputType: 'insertText', isComposing: false});
  assert.equal(input.value, 'practice');
  assert.equal(page.read('active'), null);
  input.dispatch('keydown', {key: 'Enter', repeat: false});
  assert.equal(page.read('phraseIndex'), 1);
  assert.equal(input.value, '');
  await page.click('start');
  assert.equal(input.disabled, true);
  await page.click('begin');
  await page.tick(300);
  input.value = 'recorded';
  input.dispatch('input', {inputType: 'insertText', isComposing: false});
  await page.click('finish');
  assert.equal(page.read('records[0].text'), 'recorded');
  assert.equal(input.disabled, false);
  input.value = 'more practice';
  input.dispatch('input', {inputType: 'insertText', isComposing: false});
  assert.equal(page.read('phase'), 'ready');
  assert.equal(page.read('active'), null);
  assert.equal(page.read('records[0].text'), 'recorded');
  assert.equal(input.value, 'more practice');
});

function launcherService(initialKeyboard='convboard') {
  const calls=[];
  let keyboard=initialKeyboard, sequence=0, getNow=()=>1800000000000;
  let pending=null, touchKeyboard=null, holdSwitch=false;
  const state=()=>({keyboard,ready:!!keyboard,switching:false,error:null});
  const response=body=>({ok:true,status:200,json:async()=>body});
  return {
    calls, setClock:fn=>{getNow=fn;}, hold:()=>{holdSwitch=true;},
    mismatch:value=>{touchKeyboard=value;},
    release:()=>{holdSwitch=false;pending?.();pending=null;},
    fetch:async(path,options)=>{
      calls.push({path,options});
      if(path==='/launcher/status')return response(state());
      if(path.startsWith('/launcher/switch/')) {
        if(holdSwitch)await new Promise(resolve=>{pending=resolve;});
        keyboard=path.split('/').at(-1);return response(state());
      }
      if(path.startsWith('/touch')) {
        const now=getNow(), source=touchKeyboard || keyboard;
        return response({session:{schema:'tapboard-touch/v1',type:'session',seq:0,t:0,
          sessionId:source+'-'+(++sequence),keyboard:source==='convboard'?'ConvBoard':'TapBoard+',
          widthPx:1280,widthMm:300,pitchPx:83,startedUnixMs:now},cursor:1,seed:[],
          heartbeat:{type:'heartbeat',seq:1,t:0,wallUnixMs:now}});
      }
      throw new Error('Unexpected request '+path);
    }
  };
}

test('helper-origin initial launch synchronizes the native source and switching preserves saved trials', async () => {
  const service=launcherService();
  const page=await app(false,{location:{origin:'http://127.0.0.1:47832'},fetch:service.fetch});
  service.setClock(()=>page.read('Date.now()'));
  assert.equal(page.read('directStudy'),true);
  assert.equal(page.read('touchLink instanceof TapTouch.LocalLink'),true);
  assert.equal(page.read('nativeLauncher.synced'),true);
  assert.equal(page.get('studyCondition').value,'A');
  assert.equal(page.get('condition').value,'ConvBoard');
  assert.equal(page.get('convSource').value,'native');
  assert.equal(page.get('start').disabled,false);

  // Keep a browser-only aborted trial; switching must not clear its events or transcription.
  page.get('touchEnabled').checked=false;page.get('touchEnabled').onchange();
  await page.click('start');
  const postCount=()=>service.calls.filter(c=>c.options.method==='POST').length;
  assert.equal(page.get('launchTapboard').disabled,true);
  assert.equal(await page.get('launchTapboard').onclick(),false);
  assert.equal(postCount(),0);
  await page.click('begin');
  page.get('typing').value='saved';page.get('typing').dispatch('input',{inputType:'insertText',isComposing:false});
  await page.click('rest');
  assert.equal(await page.get('launchTapboard').onclick(),false);
  await page.click('abort');
  const saved=page.read('JSON.stringify(records[0])');
  assert.equal(page.read('records[0].status'),'aborted');

  page.get('condition').value='ConvBoard · 필름';page.get('condition').onchange();
  const popup={closed:false,close(){this.closed=true;}};
  page.context.popup=popup;page.read('conv.win=popup');
  service.hold();
  const switching=page.get('launchTapboard').onclick();
  assert.equal(page.get('settings').disabled,true);assert.equal(page.get('start').disabled,true);
  await page.get('start').onclick();assert.equal(page.read('active'),null);
  assert.equal(popup.closed,false);
  await Promise.resolve();service.release();await switching;
  assert.equal(page.get('studyCondition').value,'D');
  assert.equal(page.get('condition').value,'Tapboard+ · Overlay');
  assert.equal(page.get('mapCondition').value,'D');
  assert.equal(popup.closed,true);
  assert.equal(page.get('start').disabled,false);assert.equal(page.get('settings').disabled,false);
  assert.equal(page.read('touchLink.journal.meta.keyboard'),'TapBoard+');
  assert.equal(page.read('JSON.stringify(records[0])'),saved);
});

test('wrong native touch source blocks logging and keeps popup and condition until a successful retry',async()=>{
  const service=launcherService('tapboard');
  const page=await app(false,{location:{origin:'http://127.0.0.1:47832'},fetch:service.fetch});
  page.get('condition').value='Tapboard+ · Overlay';page.get('condition').onchange();
  const popup={closed:false,close(){this.closed=true;}};
  page.context.popup=popup;page.read('conv.win=popup');
  service.mismatch('tapboard');
  assert.equal(await page.get('launchConvboard').onclick(),false);
  assert.equal(page.get('studyCondition').value,'D');assert.equal(popup.closed,false);
  assert.equal(page.get('start').disabled,true);assert.equal(page.get('launchConvboard').disabled,false);
  assert.match(page.get('launcherStatus').textContent,/터치 연결/);
  service.mismatch(null);
  assert.equal(await page.get('launchConvboard').onclick(),true);
  assert.equal(page.get('studyCondition').value,'B');assert.equal(popup.closed,true);
  assert.equal(page.get('condition').value,'ConvBoard · 필름');
  assert.equal(page.get('start').disabled,false);

  page.get('protocol').value='paragraph';page.get('protocol').onchange();
  await page.click('start');
  assert.equal(page.read('phase'),'waiting');
  assert.equal(await page.get('launchTapboard').onclick(),false);
  await page.click('begin');
  assert.equal(page.read('phase'),'typing');
  assert.equal(page.get('launchTapboard').disabled,true);
  assert.equal(await page.get('launchTapboard').onclick(),false);
  await page.click('abort');assert.equal(page.get('launchTapboard').disabled,false);
});

test('helper with no native app retains single no-touch logging and browser ConvBoard mode',async()=>{
  const page=await app(false,{location:{origin:'http://127.0.0.1:47832'},fetch:async()=>({ok:true,status:200,
    json:async()=>({keyboard:null,ready:false,switching:false,error:null})})});
  assert.equal(page.get('start').disabled,true);
  page.get('touchEnabled').checked=false;page.get('touchEnabled').onchange();
  assert.equal(page.get('start').disabled,false);
  await page.click('start');assert.equal(page.read('phase'),'waiting');
  await page.click('abort');
  page.get('protocol').value='paragraph';page.get('studyCondition').value='A';page.get('convSource').value='browser';
  page.get('protocol').onchange();
  assert.equal(page.read('launcherBlocksStart()'),false);
  assert.equal(page.get('start').disabled,false);
  assert.equal(page.get('openConv').disabled,false);
});

test('record filters, selection export, cancellation and durable individual deletion',async()=>{
  const {page,storage}=await recordedPage();
  assert.equal(storage.data.size,3);
  page.get('recordSearch').value='p02';page.get('recordSearch').oninput();
  assert.equal(page.get('records').children.length,1);
  page.get('selectRecords').checked=true;page.get('selectRecords').onchange();
  page.read('download=(name,content)=>{globalThis.exported=JSON.parse(content);}');
  await page.click('exportSelected');
  assert.equal(page.context.exported.trials.length,1);
  assert.equal(page.context.exported.trials[0].participant,'P02');
  await page.click('deleteSelected');
  assert.equal(page.get('deleteRecordsDialog').open,true);
  await page.click('cancelDeleteRecords');
  assert.equal(storage.data.size,3);
  await page.get('records').children[0].deleteButton.onclick();
  await page.click('confirmDeleteRecords');
  assert.equal(page.get('deleteRecordsDialog').open,false);
  assert.equal(storage.data.size,2);
  assert.equal(page.get('noRecordMatches').hidden,false);
  const reloaded=await app(false,{indexedDB:storage});
  assert.equal(reloaded.read('records.map(r=>r.participant).join(",")'),'P01,P03');
  await reloaded.click('start');
  assert.equal(reloaded.read('active.trial'),4,'deleting a middle record must not reuse an existing trial number');
});

test('select all affects only visible results, filter changes clear selection, and delete all includes hidden records',async()=>{
  const {page,storage}=await recordedPage();
  page.get('recordSearch').value='P01';page.get('recordSearch').oninput();
  page.get('selectRecords').checked=true;page.get('selectRecords').onchange();
  assert.equal(page.read('selectedRecords.size'),1);
  page.get('recordStatus').value='aborted';page.get('recordStatus').onchange();
  assert.equal(page.read('selectedRecords.size'),0);
  assert.equal(page.get('selectRecords').disabled,true);
  assert.equal(page.get('deleteSelected').disabled,true);
  await page.click('deleteAll');
  assert.equal(page.read('pendingDeleteIds.length'),3);
  assert.match(page.get('deleteRecordsMessage').textContent,/전체 기록/);
  await page.click('confirmDeleteRecords');
  assert.equal(storage.data.size,0);assert.equal(page.read('records.length'),0);
  assert.equal(page.get('empty').hidden,false);
  assert.equal(page.get('deleteAll').disabled,true);
});

test('failed delete keeps records and selection and can be retried atomically',async()=>{
  const {page,storage}=await recordedPage();
  page.get('selectRecords').checked=true;page.get('selectRecords').onchange();
  await page.click('deleteSelected');storage.failNext=true;
  await page.click('confirmDeleteRecords');
  assert.equal(storage.data.size,3);assert.equal(page.read('records.length'),3);
  assert.equal(page.read('selectedRecords.size'),3);
  assert.equal(page.get('deleteRecordsDialog').open,true);
  assert.equal(page.get('deleteRecordsError').hidden,false);
  assert.equal(page.read('deletingRecords'),false);
  await page.click('confirmDeleteRecords');
  assert.equal(storage.data.size,0);
});

test('delete waits for queued writes and prevents logging or duplicate deletion until commit',async()=>{
  const {page,storage}=await recordedPage();
  let release;
  page.context.queuedWrite=new Promise(resolve=>{release=resolve;});
  page.read('saveQueue=queuedWrite');
  await page.get('deleteAll').onclick();
  const deleting=page.get('confirmDeleteRecords').onclick();
  assert.equal(page.read('deletingRecords'),true);
  assert.equal(storage.data.size,3);
  assert.equal(page.get('start').disabled,true);
  assert.equal(page.get('cancelDeleteRecords').disabled,true);
  await page.get('start').onclick();assert.equal(page.read('active'),null);
  await page.get('confirmDeleteRecords').onclick();
  release();await deleting;
  assert.equal(storage.data.size,0);
  assert.equal(page.get('start').disabled,false);
});

test('record deletion is blocked throughout a running trial and final storage synchronization',async()=>{
  const {page,storage}=await recordedPage();
  await page.click('start');
  assert.equal(page.get('deleteAll').disabled,true);
  assert.equal(page.get('records').children[0].deleteButton.disabled,true);
  page.read('requestRecordDeletion(records.map(r=>r.id))');
  assert.equal(page.read('pendingDeleteIds.length'),0);
  await page.click('abort');
  assert.equal(storage.data.size,4);
  page.read('finalizing=true;setPhase(phase);requestRecordDeletion(records.map(r=>r.id))');
  assert.equal(page.read('pendingDeleteIds.length'),0);
  assert.equal(page.get('deleteAll').disabled,true);
});

function seededMath(seed) {
  const math=Object.create(Math);
  math.random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  return math;
}

test('single English phrases shuffle without repetition and stay stable during rendering',async()=>{
  const page=await app(false,{Math:seededMath(42)}),seen=[];
  const initial=page.read('promptText()');
  page.read('renderPrompt();setupProtocol();renderPrompt()');
  assert.equal(page.read('promptText()'),initial);
  for(let i=0;i<500;i++) {seen.push(page.read('promptText()'));await page.click('nextPrompt');}
  assert.equal(new Set(seen).size,500);
  assert.equal(page.read('JSON.stringify(mackenziePhrases.slice().sort())'),JSON.stringify(seen.slice().sort()));
  assert.notEqual(page.read('JSON.stringify(mackenziePhrases)'),JSON.stringify(seen));
  assert.notEqual(page.read('promptText()'),seen.at(-1));
  const other=await app(false,{Math:seededMath(73)});
  assert.notEqual(other.read('promptText()'),initial);
});

test('single recorded trials advance the shuffled deck and store the original phrase index',async()=>{
  const page=await app(false,{Math:seededMath(42)}),seen=[];
  for(let i=0;i<3;i++) {
    const shown=page.read('promptText()');
    await page.click('start');await page.click('begin');
    assert.equal(page.read('active.prompt'),shown);
    assert.equal(page.read('phrases[active.language][active.promptIndex]'),shown);
    assert.equal(page.read('active.phraseOrder'),'shuffled-cycle');
    seen.push(shown);await page.click('finish');
    const visible=page.get('prompt').children[0].children.map(span=>span.textContent).join('');
    assert.equal(visible,page.read('promptText()'),'finish displays the next phrase before any skip/start');
    assert.equal(page.get('typing').value,'');
    assert.notEqual(visible,shown);
  }
  assert.equal(new Set(seen).size,3);
  page.read('download=(name,content)=>{globalThis.exported=JSON.parse(content);}');
  await page.click('exportAll');
  assert.equal(page.context.exported.trials.length,3);
  assert.equal(page.context.exported.trials[0].prompt,seen[0]);
  assert.ok(Number.isInteger(page.context.exported.trials[0].promptIndex));
  const visible=page.read('promptText()');
  await page.click('nextPrompt');
  assert.notEqual(page.read('promptText()'),visible);
  assert.equal(page.get('prompt').children[0].children.map(span=>span.textContent).join(''),page.read('promptText()'));
});

test('single Korean phrases shuffle independently and custom text is unchanged',async()=>{
  const page=await app(false,{Math:seededMath(42)}),english=page.read('promptText()'),seen=[];
  page.get('language').value='ko';page.get('language').onchange();
  for(let i=0;i<8;i++) {seen.push(page.read('promptText()'));await page.click('nextPrompt');}
  assert.equal(new Set(seen).size,8);
  assert.notEqual(page.read('JSON.stringify(phrases.ko)'),JSON.stringify(seen));
  page.get('language').value='en';page.get('language').onchange();
  assert.equal(page.read('promptText()'),english);
  page.get('language').value='custom';page.get('customPrompt').value='my custom sentence';page.get('language').onchange();
  await page.click('nextPrompt');
  assert.equal(page.read('promptText()'),'my custom sentence');
  await page.click('start');await page.click('begin');
  assert.equal(page.read('active.prompt'),'my custom sentence');
  assert.equal(page.read('active.promptIndex'),null);
  assert.equal(page.read('active.phraseOrder'),'custom');
});
