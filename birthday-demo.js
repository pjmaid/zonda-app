(function(root,make){
  const api=make();
  if(typeof module==='object' && module.exports) module.exports=api;
  else root.ZondaBirthdayDemo=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const demoOrg='55e431c7-c6a9-4e71-91a0-5fea8b21a184';
  const notice={title:'Zonda',body:'Hay un recordatorio para su equipo. Abra Zonda y revise Hoy.'};
  const examples=[
    {name:'Lucía Ejemplo',code:'CUM-DEMO-01',phone:'+54 9 11 XXXX-0101',mail:'lucia@example.invalid'},
    {name:'Mateo Muestra',code:'CUM-DEMO-02',phone:'+54 9 11 XXXX-0102',mail:'mateo@example.invalid'}
  ];
  function selectStudies(studies){
    const seen=new Set();
    return (Array.isArray(studies)?studies:[]).filter(s=>{
      if(!s || !s.id || s.anulado || seen.has(s.id)) return false;
      seen.add(s.id);return true;
    }).map(s=>({code:String(s.codigo||'Sin código'),sample:s.muestraZonda==='centro-demo-2026-11'}))
      .sort((a,b)=>Number(b.sample)-Number(a.sample)||a.code.localeCompare(b.code,'es',{numeric:true})).slice(0,2);
  }
  function attach({document:doc,context}){
    const panel=doc.getElementById('birthdayDemo'),body=doc.getElementById('birthdayDemoBody');
    let last=null;
    function node(tag,content,cls){
      const el=doc.createElement(tag);
      if(content!==undefined)el.textContent=content;
      if(cls)el.className=cls;
      return el;
    }
    function clear(){
      last=null;panel.hidden=true;panel.open=false;body.replaceChildren();
    }
    function refresh(){
      const ctx=context();
      if(!ctx || ctx.orgId!==demoOrg){clear();return;}
      panel.hidden=false;
      if(!panel.open){last=null;body.replaceChildren();return;}
      const studies=selectStudies(ctx.studies),key=JSON.stringify(studies);
      if(last===key)return;
      const frag=doc.createDocumentFragment();
      frag.append(node('p','Así se vería un día con dos cumpleaños de pacientes activos. Los pacientes y sus contactos son ficticios.','muted small'));
      frag.append(node('h3','Aviso en el dispositivo'));
      const preview=node('blockquote',undefined,'birthday-demo-notice');
      preview.append(node('strong',notice.title),node('p',notice.body));
      frag.append(preview,node('h3','Cumpleaños de hoy'));
      if(studies.length){
        const rows=node('ul',undefined,'birthday-demo-rows');
        examples.forEach((p,i)=>{
          const st=studies[i]||studies[0],li=node('li');
          li.append(node('strong',p.name),node('div','Paciente '+p.code+' · Protocolo '+st.code),
            node('div','WhatsApp · '+p.phone+'  |  Correo · '+p.mail,'small muted'));
          rows.append(li);
        });
        frag.append(rows);
      }else frag.append(node('p','Para ver las filas de ejemplo, su cuenta debe tener acceso a un protocolo del centro demo.'));
      frag.append(node('p','Esta vista previa no envía notificaciones ni mensajes.','muted small'));
      body.replaceChildren(frag);last=key;
    }
    panel.addEventListener('toggle',refresh);
    return {refresh,clear};
  }
  return {attach};
});
