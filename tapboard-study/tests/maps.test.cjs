const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const P=require('../dist/paragraph.js');

function canvas() {
  const calls=[],ctx={};
  for(const name of ['fillRect','strokeRect','beginPath','arc','fill','stroke','moveTo','lineTo','fillText','save','restore','rect','clip'])
    ctx[name]=(...args)=>calls.push([name,...args]);
  return {width:1050,height:385,hidden:false,calls,getContext:()=>ctx};
}
function maps(records=[]) {
  const elements=new Map();
  const $=id=>{if(!elements.has(id))elements.set(id,{value:'',hidden:false,textContent:''});return elements.get(id);};
  for(const id of ['homeMap','strokeMap'])elements.set(id,canvas());
  $('mapCondition').value='C';$('mapKind').value='measured';
  const context=vm.createContext({$,TapParagraph:P,active:null,pendingStart:null,finalizing:false,records});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../dist/maps.js'),'utf8'),context);
  return {context,$,run:code=>vm.runInContext(code,context)};
}
function sampleTrial() {
  const g=P.geometry(1920,300,19.5,true,125);
  const f=g.keys.find(k=>k.label==='f'), inside={x:f.x+f.w/2,y:f.y+f.h/2};
  delete g.recordingBounds; // Existing exports predate the admission policy marker.
  const outside={x:inside.x,y:1500};
  return {condition:'C',kind:'measured',status:'completed',
    paragraph:{geometry:g,home:[{...inside,target:'f'},{...outside,target:'j'}],phases:[{name:'typing',t:0,sentence:0}]},
    touch:{events:[
      {type:'down',t:0,id:1,...outside},{type:'move',t:200,id:1,...inside},{type:'up',t:600,id:1,x:inside.x+20,y:inside.y},
      {type:'down',t:700,id:2,...inside},{type:'move',t:900,id:2,x:inside.x+30,y:inside.y},{type:'up',t:1300,id:2,...inside}
    ]},metrics:{touch_quality:'complete',touch_coverage_intervals:[[0,2000]]}};
}

for(const imported of [false,true])test((imported?'imported':'local')+' historical maps exclude outside-origin contacts without changing raw records',()=>{
  const trial=sampleTrial(),before=JSON.stringify(trial),page=maps(imported?[]:[trial]);
  page.context.trial=trial;
  if(imported) page.run("importedMaps={name:'old-records.json',trials:[trial]}");
  page.run('renderMaps()');
  assert.equal(page.$('maps').hidden,false);
  assert.equal(page.$('homeMap').calls.filter(c=>c[0]==='arc').length,1);
  assert.equal(page.$('strokeMap').calls.filter(c=>c[0]==='moveTo').length,1);
  assert.match(page.$('mapStatus').textContent,/제외/);
  assert.match(page.$('mapStatus').textContent,/키보드/);
  assert.equal(JSON.stringify(trial),before,'display filtering must not rewrite recorded data');
  assert.equal(page.$('mapSource').textContent,imported?'old-records.json':'현재 브라우저 기록');
});

test('outside-only historical home contacts hide the old home plot and explain exclusion',()=>{
  const trial=sampleTrial();trial.paragraph.home=[trial.paragraph.home[1]];
  const page=maps([trial]);page.run('renderMaps()');
  for(const id of ['homeMapTitle','homeMap','saveHome']) assert.equal(page.$(id).hidden,true,id);
  assert.equal(page.$('homeMap').calls.filter(c=>c[0]==='arc').length,0);
  assert.match(page.$('mapStatus').textContent,/제외/);
});

test('filtering an outside F point preserves the surviving J target rather than relabeling it',()=>{
  const trial=sampleTrial();
  trial.paragraph.home[0].target='j';trial.paragraph.home[1].target='f';
  const page=maps([trial]);
  page.run("let displayedTargets;const originalDraw=drawStudyMap;drawStudyMap=(canvas,plots,kind,title)=>{if(kind==='home')displayedTargets=plots.flatMap(p=>p.home.map(h=>h.target));originalDraw(canvas,plots,kind,title)};renderMaps()");
  assert.equal(page.run("displayedTargets.join(',')"),'j');
  assert.equal(trial.paragraph.home[1].target,'f');
});

