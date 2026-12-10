(function(root,factory){
  const api=factory();
  if(typeof module==='object' && module.exports) module.exports=api;
  else root.ZondaBirthdayPush=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const swFile='/birthday-sw.js';
  function decodeKey(key,decode){
    if(typeof key!=='string'|| !/^[A-Za-z0-9_-]{87}$/.test(key)) throw Error('La clave de avisos no es válida. Reintentá más tarde.');
    const bytes=Uint8Array.from(decode(key.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
    if(bytes.length!==65 || bytes[0]!==4) throw Error('La clave de avisos no es válida. Reintentá más tarde.');
    return bytes;
  }
  async function scopeFor(key,crypto){
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
    return '/avisos-zonda/'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')+'/';
  }
  async function activated(reg){
    if(reg.active && reg.active.state==='activated') return;
    const w=reg.installing||reg.waiting||reg.active;
    if(!w) throw Error('El navegador no pudo preparar los avisos.');
    await new Promise((resolve,reject)=>{
      const done=()=>{
        if(w.state!=='activated' && w.state!=='redundant') return;
        clean();
        if(w.state==='activated') resolve(); else reject(Error('No se pudo iniciar el servicio de avisos.'));
      };
      const timer=setTimeout(()=>{clean();reject(Error('El navegador no terminó de preparar los avisos. Reintentá.'));},15000);
      function clean(){clearTimeout(timer);w.removeEventListener('statechange',done);}
      w.addEventListener('statechange',done);done();
    });
  }
  // Cada cuenta y sitio obtiene un scope distinto. El worker no controla las
  // páginas clínicas, no usa caché y nunca recibe identificadores de pacientes.
  function attach({env,details,status,enable,disable,retry,getContext,request}){
    let epoch=0, reg=null, sub=null, key=null, busy=false;
    function draw(message,opts={}){
      status.textContent=message; enable.hidden=!opts.enable; disable.hidden=!opts.disable; retry.hidden=!opts.retry;
      for(const b of [enable,disable,retry]) b.disabled=busy;
    }
    function current(context,n){
      const active=getContext();
      return epoch===n && !!active && active.session===context.session && active.key===context.key;
    }
    function readyMessage(){
      if(env.Notification.permission==='denied'){
        draw('Las notificaciones están bloqueadas. Habilitalas en los permisos de este sitio y pulsá Volver a comprobar.',{retry:true,disable:!!sub}); return;
      }
      draw('Desactivados para esta cuenta en este navegador.',{enable:true});
    }
    async function refresh(){
      const n=++epoch, context=getContext();
      reg=null;sub=null;key=null;busy=false;
      draw('Abrí esta sección para configurar los avisos.');
      if(!details.open) return;
      if(!context){draw('Los avisos con Zonda cerrada requieren una cuenta en modo online.');return;}
      if(!env.isSecureContext || !env.navigator.serviceWorker || !env.PushManager || !env.Notification || !env.crypto?.subtle){
        draw('Este navegador no admite avisos en segundo plano. Abrí Zonda por HTTPS en un navegador compatible. En iPhone o iPad, agregala a la pantalla de inicio y abrila desde allí.');return;
      }
      busy=true;draw('Comprobando los avisos de este navegador…');
      try{
        const scope=await scopeFor(context.key,env.crypto);
        if(!current(context,n)) return;
        const manager=env.navigator.serviceWorker;
        const registered=await manager.getRegistration(scope);
        const exact=registered && registered.scope===new URL(scope,env.location.origin).href;
        if(!current(context,n)) return;
        const registration=exact?registered:await manager.register(swFile,{scope,updateViaCache:'none'});
        await activated(registration);
        if(!current(context,n)) return;
        reg=registration;
        const activeSub=await reg.pushManager.getSubscription();
        if(!current(context,n)) return;
        sub=activeSub;
        if(sub){
          const active=await request('/rest/v1/rpc/ec_birthday_push_enabled', {p_endpoint:sub.endpoint});
          if(!current(context,n)) return;
          if(active===true && env.Notification.permission==='granted'){
            busy=false;draw('Activados para esta cuenta en este navegador.',{disable:true});return;
          }
        }
        if(env.Notification.permission!=='denied'){
          const result=await request('/functions/v1/birthday-push',null);
          if(!current(context,n)) return;
          key=decodeKey(result && result.publicKey,x=>env.atob(x));
        }
        busy=false; readyMessage();
      }catch(e){
        if(!current(context,n)) return;
        busy=false;draw('No se pudo comprobar el servicio. Revisá la conexión y volvé a intentar.',{retry:true,disable:!!sub});
      }
    }
    function invalidate(){++epoch;reg=null;sub=null;key=null;busy=false;draw('Abrí esta sección para configurar los avisos.');}
    async function turnOn(){
      const context=getContext(), n=epoch;
      if(!context||busy||!reg||!key||!details.open) return;
      busy=true;draw('Esperando la autorización del navegador…',{enable:true});
      let created=null;
      try{
        // subscribe se invoca desde el clic, sin esperar red antes del gesto.
        const s=sub || (created=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key}));
        if(!current(context,n)){if(created) await created.unsubscribe();return;}
        sub=s;
        const json=s.toJSON(), keys=json.keys||{};
        if(!s.endpoint || !keys.auth || !keys.p256dh) throw Error('missing subscription');
        const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'America/Argentina/Buenos_Aires';
        const result=await request('/rest/v1/rpc/ec_birthday_push_register',{p_endpoint:s.endpoint,p_p256dh:keys.p256dh,p_auth:keys.auth,p_timezone:zone});
        if(result===false) throw Error('registration failed');
        if(!current(context,n)) return;
        busy=false;draw('Activados para esta cuenta en este navegador.',{disable:true});
      }catch(e){
        if(!current(context,n)) return;
        busy=false;
        if(env.Notification.permission==='denied' || e?.name==='NotAllowedError'){
          draw('El navegador no autorizó los avisos. Revisá el permiso de notificaciones de Zonda y pulsá Volver a comprobar.',{retry:true,disable:!!sub});
        }else{
          draw('No se pudo confirmar la activación. Volvé a comprobar el estado.',{retry:true,disable:!!sub});
        }
      }
    }
    async function turnOff(){
      const context=getContext(), n=epoch, s=sub;
      if(!context||busy||!s||!details.open) return;
      busy=true;draw('Desactivando los avisos…',{disable:true});
      const removal=request('/rest/v1/rpc/ec_birthday_push_unregister',{p_endpoint:s.endpoint});
      const [local,remote]=await Promise.allSettled([Promise.resolve().then(()=>s.unsubscribe()),removal]);
      if(!current(context,n)) return;
      busy=false;
      if(local.status==='fulfilled' && local.value===true){
        sub=null;draw(remote.status==='fulfilled'?'Avisos desactivados.':'Avisos desactivados en este navegador. El servidor retirará la suscripción cuando reciba su vencimiento.',{retry:true});
      }else if(remote.status==='fulfilled'){
        draw('El servidor dejó de enviar avisos a esta suscripción.',{retry:true});
      }else draw('No se pudo confirmar la baja. Reintentá o bloqueá las notificaciones en los permisos del navegador.',{disable:true,retry:true});
    }
    details.addEventListener('toggle',()=>{ if(details.open && !busy) refresh(); });
    enable.addEventListener('click',turnOn);disable.addEventListener('click',turnOff);retry.addEventListener('click',refresh);
    return {refresh,invalidate};
  }
  return {attach,decodeKey,scopeFor};
});
