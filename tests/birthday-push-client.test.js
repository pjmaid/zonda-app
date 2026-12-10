const test=require('node:test');
const assert=require('node:assert/strict');
const {webcrypto}=require('node:crypto');
const fs=require('node:fs'), vm=require('node:vm'),path=require('node:path');
const {attach,decodeKey,scopeFor}=require('../birthday-push-client.js');
const worker=fs.readFileSync(path.join(__dirname,'../birthday-sw.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const key=Buffer.from([4,...new Array(64).fill(1)]).toString('base64url');
const defer=()=>{let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};};
function element(){return {events:{},addEventListener(type,fn){this.events[type]=fn;},async fire(type){return this.events[type]();}};}
function fixture(){
  const details=element(),status=element(),enable=element(),disable=element(),retry=element(),calls=[];
  const regs=new Map(), server=new Map(), loc='https://zonda.example.invalid';
  const f={regCount:0,subCount:0,session:{session:{},key:'account /site 1'},whenSub:null,bad:false,server,regs,details,status,enable,disable,retry,calls};
  const manager={async getRegistration(scope){return regs.get(scope);},async register(file,{scope}){
    assert.equal(file,'/birthday-sw.js');f.regCount++;
    let sub;
    const reg={scope:loc+scope,active:{state:'activated'},pushManager:{
      async getSubscription(){return sub;},
      async subscribe({userVisibleOnly,applicationServerKey}){
        f.subCount++;assert.ok(userVisibleOnly);assert.equal(applicationServerKey.length,65);
        const value={endpoint:'https://fcm.googleapis.com/simulated/'+f.subCount,toJSON:()=>({keys:{p256dh:'test-key',auth:'test-secret'}}),async unsubscribe(){sub=null;return true;}};
        sub=value;if(f.whenSub) await f.whenSub.promise;return value;
      }
    }};
    regs.set(scope,reg);return reg;
  }};
  f.env={isSecureContext:true,location:{origin:loc},crypto:webcrypto,atob,
    PushManager:class{},Notification:{permission:'granted'},navigator:{serviceWorker:manager}};
  Object.defineProperty(manager,'ready',{get(){throw Error('root scope is intentionally uncontrolled');}});
  const request=async(url,body)=>{
    calls.push({url,body});if(f.bad) throw Error('Network');
    if(url==='/functions/v1/birthday-push'){assert.equal(body,null);return {publicKey:key};}
    if(url.endsWith('_register')){assert.equal(body.p_auth,'test-secret');assert.equal(body.p_p256dh,'test-key');assert.ok(body.p_timezone);server.set(body.p_endpoint,f.session.key);return null;}
    if(url.endsWith('_enabled')) return server.get(body.p_endpoint)===f.session.key;
    if(url.endsWith('_unregister')){server.delete(body.p_endpoint);return null;}throw Error(url);
  };
  f.panel=attach({...f,getContext:()=>f.session,request});return f;
}
test('no consulta ni pide permiso automáticamente y registra solo después de un clic',async()=>{
  const f=fixture();await f.panel.refresh();assert.equal(f.calls.length,0);assert.equal(f.regCount,0);
  f.details.open=true;await f.panel.refresh();assert.equal(f.subCount,0);assert.equal(f.enable.hidden,false);
  assert.ok(f.calls.every(c=>c.url==='/functions/v1/birthday-push'));
  const activate=f.enable.fire('click');
  assert.equal(f.subCount,1,'subscribe conserva el gesto de usuario');await activate;
  assert.equal(f.server.size,1);assert.match(f.status.textContent,/Activados/);assert.equal(f.disable.hidden,false);
  await f.panel.refresh();assert.equal(f.subCount,1);assert.equal(f.disable.hidden,false);
  await f.disable.fire('click');assert.equal(f.server.size,0);assert.match(f.status.textContent,/desactivados/);
});
test('cada usuario y centro tiene una suscripción distinta; cambiar cuenta durante el gesto no la registra',async()=>{
  const f=fixture();f.details.open=true;await f.panel.refresh();const gate=defer();f.whenSub=gate;
  const pending=f.enable.fire('click');f.panel.invalidate();f.session={session:{},key:'other /site 2'};gate.resolve();await pending;
  assert.equal(f.server.size,0);await f.panel.refresh();await f.enable.fire('click');assert.equal(f.server.size,1);
  f.session={session:{},key:'account /site 1'};await f.panel.refresh();assert.equal(f.enable.hidden,false);await f.enable.fire('click');
  assert.equal(f.server.size,2);assert.equal(f.regCount,2);
  for(const scope of f.regs.keys()) assert.match(scope,/^\/avisos-zonda\/[a-f0-9]{64}\/$/);
});
test('origen inseguro, denegación, fallos de red y baja local sin red',async()=>{
  const f=fixture();f.details.open=true;f.env.isSecureContext=false;
  await f.panel.refresh();assert.match(f.status.textContent,/HTTPS/);assert.equal(f.regCount,0);
  f.env.isSecureContext=true;f.env.Notification.permission='denied';await f.panel.refresh();assert.match(f.status.textContent,/bloqueadas/);
  f.bad=true;f.env.Notification.permission='granted';await f.panel.refresh();assert.match(f.status.textContent,/No se pudo/);assert.equal(f.enable.hidden,true);
  f.bad=false;await f.panel.refresh();await f.enable.fire('click');f.bad=true;await f.disable.fire('click');
  assert.match(f.status.textContent,/desactivados en este navegador/);for(const reg of f.regs.values())assert.equal(await reg.pushManager.getSubscription(),null);
});
test('acepta exactamente el punto público VAPID que devuelve el backend',async()=>{
  const {newVapid}=await import('../supabase/functions/birthday-push/handler.mjs');
  const {publicKey}=await newVapid();assert.equal(decodeKey(publicKey,atob).length,65);
  assert.throws(()=>decodeKey('not-a-key',atob));assert.notEqual(await scopeFor('user-a',webcrypto),await scopeFor('user-b',webcrypto));
});
test('worker muestra solo el aviso genérico y al abrir conserva formularios en curso',async()=>{
  const handlers={},shown=[],opened=[],posted=[],origin='https://zonda.example.invalid';
  let windows=[],focused=0,closeCount=0,pending;
  const self={registration:{showNotification:(...a)=>shown.push(a)},location:{origin},clients:{matchAll:async()=>windows,openWindow:async u=>opened.push(u)},addEventListener:(k,v)=>handlers[k]=v};
  vm.runInNewContext(worker,{self,URL});
  handlers.push({get data(){throw Error('no leer datos de pacientes');},waitUntil:p=>pending=p});await pending;
  assert.equal(shown[0][0],'Zonda');assert.equal(shown[0][1].body,'Hay un recordatorio para su equipo. Abra Zonda y revise Hoy.');assert.equal(handlers.fetch,undefined);
  const click=()=>{handlers.notificationclick({notification:{close:()=>closeCount++},waitUntil:p=>pending=p});return pending;};
  await click();assert.deepEqual(opened,[origin+'/']);windows=[{url:origin+'/',focus:async()=>focused++,postMessage:m=>posted.push(m.type)}];await click();
  assert.equal(focused,1);assert.deepEqual(posted,['zonda-abrir-recordatorio']);assert.equal(opened.length,1);assert.equal(closeCount,2);
  let handler,view='view-patient-edit',openedViews=[],msgs=[];
  const section=html.slice(html.indexOf("if(navigator.serviceWorker) navigator.serviceWorker.addEventListener('message'"),html.indexOf('let safetyPage = null;'));
  vm.runInNewContext(section,{navigator:{serviceWorker:{addEventListener:(k,fn)=>handler=fn}},location:{origin},document:{querySelector:s=>s.includes('modal')?null:{id:view}},birthdaySessionReady:true,showView:v=>openedViews.push(v),refreshBirthdayClock(){},toast:m=>msgs.push(m)});
  const event={origin,data:{type:'zonda-abrir-recordatorio'}};handler(event);assert.equal(openedViews.length,0);assert.equal(msgs.length,1);
  view='view-patients';handler(event);assert.deepEqual(openedViews,['view-dashboard']);handler({...event,origin:'https://otro.invalid'});assert.equal(openedViews.length,1);
});
