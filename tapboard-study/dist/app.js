'use strict';
const $ = id => document.getElementById(id), M = TapMetrics, T = TapTouch;
const directStudy = ['http://127.0.0.1:47831',TapLauncher.origin].includes(globalThis.location?.origin);
const touchLink = directStudy ? new T.LocalLink(() => !!(active?.config.touchEnabled && !browserTrial(active)) || !!(pendingStart && !browserTrial(pendingStart)) || finalizing) : new T.FileLink();
let finalizing = false, loadingRecords = true, deletingRecords = false;
function summary(trial, now = trial.endMs ?? trial.lastSavedMs ?? 0) {
  const touch=T.summarize(trial.touch,now);
  if(trial.homing) return {...M.summarize(trial,now),...touch,...homingMetrics(trial,now,touch)};
  if(!trial.paragraph) return {...M.summarize(trial,now),...touch};
  const sentences=P.sentenceMetrics(trial,M);
  const prompt=sentences.map(s=>s.prompt).join(' '), text=sentences.map(s=>s.text).join(' ');
  const metrics=M.summarize({...trial,prompt,text},now);
  const timed=sentences.filter(s=>s.transcription_ms>0);
  const ms=timed.reduce((total,s)=>total+s.transcription_ms,0);
  const chars=timed.reduce((total,s)=>total+Math.max(0,s.characters-1),0);
  const home=trial.paragraph.home;
  return {...metrics,...touch,wpm:ms>0?chars*12000/ms:null,cpm:ms>0?chars*60000/ms:null,
    transcription_ms:ms,home_both_correct:home.length===2?home.every(h=>h.correct):null,
    home_latency_ms:home.length===2?Math.max(...home.map(h=>h.t))-trial.paragraph.homeCueMs:null};
}
function captureTouch(trial, now) {
  if (!trial.config.touchEnabled) return;
  trial.touch = studyLink(trial).journal.capture(trial.startedUnix, now, trial.config.touchThresholdMs);
  if(trial.touch && studyTask(trial)) {
    trial.touch.source=studyTask(trial).touchSource;
    if(trial.touch.source==='browser-pointer') trial.touch.timeMapping='lower-window pointer samples mapped to the upper browser monotonic clock; same-PC UTC anchor';
  }
  if (trial.touch && trial.touchClockIssue != null) trial.touch.invalidFromMs = trial.touchClockIssue;
}
function renderTouchStatus() {
  if(syncKeyboardCondition()){setupProtocol();renderMaps();return;}
  const usingConv=integrated() && browserConv();
  const state = usingConv?{ok:!!conv.win && !conv.win.closed,message:conv.win && !conv.win.closed?'ConvBoard 창 연결됨':'아래 화면에서 ConvBoard를 여세요'}:nativeStudyStatus();
  $('touchStatus').textContent = state.message;
  $('touchStatus').classList.toggle('connected', state.ok);
  const width=state.ok?(usingConv?conv.geometry?.widthPx:touchLink.journal.meta?.widthPx):null;
  const widthMm=state.ok?(usingConv?conv.geometry?.widthMm:touchLink.journal.meta?.widthMm):null;
  const units=usingConv?'CSS px':'px (앱 좌표)';
  $('displayCalibration').textContent=Number.isSafeInteger(width) && width>0 && Number.isFinite(widthMm) && widthMm>0?
    '화면 보정 폭 '+widthMm+'mm · 가로 '+width+' '+units:'키보드 연결 후 화면 보정값 자동 감지';
}
const VERSION = '1.12.0', SCHEMA = 'tapboard-study/v1';
const phrases = {
  en: mackenziePhrases,
  ko: ['오늘은 새로운 문장을 천천히 입력합니다.','키보드 위에 손을 편안하게 올려놓으세요.','작은 변화가 더 나은 경험을 만듭니다.','창문 너머로 따뜻한 햇살이 들어옵니다.','잠시 쉬었다가 다음 문장을 입력하세요.','정확하고 편안하게 타이핑하는 연습을 합니다.','책상 위에 놓인 노트를 펼쳐 보았습니다.','한 걸음씩 나아가면 목표에 도착합니다.']
};
let records = [], active = null, pendingStart = null, origin = 0, phase = 'ready', phraseIndex = 0;
const singlePhraseDecks=Object.fromEntries(Object.entries(phrases).map(([language,items])=>[language,new TapPhraseDeck(items)]));
const singlePhraseDeck=()=>singlePhraseDecks[$('language').value];
let composing = false, db = null, saveQueue = Promise.resolve(), renderedAt = 0, storageBroken = false;
const selectedRecords = new Set();
let pendingDeleteIds = [];
const nextTrialNumber = () => groupedRecords().reduce((max,r)=>Math.max(max,Number(r.trial)||0),0)+1;
const fmt = (n, digits=1) => n == null || !Number.isFinite(n) ? '—' : n.toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits});
const time = () => Math.round((performance.now()-origin)*1000)/1000;
const promptText = () => integrated()?paragraphPractice().prompt:$('language').value==='custom' ? $('customPrompt').value : singlePhraseDeck().peek(1)[0].prompt;
const promptCompleteAtEnd = (input,prompt) => input.selectionStart===input.value.length && input.selectionEnd===input.value.length && input.value.normalize('NFC')===prompt.normalize('NFC');
const notify = s => { $('notice').textContent=s; $('notice').hidden=false; };
const id = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
function logEvent(type, data={}) {
  if (!active) return;
  const t = time();
  active.events.push({seq:active.events.length,t,utc:new Date(active.startedUnix+t).toISOString(),type,...(active.paragraph?{phase:active.paragraph.phases.at(-1)?.name,sentence:active.paragraph.index}:{}),...data});
  active.lastSavedMs=t;
}
function txPut(record) {
  return new Promise((resolve,reject)=> {
    const tx = db.transaction('trials','readwrite');
    tx.objectStore('trials').put(record);
    tx.oncomplete=resolve; tx.onerror=()=>reject(tx.error); tx.onabort=()=>reject(tx.error);
  });
}
function persist(record) {
  if (!record) return Promise.resolve();
  if (record === active) captureTouch(record, time());
  const snapshot = JSON.parse(JSON.stringify(record));
  saveQueue = saveQueue.then(async()=>{
    if (!db) throw new Error('Storage unavailable');
    await txPut(snapshot);
    storageBroken=false;
  }).catch(()=>{
    storageBroken=true;
    notify('브라우저 저장소에 기록하지 못했습니다. 현재 데이터는 메모리에 유지됩니다. 창을 닫기 전에 전체 JSON을 내보내세요.');
  });
  return saveQueue;
}
function loadDB() {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('tapboard-study',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('trials',{keyPath:'id'});
    let blocked=false;
    request.onblocked=()=>{blocked=true;reject(new Error('다른 탭이 저장소를 사용 중입니다.'));};
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      if(blocked){request.result.close();return;}
      db=request.result;
      db.onversionchange=()=>db.close();
      const read=db.transaction('trials').objectStore('trials').getAll();
      read.onsuccess=()=>resolve(read.result); read.onerror=()=>reject(read.error);
    };
  });
}
function renderPrompt() {
  if(homingMode()) {renderHoming();return;}
  const paragraph=active?.paragraph ?? pendingStart?.paragraph;
  const visiblePrompt=pendingStart || paragraph && phase!=='typing'?'':active?.prompt ?? promptText();
  const target = M.chars(visiblePrompt), typed = M.chars($('typing').value);
  const fragment=document.createDocumentFragment();
  target.forEach((c,i)=>{
    const span=document.createElement('span'); span.textContent=c;
    span.className=i<typed.length ? (c===typed[i] ? 'correct':'incorrect') : i===typed.length ? 'cursor':'';
    fragment.append(span);
  });
  $('prompt').replaceChildren(fragment);
  const length=target.length;
  $('progressLabel').textContent=`${typed.length} / ${length}`;
  $('progressBar').style.width=`${Math.min(100,length?typed.length/length*100:0)}%`;
  if(paragraph) { $('phraseLabel').textContent=paragraphProgress(paragraph);return; }
  if(integrated()) {const p=paragraphPractice();$('phraseLabel').textContent='MacKenzie · 무작위 · '+(p.index+1)+' / '+p.total;return;}
  $('phraseLabel').textContent=$('language').value==='custom'?'CUSTOM':`${$('language').value==='ko'?'한국어':'ENGLISH'} · 무작위`;
}
function setCue(title,description,icon='↳',resting=false) {
  $('cueTitle').textContent=title; $('cueText').textContent=description; $('cueIcon').textContent=icon; $('cue').classList.toggle('resting',resting);
}
function setPhase(next) {
  phase=next;
  const running=!!active || !!pendingStart;
  $('state').textContent=({ready:'자유 연습',waiting:'시작 대기',typing:'기록 중',rest:'레스팅 중',done:finalizing?'저장 중':'회차 종료'})[next];
  $('state').classList.toggle('active',running);
  const locked=running||finalizing||loadingRecords||deletingRecords||launcherSwitching();
  for (const name of ['connectTouch','touchEnabled','touchThreshold']) $(name).disabled=locked;
  $('settings').disabled=locked; $('start').disabled=locked||launcherBlocksStart(); $('nextPrompt').disabled=locked;
  $('start').hidden=running; $('begin').hidden=!running; $('begin').disabled=next!=='waiting'||finalizing;
  $('nextPrompt').hidden=homingMode() || integrated() && running;
  $('rest').disabled=!['typing','rest'].includes(next); $('finish').disabled=!['typing','rest'].includes(next); $('abort').disabled=!running;
  $('rest').textContent=next==='rest'?'▶ 입력 재개':'Ⅱ 레스팅';
  $('typing').disabled=finalizing || deletingRecords || launcherSwitching() || next==='waiting' || next==='rest' || homingMode() && (!active || next!=='typing');
  if(homingMode()) {$('rest').disabled=true;$('finish').disabled=true;}
  $('recordingDot').classList.toggle('live-dot',!!active);
  $('recordingStatus').textContent=next==='waiting'?(active?'이벤트 기록 중 · 피험자의 시작을 기다리고 있습니다':'피험자의 시작을 기다리고 있습니다'):active?'이 회차의 이벤트를 기록하고 있습니다':storageBroken?'저장 실패 · 파일로 내보내세요':'기록 대기 중';
  $('start').innerHTML=next==='done'?'<span>●</span> 다음 회차 로깅':'<span>●</span> 로깅 시작';
  renderLauncherControls();
  renderRecordControls();
}
function showPractice() {
  setPhase('ready');
  $('typing').readOnly=false;
  conv.typing=integrated() && !homingMode() && browserConv();
  setCue('바로 타이핑하세요','기본 문장 세트에서는 Enter로 다음 문장으로 넘어갑니다. 문장을 정확히 다 치면 스페이스바로도 넘어갈 수 있습니다.');
  $('trialLabel').textContent=`TRIAL ${String(nextTrialNumber()).padStart(2,'0')}`;
  for (const name of ['wpm','accuracy','latency']) $(name).textContent='—';
  for (const name of ['restMetric','idleMetric']) $(name).textContent='0.0';
  $('physicalRest').textContent='— s';
  $('elapsed').textContent='00:00.0';
  if(homingMode()) setCue('한 글자 homing','로깅 시작 후 준비되면 시작을 누르세요. 글자 하나를 입력하면 자동 저장하며, 매 시행마다 시작을 다시 누릅니다.');
}
function resetPracticeText() {
  if (phase==='done') showPractice();
  $('typing').value='';
  renderPrompt();
}
function startProblem(message) {
  notify(message);
  setCue('로깅을 시작하려면',message);
  $('cueTitle').focus();
}
function start() {
  if (active || pendingStart || finalizing || loadingRecords || deletingRecords || launcherBlocksStart()) return;
  syncKeyboardCondition();
  let paragraph=null, run=null, homing=null, nextHomingRun=null;
  if(homingMode()) {
    try {nextHomingRun=homingRun || prepareHomingRun();homing=prepareHoming(nextHomingRun);} catch(error) {startProblem(error.message);return;}
  } else if(integrated()) {
    try {run=studyRun || prepareStudyRun();paragraph=prepareParagraph(run);} catch(error) {startProblem(error.message);return;}
  }
  if (!paragraph && !homing && $('touchEnabled').checked && (!$('touchThreshold').reportValidity() || !touchLink.status().ok)) {startProblem('자동 측정을 사용하려면 실행 중인 키보드 앱에 먼저 연결하세요.');return;}
  const fields=['participant','block','idleSeconds'];
  for (const name of fields) {
    if (!$(name).reportValidity()) return;
  }
  if (!$('participant').value.trim()) {notify('참가자 ID를 입력하세요.');$('participant').focus();return;}
  const prompt=homing?homing.target:paragraph?paragraph.sentences[0].prompt:promptText().normalize('NFC');
  if (!prompt.trim()) {notify('입력할 문장을 먼저 작성하세요.');return;}
  studyRun=run;
  $('notice').hidden=true;
  if(homing) {
    if(!homingRun) homingFeedback=null;
    homingRun=nextHomingRun;prepareStart(homing,prompt,'homing');return;
  }
  if(paragraph) {prepareStart(paragraph,prompt);return;}
  beginRecording(paragraph,prompt);
}
function beginRecording(paragraph,prompt,participantStart=null,homing=null) {
  const task=paragraph ?? homing;
  const selection=!task && $('language').value!=='custom'?singlePhraseDeck().take(1)[0]:null;
  origin=participantStart ?? performance.now();renderedAt=0;composing=false;$('typing').value='';$('countdown').textContent='';
  active={schema:SCHEMA,version:VERSION,id:id(),sessionId:sessionId,trial:homing?.runTrial ?? nextTrialNumber(),
    participant:$('participant').value.trim(),condition:task?.condition ?? $('condition').value,block:Number($('block').value),
    protocol:homing?'homing':paragraph?'paragraph':'single',
    kind:$('trialKind').value,language:task?'en':$('language').value,...(paragraph?{paragraph}:{}),...(homing?{homing}:{}),
    promptIndex:selection?.sourceIndex ?? null,phraseOrder:task?.phraseOrder ?? homing?.targetOrder ?? (selection?'shuffled-cycle':'custom'),prompt,
    notes:$('notes').value,config:{restMs:0,idleMs:Number($('idleSeconds').value)*1000,touchEnabled:!!task || $('touchEnabled').checked,touchThresholdMs:Number($('touchThreshold').value)},
    startedUnix:Date.now()-time(),startedAt:new Date().toISOString(),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
    environment:{userAgent:navigator.userAgent,viewport:{width:innerWidth,height:innerHeight},screen:{width:screen.width,height:screen.height},devicePixelRatio:devicePixelRatio},
    status:'running',text:'',events:[],rests:[],participantStartMs:participantStart===null?null:Math.round((participantStart-origin)*1000)/1000,cueMs:null,lastSavedMs:0};
  // Paragraph recording is anchored to the participant's Start click, with no preparation delay.
  if(active.participantStartMs!==null) logEvent('participant_start',{t:active.participantStartMs,utc:new Date(active.startedUnix+active.participantStartMs).toISOString()});
  logEvent('trial_start');$('trialLabel').textContent=`TRIAL ${String(active.trial).padStart(2,'0')}`;
  if(homing) startHoming();
  else if(paragraph) startParagraph();
  else {
    setPhase('waiting');setCue('준비되면 시작 버튼을 눌러 주세요','피험자가 시작을 누르면 대기 없이 바로 문장을 입력할 수 있습니다.','▶');
    $('begin').focus();
  }
  renderPrompt();renderRecords();persist(active);renderMetrics(active,0);
}
function begin() {
  if(phase!=='waiting' || finalizing) return;
  if(pendingStart) {startPreparedParagraph();return;}
  if(!active || document.hidden) return;
  // Keep raw logging and touch timestamps anchored to the original logging start.
  const now=time();active.participantStartMs=now;logEvent('participant_start');
  beginTyping();
  persist(active);renderMetrics(active,now);
}
function beginTyping() {
  if (!active) return;
  const now=time(), open=active.rests.find(r=>r.end===null);
  if (open) {open.end=now;logEvent('rest_end',{kind:open.kind,duration_ms:now-open.start});}
  if (active.cueMs===null) active.cueMs=now;
  logEvent('typing_cue');setPhase('typing');$('countdown').textContent='';
  setCue('지금 입력하세요','정확하고 편안한 속도로 문장을 입력한 뒤 회차를 완료하세요.','→');
  $('typing').focus();persist(active);
}
function toggleRest() {
  if (!active || !['typing','rest'].includes(phase)) return;
  if (composing) {notify('한글 조합을 확정한 뒤 레스팅을 시작하세요.');$('typing').focus();return;}
  if (phase==='rest') return beginTyping();
  active.rests.push({start:time(),end:null,kind:'instructed_manual'});logEvent('rest_start',{kind:'instructed_manual'});
  setPhase('rest');setCue('잠시 손을 쉬어 주세요','준비되면 입력 재개 버튼을 누르세요. 이 구간도 기록됩니다.','Ⅱ',true);persist(active);
}
function commitText(inputType='') {
  if (!active || phase!=='typing' || composing) return;
  if(active.homing) {acceptHomingText(inputType);return;}
  const next=$('typing').value.normalize('NFC');
  if (next!==active.text) {
    const d=M.delta(active.text,next);
    logEvent('text_commit',{inputType,before:active.text,after:next,...d});active.text=next;
    if(active.paragraph) active.paragraph.sentences[active.paragraph.index].text=next;
  }
}
async function finish(status='completed') {
  if(pendingStart) {cancelStart();return;}
  if (!active) return;
  if (composing) {notify('한글 조합을 확정한 뒤 회차를 완료하세요.');$('typing').focus();return;}
  if(active.homing && status==='completed' && active.homing.responseMs===null) return;
  if(!active.homing) commitText();
  if(active.homing) {
    active.homing.phases.push({name:'end',t:time()});conv.locked=false;conv.typing=false;
  }
  if(active.paragraph) {
    const p=active.paragraph;
    p.phases.push({name:'end',t:time(),sentence:p.index});
    active.prompt=p.sentences.map(s=>s.prompt).join(' ');
    active.text=p.sentences.map(s=>s.text).join(' ').trimEnd();
    conv.locked=false;conv.typing=false;
  }
  logEvent(status==='completed'?'trial_complete':'trial_abort');
  const now=time(), ended=active;
  for (const r of ended.rests) if (r.end===null) r.end=now;
  ended.endMs=now;ended.endedAt=new Date(ended.startedUnix+now).toISOString();ended.lastSavedMs=now;ended.status=status;ended.metrics=summary(ended);
  captureTouch(ended,now);
  records.push(ended);active=null;finalizing=true;
  if(ended.homing) {homingFeedback=ended;renderPrompt();}
  setPhase('done');$('countdown').textContent='';
  setCue(status==='completed'?'회차가 완료되었습니다':'중단한 회차도 보관합니다','데이터를 저장하고 있습니다.','✓');
  renderMetrics(ended,now);renderRecords();
  await persist(ended);
  if (ended.config.touchEnabled) {
    $('recordingStatus').textContent='마지막 터치 이벤트를 동기화하고 있습니다…';
    const deadline=performance.now()+1800;
    do {
      const link=studyLink(ended);
      await link.poll?.();
      const h=link.journal.heartbeat;
      if (h && link.journal.meta.startedUnixMs+h.t>=ended.startedUnix+now) break;
      if(link.failure || link.journal.ended)break;
      await new Promise(resolve=>setTimeout(resolve,100));
    } while(performance.now()<deadline);
    captureTouch(ended,now);
  }
  ended.metrics=summary(ended);await persist(ended);finalizing=false;
  if(ended.homing) {
    if(ended.metrics.touch_quality!=='complete')notify('터치 로그가 일부 구간을 덮지 못해 다음 시행을 멈췄습니다. 입력 반응시간과 터치 측정 품질은 회차 상세에서 확인하세요.');
    finishHoming(ended,status);return;
  }
  if(ended.paragraph && status==='completed' && ended.metrics.touch_quality==='complete' && studyRun && studyRun.index+1<studyRun.total) {
    studyRun.index++;
    start();
    if(active || pendingStart) return;
    const message=$('cueText').textContent;
    studyRun=null;setPhase('done');setupProtocol();renderRecords();startProblem(message);return;
  }
  studyRun=null;setPhase('done');
  renderMetrics(ended,now);renderRecords();

  if(ended.config.touchEnabled&&ended.metrics.touch_quality!=='complete')notify('터치 로그가 일부 구간을 덮지 못했습니다. 실측 값은 확인된 구간만의 합계이며 회차 상세의 측정 범위를 확인하세요.');
  if (!active) {
    $('recordingStatus').textContent=storageBroken?'저장 실패 · 파일로 내보내세요':`${ended.events.length}개 이벤트 · 이 브라우저에 저장됨`;
    $('cueText').textContent=storageBroken?'저장에 실패했습니다. 전체 JSON으로 데이터를 내보내세요.':'요약 CSV 또는 전체 JSON으로 내보낼 수 있습니다. 다음 회차의 문장이 준비되었습니다.';
    if(ended.paragraph) {
      setupProtocol();
      setCue(status==='completed'?'문단 '+ended.paragraph.number+' / '+ended.paragraph.count+' 완료':'실험을 중단했습니다',
        ended.paragraph.number===ended.paragraph.count && status==='completed'?'설정한 문단을 모두 마쳤습니다. 전체 JSON으로 기록을 내보내세요.':'현재까지의 문단을 저장했습니다. 설정을 확인하고 다시 시작할 수 있습니다.','✓');
    } else {$('typing').value='';renderPrompt();}
    if (document.activeElement===document.body) $('typing').focus({preventScroll:true});
  }
}
function renderMetrics(trial,now) {
  if(trial===active)captureTouch(trial,now);
  const m=summary(trial,now);
  $('wpm').textContent=fmt(m.wpm);$('accuracy').textContent=fmt(m.accuracy_pct);$('latency').textContent=fmt(m.first_key_after_cue_ms,0);
  $('restMetric').textContent=fmt(m.instructed_rest_ms/1000);$('idleMetric').textContent=fmt(m.idle_ms/1000);
  $('physicalRest').textContent=m.physical_rest_ms==null?'— s':`${fmt(m.physical_rest_ms/1000)} s${m.touch_quality==='partial'?' · 일부 구간':''}`;
  renderElapsed(m.task_duration_ms ?? 0);
  if(trial.homing) renderHomingMetrics();
}
function renderElapsed(elapsed) {
  $('elapsed').textContent=`${String(Math.floor(elapsed/60000)).padStart(2,'0')}:${(elapsed%60000/1000).toFixed(1).padStart(4,'0')}`;
}
function recordManagementLocked() {
  return !!active || !!pendingStart || finalizing || loadingRecords || deletingRecords || launcherSwitching();
}
function visibleRecords() {
  const query=$('recordSearch').value.trim().toLocaleLowerCase();
  const condition=$('recordCondition').value, status=$('recordStatus').value, protocol=$('recordProtocol').value;
  return groupedRecords().filter(r=>(!query || `${r.participant} ${r.notes||''}`.toLocaleLowerCase().includes(query)) &&
    (!condition || (condition==='single'?!studyTask(r):studyTask(r) && r.condition===condition)) &&
    (!protocol || protocol===(r.homing?'homing':r.paragraph?'paragraph':'single')) && (!status || r.status===status));
}
function renderRecordControls() {
  const visible=visibleRecords(), selected=visible.filter(r=>selectedRecords.has(r.id)).length;
  const locked=recordManagementLocked();
  $('recordSelection').textContent=`전체 ${groupedRecords().length}개 · 표시 ${visible.length}개 · 선택 ${selected}개`;
  $('selectRecords').checked=visible.length>0 && selected===visible.length;
  $('selectRecords').indeterminate=selected>0 && selected<visible.length;
  $('selectRecords').disabled=deletingRecords || !visible.length;
  $('exportSelected').disabled=deletingRecords || !selected;
  $('deleteSelected').disabled=locked || !selected;
  $('deleteAll').disabled=locked || !records.length;
  for(const name of ['recordSearch','recordCondition','recordStatus','recordProtocol']) $(name).disabled=deletingRecords;
  for(const row of $('records').children) {
    row.recordCheck.disabled=deletingRecords;
    row.recordCheck.checked=selectedRecords.has(row.recordId);
    row.deleteButton.disabled=locked;
  }
}
function requestRecordDeletion(ids,all=false) {
  if(recordManagementLocked()) return;
  const requested=new Set(ids),targets=groupedRecords().filter(r=>recordMembers(r).some(member=>requested.has(member.id)));
  pendingDeleteIds=targets.flatMap(r=>recordMembers(r).map(member=>member.id));
  if(!pendingDeleteIds.length) return;
  const description=targets.length===1?`${targets[0].participant} · ${targets[0].trial}회차`:`${targets.length}개 회차`;
  const homing=targets.filter(r=>r.homingGroup).reduce((n,r)=>n+r.members.length,0);
  $('deleteRecordsMessage').textContent=`${all?'검색 조건과 관계없이 현재 주소의 전체 기록 ':''}${description}를 삭제하시겠습니까?${homing?' 해당 homing 회차의 '+homing+'개 시행이 함께 삭제됩니다.':''}${db?'':' 현재 메모리에 있는 기록을 삭제합니다.'}`;
  $('deleteRecordsError').hidden=true;
  $('deleteRecordsDialog').showModal();$('cancelDeleteRecords').focus();
}
function txDeleteRecords(ids) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('trials','readwrite'), store=tx.objectStore('trials');
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
    for(const id of ids) store.delete(id);
  });
}
async function confirmRecordDeletion() {
  if(recordManagementLocked() || !pendingDeleteIds.length) return;
  const ids=new Set(pendingDeleteIds);
  deletingRecords=true;setPhase(phase);
  $('confirmDeleteRecords').disabled=true;$('cancelDeleteRecords').disabled=true;
  $('deleteRecordsError').hidden=true;
  // Delete after all queued checkpoints and final saves. Only change the UI after commit.
  const operation=saveQueue.then(async()=>{if(db) await txDeleteRecords([...ids]);});
  saveQueue=operation.catch(()=>{});
  try {
    await operation;
    const count=groupedRecords().filter(r=>ids.has(r.id)).length;
    records=records.filter(r=>!ids.has(r.id));
    if(homingFeedback && ids.has(homingFeedback.id)) homingFeedback=null;
    for(const id of ids) selectedRecords.delete(id);
    pendingDeleteIds=[];$('deleteRecordsDialog').close();$('detail').close();
    notify(`${count}개 기록을 삭제했습니다.`);
    if(phase==='done') {$('typing').value='';showPractice();renderPrompt();}
  } catch(error) {
    $('deleteRecordsError').textContent='기록을 삭제하지 못했습니다. 저장소 상태를 확인한 뒤 다시 시도하세요. 기록은 목록에 유지됩니다.';
    $('deleteRecordsError').hidden=false;
  } finally {
    deletingRecords=false;$('confirmDeleteRecords').disabled=false;$('cancelDeleteRecords').disabled=false;
    setPhase(phase);renderRecords();$('trialLabel').textContent=`TRIAL ${String(nextTrialNumber()).padStart(2,'0')}`;
  }
}
function renderRecords() {
  renderMaps();
  $('records').replaceChildren();$('recordCount').textContent=groupedRecords().length;$('empty').hidden=!!records.length;
  const visible=visibleRecords();
  $('noRecordMatches').hidden=!records.length || !!visible.length;
  for (const r of [...visible].reverse()) {
    const m=r.metrics || summary(r), row=document.createElement('tr');
    const checkCell=document.createElement('td'),check=document.createElement('input');
    check.type='checkbox';check.ariaLabel=`${r.participant} ${r.trial}회차 선택`;
    check.onchange=()=>{if(check.checked)selectedRecords.add(r.id);else selectedRecords.delete(r.id);renderRecordControls();};
    checkCell.append(check);row.append(checkCell);row.recordCheck=check;row.recordId=r.id;
    const date=new Date(r.startedAt || r.startedUnix);
    const dateText=Number.isFinite(date.getTime())?date.toLocaleString('ko-KR',{hour12:false}):'—';
    const values=[`${String(r.trial).padStart(2,'0')} / ${r.participant}`,dateText,`${r.condition} · B${r.block}`,r.homingGroup?`한 글자 homing · ${m.homing_answered_count} / ${m.homing_planned_count} 시행`:r.homing?`한 글자 homing · ${r.prompt} → ${r.text||'—'}`:r.paragraph?'문단 입력':'단일 문장',`${r.kind==='practice'?'연습 · ':''}${({running:'진행 중',completed:'완료',aborted:'중단',interrupted:'복구 / 불완전'})[r.status]||r.status}`,fmt(m.wpm),fmt(m.accuracy_pct)+'%',r.homing?fmt(m.homing_response_ms,0)+(r.homingGroup?' ms · 평균':' ms'):'—',fmt(m.first_key_after_cue_ms,0)+' ms',fmt(m.instructed_rest_ms/1000)+' s',m.physical_rest_ms==null?'—':fmt(m.physical_rest_ms/1000)+' s'+(m.touch_quality==='partial'?' (일부)':'')];
    values.forEach((value,i)=>{const cell=document.createElement('td');cell.textContent=value;if(i>4)cell.className='numeric';row.append(cell);});
    const cell=document.createElement('td'),actions=document.createElement('div'),button=document.createElement('button'),remove=document.createElement('button');
    actions.className='record-actions';button.className='text-button';button.textContent='보기 ↗';button.onclick=()=>showDetail(r);
    remove.className='text-button delete-record';remove.textContent='삭제';remove.ariaLabel=`${r.participant} ${r.trial}회차 삭제`;remove.onclick=()=>requestRecordDeletion([r.id]);
    actions.append(button,remove);cell.append(actions);row.deleteButton=remove;row.append(cell);$('records').append(row);
  }
  for (const name of ['exportSummary','exportEvents','exportAll']) $(name).disabled=!records.length&&!active;
  renderRecordControls();
  renderHomingMetrics();
}
function showDetail(r) {
  if(r.homingGroup) {showHomingGroupDetail(r);return;}
  const m=r.metrics || summary(r),body=$('detailBody');body.replaceChildren();
  const title=document.createElement('p');title.className='muted-text';title.textContent=`${r.participant} · ${r.condition} · ${r.startedAt} · ${r.kind} · ${r.status}`;body.append(title);
  if(r.homing) {
    const back=document.createElement('button');back.className='text-button';back.textContent='← 회차 전체 보기';
    back.onclick=()=>{const group=groupedRecords().find(g=>g.homingGroup && g.members.some(member=>member.id===r.id));if(group)showDetail(group);};body.append(back);
    const info=document.createElement('p');
    info.textContent=`한 글자 homing · ${r.homing.number} / ${r.homing.count} · ${r.homing.correct===null?'미응답':r.homing.correct?'정답':'오답'} · 입력 반응시간 ${fmt(m.homing_response_ms,0)} ms · 첫 키보드 접촉 ${fmt(m.homing_first_touch_ms,0)} ms`;
    body.append(info);
    if(r.homing.failure) {const failure=document.createElement('p');failure.textContent='수집 중단: '+r.homing.failure;body.append(failure);}
  }
  const grid=document.createElement('div');grid.className='detail-grid';
  const specs=[['실측 레스팅 (ms)',m.physical_rest_ms],['손가락별 레스팅 합계 (ms)',m.physical_rest_finger_ms],['실측 접촉 시간 (ms)',m.physical_contact_ms],['터치 측정 범위 (%)',m.touch_coverage_pct],['터치 기록 품질',m.touch_quality||'not_connected'],['접촉 수',m.touch_contact_count],['레스팅 기준 (ms)',m.touch_threshold_ms],['WPM',m.wpm],['CPM',m.cpm],['정확도 (%)',m.accuracy_pct],['편집 거리',m.edit_distance],['총 기록 시간 (ms)',m.duration_ms],['시작 버튼 시점 (ms)',m.participant_start_ms],['시작 버튼 이후 경과 (ms)',m.task_duration_ms],['첫 키 / 시작 버튼 (ms)',m.first_key_after_participant_start_ms],['첫 문자 → 마지막 편집 (ms)',m.transcription_ms],['첫 키 / 입력 신호 (ms)',m.first_key_after_cue_ms],['첫 문자 / 입력 신호 (ms)',m.first_text_after_cue_ms],['첫 키 / 기록 시작 (ms)',m.first_key_from_start_ms],['지시된 레스팅 (ms)',m.instructed_rest_ms],['무입력 시간 (ms)',m.idle_ms],['무입력 구간 수',m.idle_count],['평균 키 간 간격 (ms)',m.mean_iki_ms],['평균 키 누름 시간 (ms)',m.mean_key_dwell_ms],['KSPC',m.kspc],['입력 키 이벤트 수',m.keydown_count],['Backspace / Delete',`${m.backspace_count} / ${m.delete_count}`],['삽입 / 삭제 문자',`${m.inserted_characters} / ${m.removed_characters}`],['포커스 이탈',m.focus_loss_count],['탭 숨김 (ms)',m.hidden_ms],['한글 조합 횟수',m.composition_count],['이벤트 수',r.events.length]];
  for(const [label,value] of specs){const line=document.createElement('div'),name=document.createElement('span'),val=document.createElement('b');name.textContent=label;val.textContent=typeof value==='string'?value:fmt(value);line.append(name,val);grid.append(line);}body.append(grid);
  for(const [name,text] of [['프롬프트',r.prompt],['입력 결과',r.text],['조건 메모',r.notes]]){const label=document.createElement('h3'),p=document.createElement('p');label.textContent=name;p.className='detail-text';p.textContent=text||'—';body.append(label,p);}
  if(r.paragraph) {
    const info=document.createElement('p');
    info.textContent=r.paragraph.home.length?'홈키 접촉 '+r.paragraph.home.map(h=>h.target.toUpperCase()+' → '+(h.actual??'빈 영역')+' ('+fmt(h.deviationMm)+' mm)').join(', '):r.paragraph.homeTask==='none'?(r.paragraph.startCountdownMs>0?`시작 버튼 → ${r.paragraph.startCountdownMs/1000}초 준비 후 기록 시작 · 홈키 찾기 생략`:'시작 버튼 → 즉시 기록 시작 · 홈키 찾기 생략'):'홈키 접촉 미수집';
    body.append(info);
    for(const s of P.sentenceMetrics(r,M)){
      const line=document.createElement('p');
      line.textContent=(s.index+1)+' · '+s.text+' · '+fmt(s.wpm)+' WPM · 첫 문자 '+fmt(s.first_text_after_cue_ms,0)+' ms';body.append(line);
    }
  }
  $('detail').showModal();
}
function snapshotRecords() {
  if(active)captureTouch(active,time());
  const all=JSON.parse(JSON.stringify(records));
  if(active){const r=JSON.parse(JSON.stringify(active));r.lastSavedMs=time();r.metrics=summary(r,r.lastSavedMs);all.push(r);}return all;
}
function download(name,content,mime) {
  const blob=content instanceof Blob?content:new Blob([content],{type:mime}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function exportData(kind,chosen=null) {
  if(active) logEvent('export',{kind});
  const all=chosen?JSON.parse(JSON.stringify(chosen.flatMap(recordMembers))):snapshotRecords(),stamp=new Date().toISOString().replace(/[:.]/g,'-');
  if(!all.length){notify('내보낼 기록이 없습니다.');return;}
  if(kind==='json')return download(`tapboard-${stamp}.json`,JSON.stringify({schema:SCHEMA,version:VERSION,exportedAt:new Date().toISOString(),definitions:{homingGrouping:'records and summary CSV group homing samples by runId; one logging start is one displayed trial; run accuracy is correct/completed responses; homing_response_ms in run summaries is the mean across correct and incorrect responses; unresponded samples are excluded; duration and rest values sum recorded sample intervals, excluding between-sample waits; raw trials and their local time origins remain intact; homingRuns links grouped summaries to raw trial_ids; earlier records group by their existing runId without rewriting raw data',homing:'one lowercase a-z target per trial; shuffled cycles over configured unique letters; participant Start reveals the target without countdown; cue_ms is the synchronous DOM reveal timestamp (physical display scan-out is not measured); first committed character ends the trial including wrong answers; case-sensitive correctness, unresponded trials have null accuracy; homing_response_ms is responseMs minus cueMs, including hand travel, search and character entry; native input timing follows app emission, browser ConvBoard follows pointerdown; homing_first_touch_ms is the first new down inside keyboard bounds after cue with continuous touch coverage, not proof of F/J acquisition; waiting before Start is excluded; run accuracy is correct/completed and correct-response mean excludes errors; raw touch retained; source failures stop progression',phraseSelection:'built-in phrase sets use shuffled cycles without replacement until exhausted; paragraph experiment and practice decks are separate; single-mode logging uses its currently displayed practice phrase; page reload starts new shuffles; paragraph sentence sourceIndex and single promptIndex are zero-based indices into the original phrase set; custom prompts are unchanged',paragraph:'keyboard geometry in source pixels; three sentences per paragraph; participant Start click before every paragraph immediately starts recording and the first typing cue; waiting before the click is excluded from recording duration and touch capture; startCountdownMs is 0 for new records; no home-key acquisition; automatic 3000 ms recorded rests between sentences; legacy records retain their original preparation, home-key and rest policies; completed strokes starting inside the recorded keyboard bounds and entirely within a typing phase, with duration >400 ms and cumulative length >1.9 mm; historical bounds fall back to stored key rectangles; admitted full paths are retained in exports, while maps show only portions inside the keyboard; paragraph WPM pooled over individual sentence editing intervals',physicalRest:'new keyboard sources admit contacts by down position inside the visible keyboard rectangle and retain the complete gesture; recordingBounds/recordingPolicy identify the scope; union of sustained TAPPER/BLANK contacts after threshold, clipped to trial and heartbeat-covered intervals; modifier/repeating keys excluded; incomplete coverage explicitly marked',touchClock:'same-PC UTC anchors, monotonic elapsed time; native and browser clock jumps over 50ms flagged; 250ms polling affects display only',rest:'instructed intervals; not physical contact detection',wpm:'max(0,NFC character count - 1) / 5 / minutes(first insertion to last committed edit); rests included',accuracy:'100 * (1 - Levenshtein(target, text) / max(length(target), length(text)))',idle:'full typing-key gaps >= threshold, excluding instructed rest intervals',timestamps:'monotonic milliseconds from recording start; UTC anchored to recording start; new paragraph participant_start is zero; historical preparation records may have negative participant_start',participantStart:'participant_start_ms marks the Start click; task_duration_ms and first_key_after_participant_start_ms exclude waiting before the click; new paragraph participant_start_ms is zero and has no preparation delay; historical records preserve their original preparation and negative participant_start_ms; null if not started or unavailable in older records',ime:'composition snapshots retained; text commits counted after composition',storage:'local browser; active checkpoints approximately every 1 second'},homingRuns:groupedRecords(all).filter(r=>r.homingGroup).map(homingRunExport),trials:all.map(r=>r.paragraph?{...r,sentenceMetrics:P.sentenceMetrics(r,M),explorationStrokes:P.strokeSummary(r)}:r)},null,2),'application/json');
  const rows=kind==='summary'?groupedRecords(all).map(r=>{
    const {idle_intervals,physical_rest_intervals,touch_coverage_intervals,touch_issues,...metrics}=r.metrics||summary(r);
    return {schema:r.schema,trial_id:r.id,session_id:r.sessionId,participant:r.participant,condition:r.condition,protocol:r.homing?'homing':r.paragraph?'paragraph':'single',keyboard:studyTask(r)?.keyboard,surface:studyTask(r)?.surface,run_id:studyTask(r)?.runId,homing_number:r.homing?.number,homing_count:r.homing?.count,paragraph_number:r.paragraph?.number,paragraph_count:r.paragraph?.count,block:r.block,trial:r.trial,kind:r.kind,status:r.status,language:r.language,phrase_order:r.phraseOrder ?? r.paragraph?.phraseOrder,prompt_index:r.promptIndex,started_at:r.startedAt,ended_at:r.endedAt,timezone:r.timezone,prompt:r.prompt,transcription:r.text,notes:r.notes,idle_threshold_ms:r.config.idleMs,baseline_rest_ms:r.config.restMs,...metrics,...(r.paragraph?{home_left_target_mm:r.paragraph.home[0]?.deviationMm,
      home_right_target_mm:r.paragraph.home[1]?.deviationMm,
      stroke_count:r.metrics?.touch_quality==='complete'?P.strokes(r).length:null}:{}),touch_issues};
  }):all.flatMap(r=>[...r.events.map(e=>({...e,source:'browser'})),...(r.touch?.seed||[]).map(e=>({...e,type:'seed_contact',source:'touch'})),...(r.touch?.events||[]).map(e=>({...e,...(r.paragraph?{phase:P.phaseAt(r.paragraph.phases,e.t).name,sentence:P.phaseAt(r.paragraph.phases,e.t).sentence}:{}),source:'touch'}))].sort((a,b)=>a.t-b.t).map(e=>({trial_id:r.id,participant:r.participant,condition:r.condition,protocol:r.homing?'homing':r.paragraph?'paragraph':'single',keyboard:studyTask(r)?.keyboard,surface:studyTask(r)?.surface,run_id:studyTask(r)?.runId,homing_number:r.homing?.number,homing_count:r.homing?.count,paragraph_number:r.paragraph?.number,paragraph_count:r.paragraph?.count,block:r.block,trial:r.trial,kind:r.kind,status:r.status,...e})));
  download(`tapboard-${kind}-${stamp}.csv`,M.csv(rows),'text/csv;charset=utf-8');
}
const sessionId=id();
if(directStudy) $('touchEnabled').checked=true;
$('touchEnabled').onchange=()=>setPhase(phase);
$('connectTouch').onclick=async()=>{
  if(active||pendingStart||finalizing||loadingRecords||deletingRecords||launcherSwitching())return;
  $('start').disabled=true;$('connectTouch').disabled=true;
  try {await touchLink.choose();$('touchEnabled').checked=true;renderTouchStatus();if(touchLink.failure)notify(touchLink.failure);}
  catch(error){if(error.name!=='AbortError')notify(error.message);}
  finally{setPhase(phase);}
};
setInterval(async()=>{
  if(launcherSwitching())return;
  await touchLink.poll();renderTouchStatus();
  if(active?.config.touchEnabled){
    if(Math.abs(Date.now()-(active.startedUnix+time()))>50 && active.touchClockIssue==null){active.touchClockIssue=time();logEvent('browser_clock_changed');notify('PC 시계 변경을 감지했습니다. 터치 시간 비교가 불완전하므로 앱과 페이지를 다시 시작하세요.');}
    captureTouch(active,time());
    if(studyTask(active))processStudyTouch();
  }
},250);
$('start').onclick=start;$('begin').onclick=begin;$('rest').onclick=toggleRest;$('finish').onclick=()=>finish();$('abort').onclick=()=>finish('aborted');
$('exportAll').onclick=()=>exportData('json');$('exportSummary').onclick=()=>exportData('summary');$('exportEvents').onclick=()=>exportData('events');$('closeDetail').onclick=()=>$('detail').close();
for(const name of ['recordSearch','recordCondition','recordStatus','recordProtocol']) {
  $(name)[name==='recordSearch'?'oninput':'onchange']=()=>{selectedRecords.clear();renderRecords();};
}
$('selectRecords').onchange=()=>{
  for(const r of visibleRecords()) {if($('selectRecords').checked)selectedRecords.add(r.id);else selectedRecords.delete(r.id);}
  renderRecordControls();
};
$('exportSelected').onclick=()=>exportData('json',visibleRecords().filter(r=>selectedRecords.has(r.id)));
$('deleteSelected').onclick=()=>requestRecordDeletion(visibleRecords().filter(r=>selectedRecords.has(r.id)).map(r=>r.id));
$('deleteAll').onclick=()=>requestRecordDeletion(records.map(r=>r.id),true);
$('confirmDeleteRecords').onclick=confirmRecordDeletion;
$('cancelDeleteRecords').onclick=()=>{if(!deletingRecords){pendingDeleteIds=[];$('deleteRecordsDialog').close();}};
$('deleteRecordsDialog').addEventListener('cancel',e=>{if(deletingRecords)e.preventDefault();else pendingDeleteIds=[];});
$('language').onchange=()=>{
  phraseIndex=0;
  const custom=$('language').value==='custom';
  $('customWrap').hidden=!custom;
  resetPracticeText();
  $(custom?'customPrompt':'typing').focus();
};
$('customPrompt').oninput=resetPracticeText;
function nextPrompt() {
  if(active || pendingStart || finalizing || deletingRecords || launcherSwitching() || homingMode()) return;
  if(integrated()) {paragraphPracticeDeck.take(1);paragraphPracticeIndex++;}
  else {
    if($('language').value==='custom'){$('customPrompt').focus();return;}
    singlePhraseDeck().take(1);
    phraseIndex=(phraseIndex+1)%phrases[$('language').value].length;
  }
  resetPracticeText();
  $('typing').focus();
}
$('nextPrompt').onclick=nextPrompt;
$('typing').addEventListener('keydown', e=>{
  if (homingMode() || active || pendingStart || finalizing || !integrated() && $('language').value==='custom') return;
  if (composing || e.isComposing || e.keyCode===229 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (e.key!=='Enter' && e.key!==' ') return;
  const input=e.currentTarget;
  if (e.key===' ' && !(e.repeat && input.value==='')) {
    if (!promptCompleteAtEnd(input,promptText())) return;
  }
  e.preventDefault();
  if (!e.repeat) nextPrompt();
});
for(const type of ['keydown','keyup']) $('typing').addEventListener(type,e=>{
  if(!active || phase!=='typing' || browserTrial(active)) return;
  if(active.homing && (e.repeat || e.ctrlKey || e.metaKey || e.altKey || ['Enter','Backspace','Delete','Tab'].includes(e.key))) {
    if(type==='keydown') e.preventDefault();
    logEvent('homing_key_ignored',{key:e.key,code:e.code,repeat:e.repeat});return;
  }
  const typingKey=!(e.ctrlKey||e.metaKey||e.altKey) && (e.key.length===1 || ['Backspace','Delete','Enter','Process','Unidentified','Dead'].includes(e.key) || e.isComposing);
  logEvent(type,{key:e.key,code:e.code,repeat:e.repeat,ctrl:e.ctrlKey,alt:e.altKey,shift:e.shiftKey,meta:e.metaKey,isComposing:e.isComposing,typingKey,selectionStart:$('typing').selectionStart,selectionEnd:$('typing').selectionEnd});
});
$('typing').addEventListener('beforeinput',e=>{
  if(e.inputType==='insertFromPaste'||e.inputType==='insertFromDrop') {e.preventDefault();logEvent('paste_blocked',{inputType:e.inputType});return;}
  if(homingMode() && (!active?.homing || phase!=='typing' || !['insertText','insertCompositionText','insertFromComposition'].includes(e.inputType))) {e.preventDefault();return;}
  logEvent('beforeinput',{inputType:e.inputType,data:e.data,isComposing:e.isComposing,selectionStart:$('typing').selectionStart,selectionEnd:$('typing').selectionEnd});
});
$('typing').addEventListener('input',e=>{
  if(homingMode() && (!active?.homing || phase!=='typing')) {$('typing').value='';return;}
  if(phase==='done') showPractice();
  logEvent('input',{inputType:e.inputType,data:e.data,isComposing:e.isComposing,value:$('typing').value});
  if(!e.isComposing) commitText(e.inputType);
  renderPrompt();
});
$('typing').addEventListener('compositionstart',e=>{composing=true;logEvent('compositionstart',{data:e.data});});
$('typing').addEventListener('compositionupdate',e=>logEvent('compositionupdate',{data:e.data}));
$('typing').addEventListener('compositionend',e=>{composing=false;logEvent('compositionend',{data:e.data});commitText('compositionend');renderPrompt();});
for(const type of ['paste','drop']) $('typing').addEventListener(type,e=>{e.preventDefault();logEvent(type+'_blocked');});
for(const type of ['focus','blur']) $('typing').addEventListener(type,()=>logEvent(type,{target:'typing'}));
window.addEventListener('blur',()=>logEvent('window_blur'));
window.addEventListener('focus',()=>logEvent('window_focus'));
document.addEventListener('visibilitychange',()=>{logEvent(document.hidden?'hidden':'visible');if(active)persist(active);});
window.addEventListener('beforeunload',e=>{if(active||pendingStart||finalizing||deletingRecords){if(active){logEvent('unload_attempt');persist(active);}e.preventDefault();e.returnValue='';}});
setInterval(()=>{
  if(!active)return;
  const now=time();
  if(phase==='rest')$('countdown').textContent=((now-active.rests.at(-1).start)/1000).toFixed(1);
  advanceStudyTimer(now);
  if(now-renderedAt>=200||now<renderedAt){renderMetrics(active,now);renderedAt=now;}
},100);
setInterval(()=>{if(active){active.lastSavedMs=time();persist(active);}},1000);
(async()=>{
  showPractice();
  renderPrompt();
  initStudyUI();
  $('typing').focus({preventScroll:true});
  $('start').disabled=true;$('start').textContent='이전 기록 불러오는 중…';
  try {
    records=await loadDB();records.sort((a,b)=>a.startedUnix-b.startedUnix);
    let recovered=0;
    for(const r of records)if(r.status==='running'){
      r.status='interrupted';r.endMs=r.lastSavedMs;r.endedAt=new Date(r.startedUnix+r.endMs).toISOString();
      for(const rest of r.rests)if(rest.end===null)rest.end=r.endMs;
      r.events.push({seq:r.events.length,t:r.endMs,utc:r.endedAt,type:'recovered_checkpoint'});r.metrics=summary(r);await persist(r);recovered++;
    }
    if(recovered)notify(`${recovered}개의 진행 중 기록을 마지막 저장 시점까지 복구했습니다. 불완전한 회차로 표시했습니다.`);
  }catch{storageBroken=true;notify('이 환경에서는 브라우저 저장소를 사용할 수 없습니다. 파일 내보내기는 가능합니다. 창을 닫기 전에 데이터를 저장하세요.');}
  loadingRecords=false;setPhase(phase);$('trialLabel').textContent=`TRIAL ${String(nextTrialNumber()).padStart(2,'0')}`;
  renderRecords();
  await nativeLauncher.refresh(true);
})();
