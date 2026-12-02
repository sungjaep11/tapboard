const P=TapParagraph, conv=new ConvBoardWindow();
const experimentPhraseDeck=new TapPhraseDeck(mackenziePhrases), paragraphPracticeDeck=new TapPhraseDeck(mackenziePhrases);
let studyTouchState=null, studyRun=null, paragraphPracticeIndex=0;
// The browser-only keyboard uses this panel's reported visible width. Native apps send their own calibration.
const browserDisplayWidthMm=302;
const integrated=()=>['paragraph','homing'].includes($('protocol').value);
const homingMode=()=>$('protocol').value==='homing';
const studyTask=trial=>trial?.paragraph ?? trial?.homing;
const isConv=()=>P.conditions[$('studyCondition').value].keyboard==='ConvBoard';
const browserConv=()=>isConv() && $('convSource').value==='browser';
const browserTrial=trial=>studyTask(trial)?.touchSource==='browser-pointer';
const studyLink=trial=>browserTrial(trial)?conv:touchLink;
const legacyConditions={A:'ConvBoard',B:'ConvBoard · 필름',C:'Tapboard+',D:'Tapboard+ · Overlay'};
function detectedKeyboard() {
  // The browser keyboard is an explicit source choice, separate from a native journal.
  if(integrated() && $('convSource').value==='browser') {
    if(conv.win && !conv.win.closed) return 'convboard';
    if(isConv()) return null;
  }
  if(!touchLink.status().ok) return null;
  const name=touchLink.journal.meta?.keyboard;
  // Older journals without a keyboard marker were produced by TapBoard+.
  return name==null || name==='TapBoard+'?'tapboard':name==='ConvBoard'?'convboard':null;
}
function applyKeyboardCondition(keyboard) {
  const previous=$('studyCondition').value;
  const current=integrated()?previous:
    Object.keys(legacyConditions).find(code=>legacyConditions[code]===$('condition').value) || previous;
  const code=TapLauncher.condition(keyboard,current);
  const changed=previous!==code || $('condition').value!==legacyConditions[code];
  $('studyCondition').value=code;
  $('condition').value=legacyConditions[code];
  if(previous!==code) {$('mapCondition').value=code;studyRun=null;}
  return changed;
}
function syncKeyboardCondition() {
  if(active || pendingStart || finalizing || deletingRecords || launcherSwitching()) return false;
  const keyboard=detectedKeyboard();
  const hint=$('conditionSync');
  if(hint) hint.textContent=keyboard?
    '연결된 '+TapLauncher.names[keyboard]+'에 맞춰 자동 설정됩니다. 필름 사용 여부는 직접 선택하세요.':
    '키보드가 연결되면 실험 조건이 자동으로 맞춰집니다. 필름 사용 여부는 직접 선택하세요.';
  return keyboard?applyKeyboardCondition(keyboard):false;
}
function nativeStudyStatus() {
  const state=touchLink.status();
  if(!state.ok || !integrated()) return state;
  // Journals written before the source marker was introduced came from TapBoard+.
  const actual=touchLink.journal.meta.keyboard ?? 'TapBoard+';
  const expected=P.conditions[$('studyCondition').value].keyboard;
  return actual===expected?{...state,message:actual+' · 실시간 연결됨'}:
    {ok:false,message:expected+' 조건입니다. '+expected+' 앱을 실행하고 터치 연결을 확인하세요.'};
}
function setupProtocol() {
  const on=integrated();
  $('typing').readOnly=false;
  $('paragraphSettings').hidden=!on;
  $('paragraphPlanSettings').hidden=homingMode();
  $('homingSettings').hidden=!homingMode();
  setupHomingUI();
  for(const el of ['legacyPrompt','legacyCondition']) $(el).hidden=on;
  $('convSetup').hidden=false;$('convBrowserSetup').hidden=!browserConv();
  $('nextPrompt').hidden=on && (!!active || !!pendingStart);
  $('connectTouch').hidden=directStudy || on && browserConv();
  $('directPage').hidden=directStudy || on && browserConv();
  $('touchSwitch').hidden=on;$('thresholdSetup').hidden=on;
  $('touchInfo').textContent=on?(browserConv()?'아래쪽 ConvBoard 창의 멀티터치 좌표와 이동 경로를 기록합니다.':
    nativeHelp()):
    nativeHelp();
  renderTouchStatus();
  if(!active && !pendingStart && !finalizing && homingMode()) {
    if(phase!=='done') showPractice();
    else setPhase(phase);
    renderPrompt();
  } else if(!active && !pendingStart && !finalizing && on) {
    $('typing').value='';$('typing').disabled=false;
    if(phase!=='done') showPractice();
    conv.typing=browserConv();
    previewParagraph();
    setCue('바로 타이핑하세요','Enter로 다음 연습 문장으로 넘어갑니다. 로깅 시작 후 피험자가 시작 버튼을 누르면 바로 첫 문단부터 기록합니다.');
  } else if(!active && !pendingStart && !finalizing) {showPractice();renderPrompt();}
}
function nativeHelp() {
  if(globalThis.location?.origin===TapLauncher.origin)
    return '위의 실행 / 전환 버튼으로 Windows 키보드를 선택하세요. 터치 로그와 실험 조건을 자동으로 연결합니다.';
  return directStudy?'실행 중인 키보드 앱에 자동 연결합니다. 앱을 바꿀 때는 현재 회차를 마치고 기존 앱을 종료하세요.':
    '위의 실행 / 전환 버튼으로 새 앱 제어 페이지를 여세요. 기존 앱을 직접 실행한 경우 ‘앱 직접 연결’, 파일 방식은 ‘터치 로그 연결’을 사용하세요.';
}
function paragraphPractice() {
  const index=paragraphPracticeIndex%mackenziePhrases.length;
  return {...paragraphPracticeDeck.peek(1)[0],index,total:mackenziePhrases.length};
}
function requestedParagraphs() {
  const count=$('paragraphCount').valueAsNumber;
  if(!Number.isSafeInteger(count) || count<1 || count>100) throw new Error('진행할 문단 수를 1~100 사이의 정수로 입력하세요.');
  return count;
}
function previewParagraph() {
  if(active || pendingStart || finalizing || !integrated() || homingMode()) return;
  const count=$('paragraphCount').valueAsNumber;
  $('paragraphPlan').textContent=Number.isSafeInteger(count) && count>=1 && count<=100 ?
    count+'문단 · 총 '+count*3+'문장 · 매 문단 시작 버튼으로 즉시 시작 · 문장 사이 3초 휴식':'문단 수를 1~100 사이의 정수로 입력하세요.';
  renderPrompt();
}
function calibration() {return {widthMm:browserConv()?browserDisplayWidthMm:touchLink.journal.meta?.widthMm,pitchMm:$('pitchMm').valueAsNumber};}
function prepareStudyRun() {
  const total=requestedParagraphs();
  const entries=experimentPhraseDeck.peek(total*3);
  return {id:id(),index:0,total,phraseOrder:'shuffled-cycle',
    paragraphs:Array.from({length:total},(_,i)=>entries.slice(i*3,i*3+3).map(e=>e.prompt)),
    phraseIndices:Array.from({length:total},(_,i)=>entries.slice(i*3,i*3+3).map(e=>e.sourceIndex))};
}
function prepareStudySource() {
  const code=$('studyCondition').value, c=P.conditions[code], settings=calibration();
  let g;
  if(browserConv()) {
    if(!conv.ready(settings)) throw new Error('아래 화면에서 ConvBoard 창을 전체 화면으로 여세요.');
    g=conv.geometry;
  } else {
    const status=nativeStudyStatus();
    if(!status.ok) throw new Error(status.message+' · '+(directStudy?c.keyboard+' 앱과 선택한 조건을 확인하세요.':c.keyboard+' 앱의 직접 연결 페이지를 열거나 터치 로그를 연결하세요.'));
    const meta=touchLink.journal.meta;
    // Native touch coordinates use physical pixels, independent of the upper browser's DPI/zoom.
    if(!Number.isSafeInteger(meta.widthPx) || meta.widthPx<=0)
      throw new Error('키보드 화면의 가로 해상도를 읽을 수 없습니다. 최신 키보드 앱을 실행하고 다시 연결하세요.');
    if(!Number.isFinite(settings.widthMm) || settings.widthMm<=0)
      throw new Error('키보드 앱의 화면 보정값(mm)이 없습니다. 최신 키보드 앱을 실행하고 다시 연결하세요.');
    g=P.geometry(meta.widthPx,settings.widthMm,settings.pitchMm,true,meta.pitchPx || null);
  }
  return {...c,touchSource:browserConv()?'browser-pointer':'windows-touch',condition:code,geometry:g};
}
function prepareParagraph(run) {
  const source=prepareStudySource(), g=source.geometry, sentences=run.paragraphs[run.index];
  return {...source,runId:run.id,number:run.index+1,count:run.total,phraseOrder:run.phraseOrder,
    home:[],phases:[],sentences:sentences.map((prompt,index)=>({
    index,sourceIndex:run.phraseIndices[run.index][index],prompt,text:'',cueMs:null,submittedMs:null})),index:0,restMs:P.restMs,startCountdownMs:0,homeTask:'none',
    restPolicy:'timed',displayWidthPx:g.widthPx,minDurationMs:P.minDurationMs,
    minPathMm:P.minPathMm,distanceDefinition:'sum of consecutive touch sample distances'};
}
function prepareStart(task,prompt,kind='paragraph') {
  pendingStart={[kind]:task,prompt,
    sourceSessionId:studyLink({[kind]:task}).journal.meta.sessionId};
  composing=false;$('typing').value='';
  conv.locked=browserTrial(pendingStart);conv.typing=false;conv.caps=false;
  setPhase('waiting');
  $('paragraphSettings').hidden=true;
  $('trialLabel').textContent=`TRIAL ${String(kind==='homing'?task.runTrial:nextTrialNumber()).padStart(2,'0')}`;
  $('elapsed').textContent='00:00.0';
  for(const name of ['wpm','accuracy','latency']) $(name).textContent='—';
  for(const name of ['restMetric','idleMetric']) $(name).textContent='0.0';
  $('physicalRest').textContent='— s';
  setCue('준비되면 시작 버튼을 눌러 주세요',kind==='homing'?'시작을 누르면 가운데에 글자 하나가 나타납니다. 키보드로 손을 옮겨 그 글자를 입력하세요.':'피험자가 시작을 누르면 바로 문장이 나타나고 기록을 시작합니다.','▶');
  $('countdown').textContent='';
  renderPrompt();renderRecords();$('begin').focus();
}
function cancelStart(message='') {
  if(pendingStart?.homing) markHomingRunEnd(message?'interrupted':'aborted');
  pendingStart=null;studyRun=null;homingRun=null;conv.locked=false;conv.typing=false;
  composing=false;$('typing').value='';$('countdown').textContent='';
  setPhase('ready');setupProtocol();renderRecords();
  if(message) startProblem(message);
  else setCue('시작을 취소했습니다','시작 대기 시간은 기록되지 않았습니다. 바로 연습하거나 로깅을 다시 시작할 수 있습니다.');
}
function startPreparedParagraph() {
  if(!pendingStart || phase!=='waiting') return;
  const participantStartPerf=performance.now();
  if(document.hidden) {cancelStart('실험 화면이 숨겨져 시작을 취소했습니다. 화면을 열고 다시 시작하세요.');return;}
  const prepared=pendingStart;
  try {
    // Recheck the keyboard at the participant's click; never record against a changed source.
    const task=prepared.homing?prepareHoming(homingRun):prepareParagraph(studyRun), journal=studyLink(prepared).journal;
    if(journal.meta.sessionId!==prepared.sourceSessionId || journal.integrityFault || journal.error || journal.ended)
      throw new Error('시작 대기 중 키보드 연결이 바뀌거나 끊겼습니다. 연결을 확인하고 다시 시작하세요.');
    prepared[prepared.homing?'homing':'paragraph']=task;
  } catch(error) {cancelStart(error.message);return;}
  pendingStart=null;
  beginRecording(prepared.paragraph,prepared.prompt,participantStartPerf,prepared.homing);
}
function paragraphProgress(p) {return '문단 '+p.number+' / '+p.count+' · 문장 '+(p.index+1)+' / '+p.sentences.length;}
function studyPhase(name,description) {
  const p=active.paragraph;
  const boundary={name,t:time(),sentence:p.index};
  p.phases.push(boundary);logEvent('phase_change',boundary);
  setPhase(name);conv.typing=name==='typing' && browserTrial(active);
  $('state').textContent=({inter_rest:'3초 휴식',typing:'문장 입력',fault:'수집 중단'})[name] || name;
  $('typing').readOnly=name==='typing' && browserTrial(active);
  $('typing').disabled=name!=='typing';$('rest').disabled=true;$('finish').disabled=true;
  $('countdown').textContent='';$('phraseLabel').textContent=paragraphProgress(p);
  setCue($('state').textContent,description);
  renderPrompt();
  return boundary.t;
}
function startParagraph() {
  const p=active.paragraph;
  studyTouchState={held:new Map(),lastSeq:-1,seeded:false};
  conv.locked=browserTrial(active);conv.caps=false;
  logEvent('keyboard_geometry',{geometry:p.geometry,keyboard:p.keyboard,surface:p.surface});
  $('paragraphSettings').hidden=true;
  showSentence();
}
function showSentence() {
  const p=active.paragraph, s=p.sentences[p.index];
  // A prepared run only previews its deck. Consume sentences when they are
  // actually shown, so failed starts and canceled waits do not skip phrases.
  if(s.cueMs===null) experimentPhraseDeck.take(1);
  const open=active.rests.at(-1);
  if(open && open.end===null) {open.end=time();logEvent('rest_end',{kind:open.kind,duration_ms:open.end-open.start});}
  active.prompt=s.prompt;active.text='';$('typing').value='';
  s.cueMs=studyPhase('typing','문장을 정확히 다 입력한 뒤 스페이스바로 넘기세요. Enter로도 제출할 수 있습니다.');
  if(active.cueMs===null) active.cueMs=s.cueMs;
  logEvent('typing_cue',{prompt:s.prompt});
  if(!browserTrial(active)) $('typing').focus();
  persist(active);
}
function submitSentence() {
  if(!active?.paragraph || phase!=='typing' || composing) return;
  const p=active.paragraph, s=p.sentences[p.index];
  commitText();s.text=active.text;s.submittedMs=time();logEvent('sentence_submit',{text:s.text});
  if(p.index+1===p.sentences.length) {finish();return;}
  p.index++;active.text='';active.prompt='';$('typing').value='';
  const start=studyPhase('inter_rest','3초 동안 쉬세요. 시간이 끝나면 다음 문장이 자동으로 나타납니다.');
  $('countdown').textContent='3.0';
  logEvent('rest_start',{kind:'inter_sentence',plannedMs:P.restMs});
  active.rests.push({start,end:null,kind:'inter_sentence'});
  persist(active);
}
function studyFault(message) {
  if(pendingStart) {cancelStart(message+' 준비를 취소했습니다. 연결을 확인하고 다시 시작하세요.');return;}
  if(active?.homing) {homingFault(message);return;}
  if(!active?.paragraph || phase==='fault') return;
  logEvent('touch_failure',{message});active.paragraph.failure=message;
  studyPhase('fault',message+' 중단을 눌러 현재 기록을 저장하세요.');persist(active);
}
function processStudyTouch() {
  if(!studyTask(active) || phase==='fault') return;
  const touch=active.touch, gate=studyTouchState;
  if(!touch) return;
  if((browserTrial(active) && (!conv.win || conv.win.closed)) ||
      (!browserTrial(active) && !touchLink.status().ok) || studyLink(active).journal.integrityFault || touch.invalidFromMs!=null) {
    studyFault('터치 연결 또는 시각 동기화가 끊겼습니다.');return;
  }
  if(!gate.seeded) {
    // A file flush may deliver pre-trial downs after the first browser poll.
    if(!touch.events.some(e=>e.type==='heartbeat' && e.t>=0 && e.t<=time())) return;
    for(const e of touch.seed) gate.held.set(e.id,e);
    gate.seeded=true;
  }
  for(const e of touch.events) {
    if(e.seq<=gate.lastSeq || e.t>time()) continue;
    gate.lastSeq=e.seq;
    if(['reset','gap','end','NATIVE_ERROR'].includes(e.type) || e.clockDrift) {
      studyFault('터치 원자료가 끊겼습니다.');return;
    }
    if(e.type==='down') {
      if(gate.held.has(e.id)) {studyFault('접촉 ID가 중복되었습니다.');return;}
      gate.held.set(e.id,e);
    }
    if(e.type==='up' && !gate.held.delete(e.id)) {studyFault('시작이 없는 접촉이 감지되었습니다.');return;}
  }
}
function advanceStudyTimer(now=time()) {
  if(!active?.paragraph || phase!=='inter_rest' || document.hidden) return;
  const left=Math.max(0,P.restMs-(now-active.paragraph.phases.at(-1).t));
  $('countdown').textContent=(left/1000).toFixed(1);
  if(left>0) return;
  showSentence();
}
function convKey(label,shift,caps,type,contactId) {
  const practicing=!active && !pendingStart && !finalizing && integrated() && !homingMode() && browserConv();
  if(!conv.typing || !practicing && (!studyTask(active) || phase!=='typing')) return;
  if(practicing && phase==='done') showPractice();
  const plain="`1234567890-=[]\\;',./", shifted='~!@#$%^&*()_+{}|:"<>?';
  let key=label;
  if(/^[a-z]$/.test(key)) key=shift!==caps?key.toUpperCase():key;
  else if(shift && key.length===1 && plain.includes(key)) key=shifted[plain.indexOf(key)];
  if(key==='Space') key=' ';
  if(active?.homing) {
    const character=Array.from(key).length===1 && !['↑','↓','←','→','⏻'].includes(key);
    logEvent(type,{key,code:label,typingKey:character,repeat:false,contactId});
    if(type==='keydown' && character) {$('typing').value=key;commitText('insertText');}
    return;
  }
  const arrows=['←','→','↑','↓'];
  const edit=['Backspace','Del','Enter'].includes(key) || key.length===1 && !['↑','↓','←','→','⏻'].includes(key);
  logEvent(type,{key,code:label,typingKey:edit,repeat:false,contactId});
  if(type!=='keydown') return;
  if(arrows.includes(key)) {
    const f=$('typing'),n=f.value.length;
    const caret=key==='←'?Math.max(0,f.selectionStart-1):key==='→'?Math.min(n,f.selectionEnd+1):key==='↑'?0:n;
    f.setSelectionRange(caret,caret);return;
  }
  if(!edit) return;
  if(key==='Enter') {if(practicing) nextPrompt();else submitSentence();return;}
  const field=$('typing');
  let start=field.selectionStart,end=field.selectionEnd;
  if(key===' ' && !shift && !composing && promptCompleteAtEnd(field,practicing?promptText():active.prompt)) {
    if(practicing) nextPrompt();else submitSentence();return;
  }
  const deleting=key==='Backspace'||key==='Del';
  if(deleting && start===end) {
    if(key==='Backspace') start=Math.max(0,start-1);
    else end=Math.min(field.value.length,end+1);
  }
  field.setRangeText(deleting?'':key,start,end,'end');
  commitText(deleting?(key==='Del'?'deleteContentForward':'deleteContentBackward'):'insertText');
  renderPrompt();
}
function initStudyUI() {
  const updateSetup=()=>{if(!launcherSwitching()){syncKeyboardCondition();setupProtocol();}};
  $('protocol').onchange=updateSetup;
  $('paragraphCount').oninput=previewParagraph;
  $('paragraphCount').onchange=previewParagraph;
  $('convSource').onchange=()=>{
    if(launcherSwitching()) return;
    if($('convSource').value==='browser') applyKeyboardCondition('convboard');
    updateSetup();
  };
  $('studyCondition').onchange=()=>{if(launcherSwitching())return;syncKeyboardCondition();$('mapCondition').value=$('studyCondition').value;setupProtocol();renderMaps();};
  $('condition').onchange=()=>{if(launcherSwitching())return;syncKeyboardCondition();setupProtocol();renderMaps();};
  $('openConv').onclick=()=>{
    if(active || pendingStart || finalizing || launcherSwitching()) return;
    try {const s=calibration();P.geometry(1000,s.widthMm,s.pitchMm,false);conv.open(s,convKey,studyFault);conv.typing=!homingMode() && !active && !pendingStart && !finalizing;}
    catch(e){notify(e.message);}
  };
  $('mapCondition').onchange=renderMaps;
  $('mapKind').onchange=renderMaps;
  $('mapFile').onchange=async e=>{
    const file=e.target.files[0];if(!file) return;
    try {
      const data=JSON.parse(await file.text());
      if(data.schema!=='tapboard-study/v1' || !Array.isArray(data.trials)) throw new Error('전체 JSON 파일을 선택하세요.');
      const trials=data.trials.filter(r=>r.paragraph);
      for(const r of trials) {
        if(!P.conditions[r.condition] || !Array.isArray(r.paragraph.phases) || !Array.isArray(r.paragraph.home) ||
          !Array.isArray(r.paragraph.geometry?.keys) || !(r.paragraph.geometry?.pitchPx>0) ||
          !(r.paragraph.geometry?.mmPerPx>0) || !Array.isArray(r.touch?.events) && r.status==='completed')
          throw new Error('문단 또는 좌표 정보가 올바르지 않습니다.');
      }
      importedMaps={name:file.name,trials};renderMaps();
    } catch(error) {notify(error.message);}
    e.target.value='';
  };
  $('localMaps').onclick=()=>{importedMaps=null;renderMaps();};
  for(const [button,canvas,kind] of [['saveHome','homeMap','home'],['saveStrokes','strokeMap','strokes']])
    $(button).onclick=()=>$(canvas).toBlob(blob=>{if(blob)download('tapboard-'+$('mapCondition').value+'-'+kind+'.png',blob,'image/png');});
  document.addEventListener('keydown',e=>{
    if(pendingStart) {if(e.target!==$('abort') && !(phase==='waiting' && e.target===$('begin'))) e.preventDefault();return;}
    if(!active?.paragraph || composing || e.isComposing || e.keyCode===229) return;
    if(phase==='typing' && !browserTrial(active) && e.target===$('typing')) {
      const space=e.key===' ' && !(e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) &&
        (promptCompleteAtEnd($('typing'),active.prompt) || e.repeat && $('typing').value==='');
      if(e.key==='Enter' || space) {e.preventDefault();if(!e.repeat) submitSentence();}
    } else if(phase!=='typing' && e.target!==$('abort')) e.preventDefault();
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden && pendingStart) cancelStart('실험 화면이 숨겨져 시작을 취소했습니다. 화면을 열고 다시 시작하세요.');
    if(document.hidden && studyTask(active)) studyFault('실험 화면이 숨겨졌습니다.');
  });
  window.addEventListener('pagehide',()=>{if(conv.win && !conv.win.closed) conv.win.close();});
  setupProtocol();
  initLauncherUI();
}
