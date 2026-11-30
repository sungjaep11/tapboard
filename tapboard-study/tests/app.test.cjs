const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dist = path.join(__dirname, '..', 'dist');

async function app(restSeconds = 3, standalone = false) {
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
    setTimeout() {}, addEventListener() {}
  });
  context.window = context;
  const files = ['metrics.js', 'touch.js', 'phrases.js', 'paragraph.js', 'convboard.js', 'maps.js', 'protocol.js', 'app.js'];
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
