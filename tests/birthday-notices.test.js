const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ZondaToday=require('../today-rules.js');

const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
function section(start,end){
  const a=html.indexOf(start), b=html.indexOf(end,a);
  assert.ok(a>=0 && b>a, start);
  return html.slice(a,b);
}
const source=[
  section('function todayISO()', '/* Fechas clínicas:'),
  section('function myStudyIds()', 'function canSeeStudy('),
  section('let birthdaySessionReady=', 'function showView('),
  section('function clearPrivateSessionData()', 'function initLoginScreen('),
  section('function doLogout(reason)', "$('btnLogin').addEventListener"),
].join('\n');

// Minimal DOM for the birthday card and tab badge. Fragments expand into children
// just as in a browser, and title is reflected as an attribute.
class Element {
  constructor(tag){
    this.tag=tag;
    this.children=[];
    this.attrs={};
    this.events={};
    this.classes=new Set();
    this.classList={contains:x=>this.classes.has(x),add:x=>this.classes.add(x),remove:x=>this.classes.delete(x)};
    this.textContent='';
  }
  get title(){ return this.attrs.title||''; }
  set title(s){ this.attrs.title=s; }
  setAttribute(k,v){ this.attrs[k]=v; }
  removeAttribute(k){ delete this.attrs[k]; }
  addEventListener(type,cb){ this.events[type]=cb; }
  appendChild(node){ this.append(node); return node; }
  append(...nodes){ for(const node of nodes) this.children.push(...(node.tag==='#fragment'?node.children:[node])); }
  replaceChildren(...nodes){ this.children=[]; this.append(...nodes); }
}
function setup(){
  const els=Object.fromEntries(['birthdayRows','dashBirthdays','birthdayBadge','appShell','loginScreen'].map(id=>[id,new Element(id)]));
  els.dashBirthdays.hidden=els.birthdayBadge.hidden=true;
  const opened=[], timers=new Map();
  const document=new Element('document'), window=new Element('window');
  document.createElement=tag=>new Element(tag);
  document.createDocumentFragment=()=>new Element('#fragment');
  const makePatient=(id,estudioId,fechaNacimiento)=>({id,estado:'activo',estudioId,codigo:'C-'+id,fechaNacimiento,iniciales:'XY',email:'persona@example.invalid'});
  const DB={
    studies:[{id:'s',codigo:'S'},{id:'t',codigo:'T'}],
    patients:[makePatient('1','s','1970-12-10'),makePatient('2','s','1980-12-10'),
      makePatient('3','t','1990-12-10'),makePatient('4','s','2000-12-11'),
      {...makePatient('5','s','1990-12-10'),estado:'screening'}]
  };
  let now=new Date(2026,11,10,23,59,59,750).getTime(), seq=0;
  class Clock extends Date { constructor(...args){ super(...(args.length?args:[now])); } }
  const ctx=vm.createContext({
    Date:Clock,DB,CURRENT_USER:'coord-test',ME:{activo:true,rol:'coord',estudios:['s']},SESSION:{},MEMBRESIA:{},
    ZondaToday, document, window, $:id=>els[id], can:()=>false,noAnulado:r=>!r.anulado,Store:{online:()=>true},
    openPatientEditor:id=>opened.push(id),
    setTimeout(cb,delay){timers.set(++seq,{cb,delay}); return seq;}, clearTimeout:id=>timers.delete(id),
    SEC_TIMER:null,SEC_WARN:null,localStorage:{removeItem(){}},LS:{SES:'test'},auditar(){},initLoginScreen(){},location:{reload(){}}
  });
  const run=code=>vm.runInContext(code,ctx);
  run(source);
  return {ctx,els,opened,timers,document,window,run,start:()=>run('birthdaySessionReady=true;refreshBirthdayClock()'),
    advance:ms=>{now+=ms;}, rowLabels:()=>els.birthdayRows.children.map(li=>li.children[0].textContent)};
}

