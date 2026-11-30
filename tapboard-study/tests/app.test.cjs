const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dist = path.join(__dirname, '..', 'dist');

async function app(restSeconds = 3, standalone = false, options = {}) {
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
      showModal() {}, close() {}, remove() {}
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
    condition: 'Tapboard+', trialKind: 'measured', language: 'en', restSeconds: String(restSeconds)})) elements.get(id).value = value;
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
  const files = ['metrics.js', 'touch.js', 'phrases.js', 'paragraph.js', 'convboard.js', 'maps.js', 'launcher.js', 'protocol.js', 'app.js'];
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

test('logging waits for the participant and preserves the full countdown after a long wait', async () => {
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
  assert.equal(page.read('phase'), 'baseline');
  assert.equal(page.read('active.participantStartMs'), 12000);
  assert.equal(page.read('active.rests[0].start'), 12000);
  assert.equal(page.read('active.startedUnix'), loggingUnix);
  assert.equal(page.read("active.events.find(e => e.type === 'participant_start').utc"), new Date(loggingUnix + 12000).toISOString());
  await page.tick(2900);
  assert.equal(page.read('phase'), 'baseline');
  assert.equal(page.get('countdown').textContent, '0.1');
  assert.equal(page.get('elapsed').textContent, '00:02.9');
  await page.tick(100);
  assert.equal(page.read('phase'), 'typing');
  assert.equal(page.read('active.cueMs'), 15000);
  assert.equal(page.read('summary(active, time()).instructed_rest_ms'), 3000);
  assert.equal(page.get('typing').disabled, false);
  assert.equal(page.context.document.activeElement, page.get('typing'));
});

test('zero rest still requires participant start and key latency uses the resulting cue', async () => {
  const page = await app(0);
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

test('repeated participant starts cannot reset the timer or add another baseline', async () => {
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
  assert.equal(page.read('active.rests.length'), 1);
  assert.equal(page.read("active.events.filter(e => e.type === 'participant_start').length"), 1);
  await page.tick(2000);
  assert.equal(page.read('phase'), 'typing');
  await page.get('begin').onclick();
  assert.equal(page.read('active.cueMs'), 4000);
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
  await page.tick(3000);
  assert.equal(page.read('phase'), 'typing');
});

test('manual rest and resume preserve the participant start and original cue', async () => {
  const page = await app(0);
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

test('the current standalone bundle defers a hidden-tab cue without restarting the timer', async () => {
  const page = await app(3, true);
  await page.click('start');
  await page.tick(5000);
  assert.equal(page.read('phase'), 'waiting');
  assert.equal(page.get('elapsed').textContent, '00:00.0');
  await page.click('begin');
  page.context.document.hidden = true;
  await page.tick(4000);
  assert.equal(page.read('phase'), 'baseline');
  assert.equal(page.read('active.cueMs'), null);
  assert.equal(page.get('typing').disabled, true);
  assert.equal(page.get('countdown').textContent, '0.0');
  page.context.document.hidden = false;
  await page.tick(100);
  assert.equal(page.read('phase'), 'typing');
  assert.equal(page.read('active.participantStartMs'), 5000);
  assert.equal(page.read('active.cueMs'), 9100);
  assert.equal(page.read('summary(active, time()).instructed_rest_ms'), 4100);
});

test('free practice remains editable before logging and after a finished trial', async () => {
  const page = await app(0);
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
  const page=await app(0,false,{location:{origin:'http://127.0.0.1:47832'},fetch:service.fetch});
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

  page.get('studyCondition').value='B';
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
  const page=await app(0,false,{location:{origin:'http://127.0.0.1:47832'},fetch:service.fetch});
  page.get('studyCondition').value='D';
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
  assert.equal(page.read('phase'),'countdown');
  assert.equal(page.get('launchTapboard').disabled,true);
  assert.equal(await page.get('launchTapboard').onclick(),false);
  await page.click('abort');assert.equal(page.get('launchTapboard').disabled,false);
});

test('helper with no native app retains single no-touch logging and browser ConvBoard mode',async()=>{
  const page=await app(0,false,{location:{origin:'http://127.0.0.1:47832'},fetch:async()=>({ok:true,status:200,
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
