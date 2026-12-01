(function(root) {
  'use strict';
  const origin='http://127.0.0.1:47832';
  const names={tapboard:'TapBoard+',convboard:'ConvBoard'};
  function condition(keyboard,current) {
    const film=current==='B' || current==='D';
    return keyboard==='convboard'?(film?'B':'A'):(film?'D':'C');
  }
  class Client {
    constructor(options={}) {
      this.enabled=options.origin===origin;
      this.request=options.request || ((path,init)=>root.fetch(path,init));
      this.locked=options.locked || (()=>false);
      this.onChange=options.onChange || (()=>{});
      this.onReady=options.onReady || (async()=>{});
      // Windows handles this protocol. Opening a new tab leaves about:blank
      // behind, especially when the launcher has not been installed yet.
      this.openUri=options.openUri || (uri=>root.location.assign(uri));
      this.now=options.now || (()=>Date.now());
      this.state={keyboard:null,ready:false,switching:false,error:null};
      this.initialized=!this.enabled;
      this.synced=false;this.appliedKeyboard=null;this.operation=null;this.checking=false;this.synchronizing=false;
      this.nextPoll=0;this.externalRequested=false;
    }
    get busy() {return this.enabled && (!this.initialized || !!this.operation || this.synchronizing || this.state.switching);}
    get blocksStart() {return this.enabled && (this.busy || !this.state.ready || !this.synced);}
    async read(path,method='GET') {
      const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),method==='POST'?30000:3000);
      try {
        const response=await this.request(path,{method,headers:{'X-TapBoard-Study':'1'},cache:'no-store',credentials:'same-origin',signal:controller.signal});
        const state=await response.json();
        if(!state || ![null,'tapboard','convboard'].includes(state.keyboard) || typeof state.ready!=='boolean' || typeof state.switching!=='boolean' || state.error!==null && typeof state.error!=='string')
          throw new Error('앱 제어 응답이 올바르지 않습니다. 실행 도구를 다시 설치하세요.');
        if(!response.ok && response.status!==409 && response.status!==503) throw new Error('앱 제어 응답 오류 ('+response.status+')');
        if(!response.ok && !state.error && !state.switching) state.error='키보드를 실행하지 못했습니다. 다시 시도하세요.';
        return state;
      } finally {clearTimeout(timeout);}
    }
    async accept(state) {
      this.state=state;
      if(!state.ready || state.switching || !state.keyboard || this.appliedKeyboard!==state.keyboard) this.synced=false;
      this.onChange();
      if(!state.ready || state.switching || !state.keyboard || this.locked()) return;
      if(this.synced && this.appliedKeyboard===state.keyboard) return;
      this.synchronizing=true;this.synced=false;this.onChange();
      try {
        await this.onReady(state.keyboard);
        this.appliedKeyboard=state.keyboard;this.synced=true;
      } finally {this.synchronizing=false;}
    }
    fail(error) {
      this.synced=false;
      this.state={...this.state,ready:false,switching:false,error:error.name==='AbortError'?
        '앱 제어 응답을 기다리다 시간이 초과되었습니다. 상태를 확인하거나 다시 시도하세요.':error.message || '앱 제어 도구에 연결하지 못했습니다. 앱 제어 페이지를 다시 여세요.'};
    }
    async refresh(force=false) {
      if(!this.enabled || this.operation || this.checking || this.locked() || !force && this.now()<this.nextPoll) return;
      this.checking=true;this.nextPoll=this.now()+3000;this.onChange();
      try {await this.accept(await this.read('/launcher/status'));}
      catch(error) {this.fail(error);}
      finally {this.checking=false;this.initialized=true;this.onChange();}
    }
    switchTo(keyboard) {
      if(!Object.hasOwn(names,keyboard) || this.locked() || this.busy || this.checking) return Promise.resolve(false);
      if(!this.enabled) {
        this.openUri('tapboard-study://'+keyboard+'/');
        this.externalRequested=true;this.onChange();return Promise.resolve(true);
      }
      this.synced=false;this.state={...this.state,ready:false,error:null};
      // Set the lock before the fetch starts; duplicate clicks never queue another switch.
      this.operation=Promise.resolve().then(async()=>{
        try {await this.accept(await this.read('/launcher/switch/'+keyboard,'POST'));return this.synced;}
        catch(error) {this.fail(error);return false;}
        finally {this.operation=null;this.initialized=true;this.nextPoll=this.now()+3000;this.onChange();}
      });
      this.onChange();return this.operation;
    }
    open() {
      if(this.locked() || this.busy) return;
      this.openUri('tapboard-study://open/');this.externalRequested=true;this.onChange();
    }
    message() {
      if(!this.enabled) return this.externalRequested?'브라우저의 StudyLauncher 열기를 허용하세요. 반응이 없으면 tapboard-test.html 옆의 Enable-HTML-Launcher.cmd를 한 번 실행한 뒤 다시 누르세요.':'처음 사용한다면 Enable-HTML-Launcher.cmd를 한 번 실행하세요.';
      if(!this.initialized) return '앱 제어 도구에 연결 중…';
      if(this.operation || this.state.switching) return '키보드 앱을 전환하고 있습니다…';
      if(this.synchronizing) return '새 키보드의 터치 연결을 확인하고 있습니다…';
      if(this.state.error) return this.state.error;
      return this.state.ready && this.synced?names[this.state.keyboard]+' 실행 중 · 전환 가능':'실행할 키보드를 선택하세요.';
    }
  }
  root.TapLauncher={Client,condition,names,origin};
  if(typeof module!=='undefined') module.exports=root.TapLauncher;
})(typeof window!=='undefined'?window:globalThis);

