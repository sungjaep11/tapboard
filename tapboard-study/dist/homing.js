// One character per trial. A participant click reveals the target; the first
// committed character ends the trial, including an incorrect response.
let homingRun=null, homingFeedback=null;
function prepareHomingRun() {
  const total=$('homingCount').valueAsNumber;
  if(!Number.isSafeInteger(total) || total<1 || total>520)
    throw new Error('시행 수를 1~520 사이의 정수로 입력하세요.');
  const characters=$('homingCharacters').value.replace(/\s/g,'');
  if(!/^[a-z]+$/.test(characters)) throw new Error('사용할 글자는 영문 소문자 a–z로 입력하세요. 공백으로 구분할 수 있습니다.');
  const alphabet=[...new Set(characters)], deck=new TapPhraseDeck(alphabet);
  return {id:id(),trial:nextTrialNumber(),index:0,total,alphabet,targets:Array.from({length:total},()=>deck.take(1)[0].prompt)};
}
function prepareHoming(run) {
  return {...prepareStudySource(),runId:run.id,runTrial:run.trial,number:run.index+1,count:run.total,
    alphabet:run.alphabet,target:run.targets[run.index],targetOrder:'shuffled-cycle',
    response:null,responseMs:null,correct:null,startCountdownMs:0,
    responsePolicy:'first-committed-character',sourceSessionId:(browserConv()?conv:touchLink).journal.meta.sessionId,phases:[]};
}
function setupHomingUI() {
  const on=homingMode();
  $('homingStage').hidden=!on;$('homingMetrics').hidden=!on;$('typingMetrics').hidden=on;
  for(const name of ['prompt','promptInstruction','typingProgress','inputCaption']) $(name).hidden=on;
  $('typing').classList.toggle('homing-input',on);
  $('typing').ariaLabel=on?'가운데에 표시된 글자 입력':'따라 치기';
  $('rest').hidden=on;$('finish').hidden=on;
  if(!on && !active && !pendingStart) {homingRun=null;homingFeedback=null;}
  renderHomingMetrics();
}
function renderHoming() {
  const h=active?.homing ?? pendingStart?.homing;
  $('homingTarget').textContent=active?.homing && phase==='typing'?active.homing.target:'·';
  $('phraseLabel').textContent=h?`HOMING · ${h.number} / ${h.count}`:'한 글자 HOMING';
  const previous=homingFeedback;
  $('homingFeedback').textContent=previous?
    `${previous.homing.number}번째 · ${previous.prompt} → ${previous.text===' '?'Space':previous.text||'미입력'} · ${previous.homing.correct===null?'중단':previous.homing.correct?'정답':'오답'}${previous.homing.responseMs===null?'':' · '+fmt(previous.homing.responseMs-previous.cueMs,0)+' ms'}`:
    active?.homing?'영문 입력 상태에서 글자 하나를 입력하세요.':'시작을 누르면 글자가 나타납니다.';
  renderHomingMetrics();
}
function startHoming() {
  const h=active.homing;
  homingFeedback=null;
  studyTouchState={held:new Map(),lastSeq:-1,seeded:false};
  conv.locked=browserTrial(active);conv.caps=false;
  $('typing').value='';$('typing').readOnly=browserTrial(active);
  setPhase('typing');conv.typing=browserTrial(active);
  $('rest').disabled=true;$('finish').disabled=true;
  logEvent('keyboard_geometry',{geometry:h.geometry,keyboard:h.keyboard,surface:h.surface});
  renderHoming();
  // This timestamp marks the synchronous DOM reveal, not the preceding setup
  // or a timed countdown. Physical display scan-out is not measured here.
  active.cueMs=time();h.phases.push({name:'typing',t:active.cueMs});
  logEvent('homing_cue',{target:h.target,t:active.cueMs});
  setCue('표시된 글자를 입력하세요','키보드로 손을 옮겨 입력하세요. 첫 글자를 입력하면 정답 여부와 시간이 자동 저장됩니다.','→');
  if(!browserTrial(active)) $('typing').focus();
}
function homingFault(message) {
  if(!active?.homing || phase==='fault') return;
  active.homing.failure=message;active.homing.phases.push({name:'fault',t:time()});
  logEvent('touch_failure',{message});conv.typing=false;
  setPhase('fault');$('typing').disabled=true;$('rest').disabled=true;$('finish').disabled=true;
  $('state').textContent='수집 중단';
  setCue('수집이 중단되었습니다',message+' 중단을 눌러 현재 기록을 저장하세요.');
  renderHoming();persist(active);
}
function acceptHomingText(inputType) {
  const trial=active, h=trial?.homing;
  if(!h || phase!=='typing' || composing || h.responseMs!==null) return;
  const next=$('typing').value.normalize('NFC');
  if(!next) return;
  if(Array.from(next).length!==1 || !['insertText','insertCompositionText','insertFromComposition','compositionend'].includes(inputType)) {
    logEvent('homing_input_rejected',{inputType,value:next});$('typing').value='';return;
  }
  const journal=studyLink(trial).journal;
  if(document.hidden || (!browserTrial(trial) && !nativeStudyStatus().ok) || journal.meta.sessionId!==h.sourceSessionId || journal.integrityFault || journal.error || journal.ended) {
    homingFault('화면 또는 키보드 연결 상태가 바뀌었습니다.');return;
  }
  const now=time();
  logEvent('text_commit',{inputType,before:'',after:next,added:1,removed:0,t:now});
  trial.text=next;h.response=next;h.responseMs=now;h.correct=next===h.target;
  logEvent('homing_response',{target:h.target,response:next,correct:h.correct,response_ms:now-trial.cueMs,t:now});
  finish();
}
function homingMetrics(trial,now,touch) {
  const h=trial.homing, cue=trial.cueMs, end=h.responseMs ?? now;
  const contact=cue===null?null:trial.touch?.events?.find(e=>e.type==='down' && e.t>=cue && e.t<=end && P.withinKeyboard(h.geometry,e));
  const covered=contact && touch.touch_coverage_intervals?.some(([a,b])=>a<=cue && b>=contact.t);
  return {homing_target:h.target,homing_response:h.response,homing_correct:h.correct,
    homing_response_ms:cue!==null && h.responseMs!==null?h.responseMs-cue:null,
    homing_first_touch_ms:covered && trial.touchClockIssue==null?contact.t-cue:null,
    accuracy_pct:h.correct===null?null:h.correct?100:0,error_rate_pct:h.correct===null?null:h.correct?0:100,
    exact_match:h.correct,wpm:null,cpm:null};
}
function renderHomingMetrics() {
  if(!homingMode()) return;
  const trial=active?.homing?active:homingFeedback;
  const m=trial?summary(trial,trial.endMs ?? time()):null;
  $('homingResponse').textContent=fmt(m?.homing_response_ms,0);
  $('homingCorrect').textContent=!trial || trial.homing.correct===null?'—':trial.homing.correct?'정답':'오답';
  $('homingFirstTouch').textContent=fmt(m?.homing_first_touch_ms,0);
  const runId=homingRun?.id ?? trial?.homing.runId;
  const answered=records.filter(r=>runId && r.homing?.runId===runId && r.status==='completed' && r.homing.correct!==null);
  const correct=answered.filter(r=>r.homing.correct);
  const average=rows=>rows.length?rows.reduce((sum,r)=>sum+r.homing.responseMs-r.cueMs,0)/rows.length:null;
  $('homingRunAccuracy').textContent=answered.length?fmt(correct.length/answered.length*100):'—';
  $('homingRunMean').textContent=fmt(average(correct),0);
  $('homingRunSummary').textContent=`이번 묶음 ${answered.length} / ${homingRun?.total ?? trial?.homing.count ?? 0} 시행 완료 · 정답 ${correct.length} · 오답 ${answered.length-correct.length} · 전체 평균 ${fmt(average(answered),0)} ms`;
}
function finishHoming(ended,status) {
  homingFeedback=ended;
  if(status==='completed' && ended.metrics.touch_quality==='complete' && homingRun && homingRun.index+1<homingRun.total) {
    homingRun.index++;
    start();
    if(pendingStart) {renderHoming();return;}
    const message=$('cueText').textContent;
    markHomingRunEnd('interrupted');
    homingRun=null;setPhase('done');setupProtocol();renderRecords();startProblem(message);return;
  }
  markHomingRunEnd(status!=='completed'?'aborted':ended.homing.number===ended.homing.count?'completed':'interrupted');
  homingRun=null;setPhase('done');setupProtocol();renderRecords();renderHoming();
  setCue(status==='completed'?'한 글자 homing 완료':'한 글자 homing 중단',
    status==='completed' && ended.homing.number===ended.homing.count?'설정한 시행을 모두 마쳤습니다. 요약 CSV 또는 전체 JSON으로 내보낼 수 있습니다.':
      '현재까지의 기록을 저장했습니다. 설정과 연결 상태를 확인한 뒤 새 묶음을 시작하세요.','✓');
}
function markHomingRunEnd(status) {
  if(!homingRun) return;
  const last=records.findLast(r=>r.homing?.runId===homingRun.id);
  if(!last) return;
  last.homing.runStatus=status;last.homing.runEndedAt=new Date().toISOString();
  persist(last);
}
// Keep the original, independently clocked samples intact. The list and summary
// operate on runs, including runs saved by earlier versions of the page.
function groupedRecords(source=records) {
  const rows=[], groups=new Map();
  for(const record of source) {
    if(!record.homing) {rows.push(record);continue;}
    const key=record.homing.runId || record.id;
    if(!groups.has(key)) {
      const group={homingGroup:true,members:[]};groups.set(key,group);rows.push(group);
    }
    groups.get(key).members.push(record);
  }
  for(const group of groups.values()) {
    const members=group.members.sort((a,b)=>a.homing.number-b.homing.number || a.startedUnix-b.startedUnix);
    const first=members[0], last=members.at(-1), planned=Math.max(...members.map(r=>r.homing.count||1));
    const answered=members.filter(r=>r.status==='completed' && typeof r.homing.correct==='boolean');
    const completeNumbers=new Set(answered.map(r=>r.homing.number));
    const complete=Array.from({length:planned},(_,i)=>i+1).every(n=>completeNumbers.has(n));
    const live=!!homingRun && homingRun.id===first.homing.runId;
    const status=live?'running':last.homing.runStatus ?? (members.some(r=>r.status==='aborted')?'aborted':complete?'completed':'interrupted');
    const samples=members.map(r=>r.metrics || summary(r));
    const finite=values=>values.filter(Number.isFinite);
    const sum=key=>{const values=finite(samples.map(m=>m[key]));return values.length?values.reduce((a,b)=>a+b,0):null;};
    const mean=values=>{values=finite(values);return values.length?values.reduce((a,b)=>a+b,0)/values.length:null;};
    const responses=answered.map(r=>r.homing.responseMs-r.cueMs);
    const correct=answered.filter(r=>r.homing.correct);
    const quality=samples.every(m=>m.touch_quality==='complete')?'complete':samples.some(m=>['complete','partial'].includes(m.touch_quality))?'partial':'missing';
    Object.assign(group,{id:first.id,trial:first.homing.runTrial ?? first.trial,participant:first.participant,
      schema:first.schema,version:first.version,sessionId:first.sessionId,protocol:'homing',condition:first.condition,
      block:first.block,kind:first.kind,language:first.language,notes:[...new Set(members.map(r=>r.notes).filter(Boolean))].join('\n'),
      config:first.config,timezone:first.timezone,startedAt:first.startedAt,startedUnix:first.startedUnix,
      endedAt:live?null:last.homing.runEndedAt ?? last.endedAt,status,
      prompt:members.map(r=>r.prompt).join(' '),text:members.map(r=>r.text).join(' '),phraseOrder:first.phraseOrder,
      homing:{...first.homing,number:null,count:planned,target:null,response:null,correct:null,responseMs:null},
      metrics:{homing_planned_count:planned,homing_recorded_count:members.length,homing_answered_count:answered.length,
        homing_correct_count:correct.length,homing_error_count:answered.length-correct.length,
        homing_unanswered_count:members.length-answered.length,accuracy_pct:answered.length?correct.length/answered.length*100:null,
        homing_response_ms:mean(responses),homing_mean_correct_response_ms:mean(correct.map(r=>r.homing.responseMs-r.cueMs)),
        homing_first_touch_ms:mean(samples.map(m=>m.homing_first_touch_ms)),
        first_key_after_cue_ms:mean(samples.map(m=>m.first_key_after_cue_ms)),wpm:null,cpm:null,
        duration_ms:sum('duration_ms'),instructed_rest_ms:sum('instructed_rest_ms'),physical_rest_ms:sum('physical_rest_ms'),
        physical_contact_ms:sum('physical_contact_ms'),touch_quality:quality}});
  }
  return rows;
}
const recordMembers=record=>record.homingGroup?record.members:[record];
function homingRunExport(group) {
  return {run_id:group.homing.runId,trial:group.trial,participant:group.participant,condition:group.condition,
    block:group.block,kind:group.kind,status:group.status,started_at:group.startedAt,ended_at:group.endedAt,
    trial_ids:group.members.map(r=>r.id),...group.metrics};
}
function showHomingGroupDetail(group) {
  const body=$('detailBody'),m=group.metrics;body.replaceChildren();
  const title=document.createElement('p');title.className='muted-text';
  title.textContent=`${group.participant} · ${group.trial}회차 · ${group.condition} · 한 글자 homing · ${m.homing_answered_count} / ${m.homing_planned_count} 시행 완료`;
  body.append(title);
  const grid=document.createElement('div');grid.className='detail-grid';
  for(const [name,value] of [['정확도',fmt(m.accuracy_pct)+'%'],['정답 / 오답',`${m.homing_correct_count} / ${m.homing_error_count}`],
    ['평균 입력 반응시간',fmt(m.homing_response_ms,0)+' ms'],['정답 평균 입력시간',fmt(m.homing_mean_correct_response_ms,0)+' ms'],
    ['평균 첫 접촉 시간',fmt(m.homing_first_touch_ms,0)+' ms'],['미응답 시행',String(m.homing_unanswered_count)]]) {
    const line=document.createElement('div'),label=document.createElement('span'),valueNode=document.createElement('b');
    label.textContent=name;valueNode.textContent=value;line.append(label,valueNode);grid.append(line);
  }
  body.append(grid);
  const hint=document.createElement('p');hint.className='muted-text';
  hint.textContent='입력 반응시간 평균은 정답과 오답을 포함합니다. 미응답은 정확도와 입력시간 평균에서 제외합니다. 각 시행의 원자료에서 개별 측정값을 확인할 수 있습니다.';body.append(hint);
  const scroll=document.createElement('div');scroll.className='table-scroll';
  const table=document.createElement('table'),head=document.createElement('thead'),headers=document.createElement('tr'),tbody=document.createElement('tbody');
  for(const label of ['시행','목표','입력','결과','입력 반응시간','첫 접촉','상세']) {
    const cell=document.createElement('th');cell.textContent=label;headers.append(cell);
  }
  head.append(headers);table.append(head,tbody);
  for(const r of group.members) {
    const metrics=r.metrics || summary(r),row=document.createElement('tr');
    const values=[r.homing.number,r.prompt,r.text===' '?'Space':r.text||'—',r.status==='running'?'진행 중':r.homing.correct===null?'미응답':r.homing.correct?'정답':'오답',
      fmt(metrics.homing_response_ms,0)+' ms',fmt(metrics.homing_first_touch_ms,0)+' ms'];
    for(const value of values) {const cell=document.createElement('td');cell.textContent=value;row.append(cell);}
    const cell=document.createElement('td'),button=document.createElement('button');button.className='text-button';button.textContent='원자료';
    button.onclick=()=>showDetail(r);cell.append(button);row.append(cell);tbody.append(row);
  }
  scroll.append(table);body.append(scroll);$('detail').showModal();
}