test('el aviso abre la ficha sólo en la sesión habilitada y muestra códigos de estudios asignados',()=>{
  const f=setup(), {els}=f;
  f.run('renderBirthdayNotice()');
  assert.equal(els.birthdayBadge.textContent,'');
  assert.equal(els.dashBirthdays.hidden,true);
  f.start();
  assert.deepEqual(f.rowLabels(),['Paciente C-1 · Estudio S','Paciente C-2 · Estudio S']);
  assert.equal(els.dashBirthdays.hidden,false);
  assert.equal(els.birthdayBadge.hidden,false);
  assert.match(els.birthdayBadge.textContent,/2/);
  assert.equal(els.birthdayBadge.attrs['aria-label'],'2 cumpleaños hoy');
  const button=els.birthdayRows.children[0].children[1];
  button.events.click();
  assert.deepEqual(f.opened,['1']);
  f.ctx.ME.estudios=['t'];
  button.events.click();
  assert.deepEqual(f.opened,['1']);
  assert.deepEqual(f.rowLabels(),['Paciente C-3 · Estudio T']);
  assert.equal(els.birthdayBadge.attrs['aria-label'],'1 cumpleaños hoy');
});

test('oculta todo al faltar una cuenta activa, sitio, sesión o acceso al panel',()=>{
  const cases=[
    f=>{f.ctx.ME=null;}, f=>{f.ctx.ME.activo=false;}, f=>{f.ctx.ME.pendiente=true;},
    f=>{f.ctx.CURRENT_USER='';}, f=>{f.ctx.SESSION=null;}, f=>{f.ctx.MEMBRESIA=null;},
    f=>{f.els.appShell.classList.add('hidden');}
  ];
  for(const invalidate of cases){
    const f=setup(); f.start();
    invalidate(f);
    f.run('renderBirthdayNotice()');
    assert.deepEqual(f.rowLabels(),[]);
    assert.equal(f.els.birthdayBadge.hidden,true);
    assert.equal(f.els.dashBirthdays.hidden,true);
    assert.equal(f.els.birthdayBadge.textContent,'');
    assert.equal(f.els.birthdayBadge.title,'');
    assert.equal(f.els.birthdayBadge.attrs['aria-label'],undefined);
  }
});

test('a medianoche local reemplaza los cumpleaños y al regresar a la pestaña recupera días omitidos',()=>{
  const f=setup(); f.start();
  assert.equal(f.timers.size,1);
  const timer=[...f.timers.values()][0];
  assert.equal(timer.delay,250);
  f.advance(250);
  timer.cb();
  assert.deepEqual(f.rowLabels(),['Paciente C-4 · Estudio S']);
  assert.equal(f.timers.size,1);
  f.document.hidden=true;
  f.advance(36*60*60*1000); // ya pasó otro cumpleaños con la pestaña suspendida
  f.document.events.visibilitychange();
  assert.equal(f.els.dashBirthdays.hidden,false);
  f.document.hidden=false;
  f.document.events.visibilitychange();
  assert.deepEqual(f.rowLabels(),[]);
  assert.equal(f.els.dashBirthdays.hidden,true);
  assert.equal(f.timers.size,1);
});

test('el cierre de sesión limpia lista, insignia y temporizador, incluso frente a eventos tardíos',()=>{
  const f=setup(); f.start();
  const stale=[...f.timers.values()][0], staleButton=f.els.birthdayRows.children[0].children[1];
  assert.equal(f.run('doLogout()'),true);
  assert.deepEqual(f.rowLabels(),[]);
  assert.equal(f.els.dashBirthdays.hidden,true);
  assert.equal(f.els.birthdayBadge.hidden,true);
  assert.equal(f.els.birthdayBadge.textContent,'');
  assert.equal(f.timers.size,0);
  stale.cb(); f.window.events.pageshow(); staleButton.events.click();
  assert.deepEqual(f.opened,[]);
  assert.deepEqual(f.rowLabels(),[]);
  assert.equal(f.timers.size,0);
});