test('large off-keyboard endpoints do not shrink the keyboard and each plot is canvas-clipped',()=>{
  const g=P.geometry(1920,300,19.5,true,125),page=maps();
  const near={g,home:[],strokes:[{points:[{x:500,y:300},{x:600,y:300}]}]};
  const far={g,home:[],strokes:[{points:[{x:500,y:300},{x:600,y:3000}]}]};
  const nearCanvas=canvas(),farCanvas=canvas();
  Object.assign(page.context,{near,far,nearCanvas,farCanvas});
  page.run("drawStudyMap(nearCanvas,[near],'stroke','C');drawStudyMap(farCanvas,[far],'stroke','C')");
  assert.deepEqual(farCanvas.calls.filter(c=>c[0]==='strokeRect'),nearCanvas.calls.filter(c=>c[0]==='strokeRect'));
  assert.deepEqual(farCanvas.calls.filter(c=>c[0]==='moveTo'),nearCanvas.calls.filter(c=>c[0]==='moveTo'));
  assert.equal(farCanvas.calls.filter(c=>c[0]==='save').length,1);
  assert.equal(farCanvas.calls.filter(c=>c[0]==='restore').length,1);
  const clipIndex=farCanvas.calls.findIndex(c=>c[0]==='clip'), moveIndex=farCanvas.calls.findIndex(c=>c[0]==='moveTo');
  assert.ok(clipIndex>=0 && clipIndex<moveIndex,'clip precedes drawing the contact');
  const bounds=farCanvas.calls.find(c=>c[0]==='rect');
  assert.ok(bounds && bounds.slice(1).every(Number.isFinite));
  const endpoint=farCanvas.calls.find(c=>c[0]==='lineTo');
  assert.ok(endpoint[2]>bounds[2]+bounds[4],'true off-keyboard path is retained and clipped, not clamped');
  assert.equal(far.strokes[0].points[1].y,3000);
  const combinedCanvas=canvas();page.context.combinedCanvas=combinedCanvas;
  page.run("drawStudyMap(combinedCanvas,[near,far],'stroke','C')");
  for(const op of ['save','clip','restore']) assert.equal(combinedCanvas.calls.filter(c=>c[0]===op).length,2,op);
});

test('native physical coordinates share a map position with equivalent CSS coordinates regardless of browser DPI',()=>{
  const page=maps();
  const physical={left:30,top:0,pitchPx:120,recordingBounds:{left:30,top:0,right:1830,bottom:660},keys:[{x:30,y:0,w:120,h:60,label:'Esc'}]};
  const css={left:20,top:0,pitchPx:80,recordingBounds:{left:20,top:0,right:1220,bottom:440},keys:[{x:20,y:0,w:80,h:40,label:'Esc'}]};
  const physicalCanvas=canvas(),cssCanvas=canvas();
  Object.assign(page.context,{physical,css,physicalCanvas,cssCanvas,devicePixelRatio:1.5});
  page.run("drawStudyMap(physicalCanvas,[{g:physical,home:[{x:630,y:360,target:'f'}],strokes:[]}],'home','C');drawStudyMap(cssCanvas,[{g:css,home:[{x:420,y:240,target:'f'}],strokes:[]}],'home','A')");
  assert.deepEqual(physicalCanvas.calls.filter(c=>c[0]==='arc'),cssCanvas.calls.filter(c=>c[0]==='arc'));
  assert.deepEqual(physicalCanvas.calls.filter(c=>c[0]==='strokeRect'),cssCanvas.calls.filter(c=>c[0]==='strokeRect'));
});
