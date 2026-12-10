'use strict';
// Los eventos push se usan como una señal. No mostramos ni procesamos el
// cuerpo de un mensaje, datos de pacientes, de usuarios o de estudios.
self.addEventListener('push', event=>{
  event.waitUntil(self.registration.showNotification('Zonda', {
    body:'Hay un recordatorio para su equipo. Abra Zonda y revise Hoy.',
    tag:'zonda-recordatorio-equipo',
    lang:'es',
  }));
});
self.addEventListener('notificationclick', event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const target=new URL('/',self.location.origin);
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const app=windows.find(c=>{const u=new URL(c.url);return u.origin===target.origin && ['/', '/index.html'].includes(u.pathname);});
    if(app){
      try {
        await app.focus();
        app.postMessage({type:'zonda-abrir-recordatorio'});
        return;
      }catch(_){/* La pestaña pudo cerrarse antes de recibir el clic. */}
    }
    return self.clients.openWindow(target.href);
  })());
});
