(function(root,factory){
  const api=factory();
  if(typeof module==='object' && module.exports) module.exports=api;
  else root.ZondaPatientContacts=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const fields=['contact_name','whatsapp','email'];
  const empty=()=>({contact_name:'',whatsapp:'',email:''});
  const clean=r=>Object.fromEntries(fields.map(k=>[k,typeof r?.[k]==='string'?r[k].trim():'']));
  const equal=(a,b)=>!!a && !!b && fields.every(k=>a[k]===b[k]);
  function phoneURL(value){
    if(!/^\+[\d ().-]+$/.test(value)) return '';
    const digits=value.replace(/[^0-9]/g,'');
    return /^[1-9][0-9]{6,14}$/.test(digits)?'https://wa.me/'+digits:'';
  }
  function emailURL(value){
    if(value.length>254 || !/^[^\s@,;:<>?&#%"\\/]+@(?:[\p{L}\d-]+\.)+[\p{L}]{2,}$/u.test(value)) return '';
    return 'mailto:'+encodeURIComponent(value).replace(/%40/gi,'@');
  }
  function attach({doc,getContext,getBirthdays,request,confirmDiscard,notify}){
    const el=id=>doc.getElementById(id), panel=el('paContactPanel'),info=el('paContactInfo'),rowBox=el('paContactInputs'),
      save=el('paContactSave'),retry=el('paContactRetry'),study=el('paEstudio'),pid=el('paId'),
      controls={contact_name:el('paContactName'),whatsapp:el('paContactWhatsApp'),email:el('paContactEmail')};
    let state=null, ticket=0, lastRows=null,lastSession=null;
    const same=(a,b)=>!!a && !!b && a.session===b.session && a.scope===b.scope;
    const current=s=>state===s && same(s?.ctx,getContext());
    const values=()=>clean(Object.fromEntries(fields.map(k=>[k,controls[k].value])));
    function put(v){ for(const k of fields) controls[k].value=v[k]||''; }
    function dirty(){return !!state?.base && !equal(values(),state.base);}
    function say(message,{editable=false,again=false,standalone=false}={}){
      info.textContent=message; rowBox.hidden=!editable;retry.hidden=!again;save.hidden=!standalone;
      const blocked=!editable || !!state?.busy;
      for(const k of fields) controls[k].disabled=blocked;
      save.disabled=blocked;
    }
    function dismissEditor(){
      state=null;put(empty());panel.open=false;
      say('Abrí esta sección para consultar o cargar los datos de contacto.');
    }
    function openEditor(id,studyId){
      dismissEditor();
      state={id:id||'',study:studyId||'',ctx:getContext(),rev:0,base:null,busy:false,readToken:0,conflict:false};
    }
    function canLeave(){
      if(!state) return true;
      if(state.busy){notify('Esperá a que se confirme el guardado del contacto.');return false;}
      if(dirty() && !confirmDiscard('Hay cambios de contacto sin guardar. ¿Querés salir y descartarlos?')) return false;
      dismissEditor();return true;
    }
    async function read(studyId,ids){
      const rows=await request('ec_patient_contacts_read',{p_study_id:studyId,p_patient_ids:ids});
      if(!Array.isArray(rows)) throw Error('Respuesta no válida.');
      return rows;
    }
    async function loadEditor(replace=false){
      const s=state;
      if(!s || !panel.open) return;
      if(!current(s)){say('El contacto se guarda por separado y solo está disponible con una cuenta online autorizada.');return;}
      if(s.id && s.study!==study.value){say('Guardá el cambio de estudio antes de cargar un contacto nuevo.');return;}
      if(s.base && !replace){if(!s.conflict) say('Datos de contacto del centro. Dejá un campo vacío para quitarlo.',{editable:true,standalone:!!s.id});return;}
      const token=++s.readToken; say('Consultando el contacto…');
      try{
        const rows=s.id?await read(s.study,[s.id]):[];
        if(!current(s)||s.readToken!==token) return;
        if(s.id && s.study!==study.value) return;
        const r=rows.find(v=>v.patient_id===s.id);
        if(r && (!Number.isSafeInteger(r.revision)||r.revision<1)) throw Error('Revisión no válida.');
        s.rev=r?r.revision:0; s.base=clean(r);s.conflict=false;put(s.base);
        say(s.id?'Datos de contacto del centro. Dejá un campo vacío para quitarlo.':'Podés completar estos datos y guardarlos con el paciente.',{editable:true,standalone:!!s.id});
      }catch(_){
        if(current(s)&&s.readToken===token) say(s.base?'No se pudo cargar la versión vigente. Tu edición se conserva.':'No se pudo consultar el contacto. Reintentá antes de editarlo.',{again:true,editable:!!s.base,standalone:!!s.base && !!s.id});
      }
    }
    function studyChanged(){
      const s=state;if(!s) return;
      if(s.busy || (dirty() && !confirmDiscard('Cambiar de estudio descarta los cambios de contacto sin guardar. ¿Continuar?'))){
        study.value=s.study; return false;
      }
      if(!s.id) s.study=study.value;
      s.readToken++;s.base=null;s.conflict=false;put(empty());loadEditor();return true;
    }
    function validate(){
      if(state?.busy){notify('Esperá a que termine el guardado de contacto.');return false;}
      if(!dirty()) return true;
      const s=state,v=values();
      if(!current(s)||s.study!==study.value){notify('La sesión o el estudio cambió. Revisá el contacto antes de guardar.');return false;}
      let msg='',key='';
      if(v.contact_name.length>160 || /[\u0000-\u001f\u007f]/.test(v.contact_name)){key='contact_name';msg='Ingresá un nombre válido de hasta 160 caracteres.';}
      else if(v.whatsapp && (v.whatsapp.length>40 || !/^\+?[\d ().-]+$/.test(v.whatsapp) || !/^\d{7,15}$/.test(v.whatsapp.replace(/\D/g,'')))){key='whatsapp';msg='Ingresá un número de WhatsApp válido. Agregá + y el código de país para poder abrir el chat.';}
      else if(v.email && !emailURL(v.email)){key='email';msg='Ingresá una dirección de correo válida.';}
      if(key){panel.open=true;say(msg,{editable:true,standalone:!!s.id});controls[key].focus();return false;}
      if(s.conflict){panel.open=true;notify('El contacto cambió en otra sesión. Revisá la versión guardada antes de continuar.');return false;}
      return true;
    }
    async function saveContact(id,studyId){
      const s=state;
      if(!s) return true;
      if(!s.id && id && s.study===studyId){s.id=id;}
      if(!dirty()) return true;
      if(!validate() || !s.id || s.id!==id || s.study!==studyId) return false;
      const desired=values(),revision=s.rev;s.busy=true;
      say('Guardando el contacto…',{editable:true,standalone:true});
      try{
        const revisionOut=await request('ec_patient_contact_write',{p_patient_id:id,p_study_id:studyId,p_revision:revision,p_contact_name:desired.contact_name,p_whatsapp:desired.whatsapp,p_email:desired.email});
        if(!Number.isSafeInteger(revisionOut)||revisionOut<1) throw Error('Sin confirmación.');
        if(!current(s)) return false;
        s.rev=revisionOut;s.base=desired;s.busy=false;
        say('Contacto guardado.',{editable:true,standalone:true});return true;
      }catch(e){
        if(!current(s))return false;
        // La escritura pudo llegar aunque su respuesta se perdiera. Releer,
        // comparar y jamás cambiar la revisión de un borrador en conflicto.
        try{
          const r=(await read(studyId,[id])).find(v=>v.patient_id===id);
          if(!current(s))return false;
          if(r && Number.isSafeInteger(r.revision) && r.revision>=revision && equal(clean(r),desired)){
            s.rev=r.revision;s.base=desired;s.busy=false;say('Contacto guardado.',{editable:true,standalone:true});return true;
          }
          if((r?.revision||0)!==revision || e?.code==='40001') s.conflict=true;
        }catch(_){if(e?.code==='40001')s.conflict=true;}
        if(!current(s))return false;
        s.busy=false;panel.open=true;
        say(s.conflict?'Otra persona actualizó el contacto. Tu edición se conserva. Usá Revisar contacto para cargar los valores vigentes.':'No se confirmó el contacto. Tu edición se conserva. Reintentá con Guardar contacto.',
          {editable:true,standalone:true,again:s.conflict});return false;
      }
    }
    panel.addEventListener('toggle',()=>{if(panel.open) loadEditor();});
    retry.addEventListener('click',()=>{
      if(!state || state.busy || (dirty()&&!confirmDiscard('¿Descartar tu edición de contacto y cargar los valores vigentes?'))) return;
      loadEditor(true);
    });
    save.addEventListener('click',async()=>{
      if(!state?.id || !current(state) || state.busy || el('btnSavePatient').disabled || !validate())return;
      await saveContact(pid.value,study.value);
    });
    function clearDashboard(){
      ticket++;lastRows=null;lastSession=null;
      for(const x of doc.querySelectorAll('#birthdayRows .birthday-contact'))x.remove();
    }
    function appendContact(li,contact){
      const v=clean(contact);if(!fields.some(k=>v[k]))return;
      const box=doc.createElement('span');box.className='birthday-contact';
      if(v.contact_name){const n=doc.createElement('strong');n.textContent=v.contact_name;box.append(n);}
      for(const [label,value,href] of [['WhatsApp',v.whatsapp,phoneURL(v.whatsapp)],['Correo',v.email,emailURL(v.email)]]){
        if(!value)continue;
        const e=doc.createElement(href?'a':'span');e.textContent=label+' · '+value;
        if(href){e.href=href;e.target='_blank';e.rel='noopener noreferrer nofollow';e.referrerPolicy='no-referrer';}
        box.append(e);
      }
      li.append(box);
    }
    async function dashboard(force=false){
      const ctx=getContext();
      if(state?.ctx && !same(ctx,state.ctx))dismissEditor();
      if(doc.hidden || !ctx || el('view-dashboard').classList.contains('hidden')){clearDashboard();return;}
      const rows=getBirthdays(), signature=JSON.stringify(rows.map(r=>[r.studyId,r.patientId,r.code,r.studyCode]));
      if(!force && same(lastSession,ctx) && signature===lastRows) return;
      clearDashboard();lastRows=signature;lastSession=ctx;const n=ticket;
      const currentDash=()=>n===ticket && same(ctx,getContext()) && !el('view-dashboard').classList.contains('hidden');
      const groups=new Map();
      for(const row of rows){if(!groups.has(row.studyId))groups.set(row.studyId,[]);groups.get(row.studyId).push(row.patientId);}
      const nodes=new Map();
      for(const li of el('birthdayRows').querySelectorAll('li[data-patient-id]'))
        nodes.set(JSON.stringify([li.getAttribute('data-study-id'),li.getAttribute('data-patient-id')]),li);
      let failed=false;
      for(const [studyId,patients] of groups){
        for(let i=0;i<patients.length;i+=100){
          if(!currentDash())return;
          const ids=patients.slice(i,i+100);
          try{
            const records=await read(studyId,ids);
            if(!currentDash()) return;
            const live=new Set(getBirthdays().filter(x=>x.studyId===studyId).map(x=>x.patientId));
            for(const record of records){
              const li=nodes.get(JSON.stringify([studyId,record.patient_id]));
              if(li && ids.includes(record.patient_id) && live.has(record.patient_id)) appendContact(li,record);
            }
          }catch(_){failed=true;}
        }
      }
      if(failed && currentDash()){
        const box=doc.createElement('li');box.className='birthday-contact';
        const msg=doc.createElement('span');msg.textContent='No se pudo consultar parte de los datos de contacto.';
        const btn=doc.createElement('button');btn.type='button';btn.textContent='Reintentar';btn.addEventListener('click',()=>dashboard(true));
        box.append(msg,btn);el('birthdayRows').append(box);
      }
    }
    async function saveAfterPatient(patient){
      const s=state;
      if(!s)return true;
      const ok=await saveContact(patient.id,patient.estudioId);
      if(current(s))s.retryClinical=!ok;
      return ok;
    }
    function retryOfSavedPatient(patient,previous){
      return !!(state?.retryClinical && state.id===patient.id && state.study===patient.estudioId &&
        previous && JSON.stringify(patient)===JSON.stringify(previous));
    }
    return {saveAfterPatient,retryOfSavedPatient,openEditor,canLeave,validate,saveContact,studyChanged,dashboard,clearDashboard,reset(){dismissEditor();clearDashboard();}};
  }
  return {attach,phoneURL,emailURL};
});