let nativeLauncher=null;
function launcherSwitching() {return !!nativeLauncher?.busy;}
function launcherBlocksStart() {
  return launcherSwitching() || !!nativeLauncher?.blocksStart && (integrated()?!browserConv():$('touchEnabled').checked);
}
function renderLauncherControls() {
  if(!nativeLauncher) return;
  const locked=!!active || !!pendingStart || finalizing || loadingRecords || nativeLauncher.busy || nativeLauncher.checking;
  for(const name of ['launchConvboard','launchTapboard','openLauncher']) $(name).disabled=locked;
  $('openLauncher').hidden=nativeLauncher.enabled;
  $('launcherStatus').textContent=nativeLauncher.message();
  $('launcherStatus').classList.toggle('connected',nativeLauncher.enabled && nativeLauncher.synced && nativeLauncher.state.ready);
  $('launcherHint').textContent=nativeLauncher.enabled?
    '회차를 완료하거나 중단한 뒤 키보드를 전환하세요. 연결을 확인하면 실험 조건이 자동으로 맞춰집니다.':
    'tapboard-test.html 옆의 Enable-HTML-Launcher.cmd를 한 번 실행하세요. Windows 앱 ZIP을 받았다면 압축을 모두 푼 폴더에서 실행하세요. 연결 후에는 버튼으로 보드를 열 수 있습니다. 이 페이지의 기록은 여기 보관됩니다.';
}
async function selectNativeKeyboard(keyboard) {
  if(active || pendingStart || finalizing) throw new Error('진행 중인 회차를 먼저 완료하거나 중단하세요.');
  if(touchLink.busy) await touchLink.busy;
  touchLink.journal=new T.Journal();touchLink.failure=null;touchLink.discontinuity=false;
  await touchLink.poll();
  if(!touchLink.status().ok || touchLink.journal.meta?.keyboard!==TapLauncher.names[keyboard])
    throw new Error('새 키보드의 터치 연결을 확인하지 못했습니다. 앱 상태를 확인하거나 다시 전환하세요.');
  if(conv.win && !conv.win.closed) conv.win.close();
  conv.win=null;conv.typing=false;conv.locked=false;
  const code=TapLauncher.condition(keyboard,$('studyCondition').value);
  $('studyCondition').value=code;$('mapCondition').value=code;$('convSource').value='native';
  $('condition').value=keyboard==='convboard'?(code==='B'?'ConvBoard · 필름':'ConvBoard'):(code==='D'?'Tapboard+ · Overlay':'Tapboard+');
  $('touchEnabled').checked=true;
  studyRun=null;setupProtocol();renderTouchStatus();renderMaps();
}
function initLauncherUI() {
  if(nativeLauncher) return;
  nativeLauncher=new TapLauncher.Client({origin:globalThis.location?.origin,
    locked:()=>!!active || !!pendingStart || finalizing || loadingRecords,
    onReady:selectNativeKeyboard,onChange:()=>{setPhase(phase);renderLauncherControls();}});
  $('launchConvboard').onclick=()=>nativeLauncher.switchTo('convboard');
  $('launchTapboard').onclick=()=>nativeLauncher.switchTo('tapboard');
  $('openLauncher').onclick=()=>nativeLauncher.open();
  renderLauncherControls();
  setInterval(()=>nativeLauncher.refresh(),3000);
}
