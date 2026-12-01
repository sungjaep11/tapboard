const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Client,condition,origin}=require('../dist/launcher.js');
const state=(keyboard='tapboard',extra={})=>({keyboard,ready:!!keyboard,switching:false,error:null,...extra});
const reply=(body,status=200)=>({ok:status===200,status,json:async()=>body});

test('native switching preserves film or bare-glass condition across both keyboards',()=>{
  for(const code of ['A','C']) {
    assert.equal(condition('tapboard',code),'C');assert.equal(condition('convboard',code),'A');
  }
  for(const code of ['B','D']) {
    assert.equal(condition('tapboard',code),'D');assert.equal(condition('convboard',code),'B');
  }
});

test('switch requests are serialized and remain locked until touch synchronization finishes',async()=>{
  const calls=[],applied=[];let respond,finishSync;
  const client=new Client({origin,request:async(path,options)=>{
    calls.push({path,options});
    if(options.method==='GET')return reply(state());
    return new Promise(resolve=>{respond=resolve;});
  },onReady:async keyboard=>{
    applied.push(keyboard);
    if(keyboard==='convboard')await new Promise(resolve=>{finishSync=resolve;});
  }});
  assert.equal(client.blocksStart,true);
  await client.refresh(true);
  assert.equal(client.synced,true);
  const first=client.switchTo('convboard');
  assert.equal(client.busy,true);assert.equal(client.blocksStart,true);
  assert.equal(await client.switchTo('tapboard'),false);
  await client.refresh(true);
  assert.equal(calls.length,2);
  respond(reply(state('convboard')));
  await Promise.resolve();await Promise.resolve();await Promise.resolve();await Promise.resolve();
  assert.equal(client.blocksStart,true);
  assert.equal(typeof finishSync,'function');
  finishSync();assert.equal(await first,true);
  assert.equal(client.busy,false);assert.equal(client.blocksStart,false);
  assert.deepEqual(applied,['tapboard','convboard']);
  assert.equal(calls[1].path,'/launcher/switch/convboard');
  assert.equal(calls[1].options.headers['X-TapBoard-Study'],'1');
  assert.equal(calls[1].options.method,'POST');
  assert.equal(calls[1].options.credentials,'same-origin');
});

test('waiting, countdown, active and finalizing guards never send a switch or external launch',async()=>{
  let locked=false,calls=0,opens=0;
  const client=new Client({origin,locked:()=>locked,request:async()=>{calls++;return reply(state());}});
  await client.refresh(true);
  const external=new Client({origin:'file://',locked:()=>locked,openUri:()=>opens++});
  for(const phase of ['waiting','countdown','typing','rest','finalizing']) {
    locked=true;
    assert.equal(await client.switchTo('convboard'),false,phase);
    assert.equal(await external.switchTo('convboard'),false,phase);
    external.open();await client.refresh(true);
  }
  assert.equal(calls,1);assert.equal(opens,0);
});

test('409 polls status at bounded intervals and never automatically retries the switch',async()=>{
  let now=0,gets=0,posts=0;
  const client=new Client({origin,now:()=>now,request:async(path,options)=>{
    if(options.method==='POST') {posts++;return reply(state('tapboard',{ready:false,switching:true}),409);}
    gets++;return reply(state(gets===1?'tapboard':'convboard'));
  }});
  await client.refresh(true);
  assert.equal(await client.switchTo('convboard'),false);
  assert.equal(client.operation,null);assert.equal(client.busy,true);
  for(let i=0;i<10;i++)await client.refresh();
  assert.equal(gets,1);
  now=3000;await client.refresh();
  assert.equal(client.busy,false);assert.equal(client.appliedKeyboard,'convboard');
  assert.equal(posts,1);assert.equal(gets,2);
});

test('failed launch and failed touch verification allow manual retry without claiming readiness',async()=>{
  let posts=0,verify=true;
  const client=new Client({origin,request:async(path,options)=>{
    if(options.method==='POST' && ++posts===1)return reply(state(null,{error:'실행 파일을 찾을 수 없습니다.'}),503);
    return reply(state('tapboard'));
  },onReady:async()=>{if(!verify)throw new Error('새 키보드 터치 연결을 확인하지 못했습니다.');}});
  await client.refresh(true);
  assert.equal(await client.switchTo('tapboard'),false);
  assert.equal(client.busy,false);assert.equal(client.blocksStart,true);
  assert.match(client.message(),/실행 파일/);
  verify=false;assert.equal(await client.switchTo('tapboard'),false);
  assert.equal(client.busy,false);assert.match(client.message(),/터치 연결/);
  verify=true;assert.equal(await client.switchTo('tapboard'),true);
  assert.equal(client.blocksStart,false);assert.equal(client.state.error,null);
});

test('file and legacy pages only request custom URIs and never fetch helper status cross-origin',async()=>{
  for(const pageOrigin of ['null','http://127.0.0.1:47831','https://example.test']) {
    const opened=[],client=new Client({origin:pageOrigin,request:async()=>{throw new Error('Unexpected network request');},openUri:uri=>opened.push(uri)});
    await client.refresh(true);
    await client.switchTo('convboard');await client.switchTo('tapboard');client.open();
    assert.deepEqual(opened,['tapboard-study://convboard/','tapboard-study://tapboard/','tapboard-study://open/']);
    assert.equal(client.state.ready,false);assert.equal(client.synced,false);
    assert.match(client.message(),/Enable-HTML-Launcher\.cmd/);
  }
});

test('default external launch uses the current page without opening a blank tab',async()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  const opened=[];
  const context=vm.createContext({
    location:{assign:uri=>opened.push(uri)},
    open:()=>assert.fail('External app launch must not create a browser tab')
  });
  vm.runInContext(fs.readFileSync(require.resolve('../dist/launcher.js'),'utf8'),context);
  const client=new context.TapLauncher.Client({origin:'null'});
  await client.switchTo('convboard');await client.switchTo('tapboard');client.open();
  assert.deepEqual(opened,['tapboard-study://convboard/','tapboard-study://tapboard/','tapboard-study://open/']);
  assert.equal(client.state.ready,false);
  assert.match(client.message(),/반응이 없으면/);
});

test('initial unavailable helper status is recoverable on a later bounded poll',async()=>{
  let now=0,calls=0;
  const client=new Client({origin,now:()=>now,request:async()=>{
    if(++calls===1)throw new Error('연결 실패');
    return reply(state('convboard'));
  }});
  await client.refresh(true);
  assert.equal(client.initialized,true);assert.equal(client.busy,false);assert.equal(client.synced,false);
  await client.refresh();assert.equal(calls,1);
  now=3000;await client.refresh();assert.equal(client.synced,true);assert.equal(client.appliedKeyboard,'convboard');
});
