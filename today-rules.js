(function(root, factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  root.ZondaToday=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';

  const openState=v=>!['cerrada','cerrado','hecha','resuelto','finalizado'].includes(String(v||'').trim().toLowerCase());
  const before=(a,b)=>/^\d{4}-\d{2}-\d{2}$/.test(String(a||''))&&String(a)<String(b||'');
  const item=(level,kind,title,detail,r)=>({
    level,kind,title,detail:detail||'',recordType:r&&r.recordType||kind,
    recordId:r&&r.id||'',patientId:r&&r.pacienteId||'',studyId:r&&r.estudioId||''
  });

  function priorities(input){
    const x=input||{}, logs=x.logs||{}, today=String(x.today||''), out=[];
    for(const r of (logs.ea||[]).filter(r=>!r.anulado)){
      const title=(r.evento||'Evento adverso')+(r.serio==='Sí'?' (EAS)':'');
      if(r.serio==='Sí'&&!r.reportado)
        out.push(item('bad','ea',title,'Pendiente de reporte al patrocinador.',Object.assign({recordType:'ea'},r)));
      else if(!r.fin)
        out.push(item('warn','ea',title,'Evento en curso: requiere seguimiento.',Object.assign({recordType:'ea'},r)));
    }
    for(const r of (logs.queries||[]).filter(r=>!r.anulado&&openState(r.estado))){
      const overdue=before(r.vencimiento,today);
      out.push(item(overdue?'bad':'warn','queries',r.texto||r.visita||'Query abierta',
        overdue?'Vencida el '+r.vencimiento+'.':'Pendiente de respuesta.',Object.assign({recordType:'queries'},r)));
    }
    for(const r of (logs.desvios||[]).filter(r=>!r.anulado&&openState(r.estado)))
      out.push(item(r.clase==='Mayor / importante'?'bad':'warn','desvios',r.descripcion||'Desviación abierta',
        r.accion?'Acción correctiva en seguimiento.':'Falta documentar la acción correctiva.',Object.assign({recordType:'desvios'},r)));
    for(const r of (logs.tareas||[]).filter(r=>!r.anulado&&openState(r.estado))){
      const overdue=before(r.vencimiento,today);
      out.push(item(overdue?'bad':'warn','tareas',r.tarea||'Tarea pendiente',
        overdue?'Vencida el '+r.vencimiento+'.':'Pendiente del equipo.',Object.assign({recordType:'tareas'},r)));
    }
    if(+x.pendingAudit>0)
      out.push(item('bad','audit','Auditoría pendiente de sincronización',x.pendingAudit+' evento(s) todavía no confirmados por el servidor.'));
    const weight={bad:0,warn:1,gray:2};
    return out.sort((a,b)=>(weight[a.level]??9)-(weight[b.level]??9)||a.title.localeCompare(b.title));
  }
  const leap = year => year%4===0 && (year%100!==0 || year%400===0);
  function validISO(iso){
    if(typeof iso!=='string' || iso.length!==10 || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    const year=+iso.slice(0,4), month=+iso.slice(5,7), day=+iso.slice(8);
    return year>=1 && month>=1 && month<=12 && day>=1 &&
      day<=[31,leap(year)?29:28,31,30,31,30,31,31,30,31,30,31][month-1];
  }
  function validBirthDate(iso,today){ return validISO(today) && validISO(iso) && iso<=today; }
  function birthdaysToday({today,patients=[],studies=[]}={}){
    if(!validISO(today)) return [];
    const studiesById=new Map(studies.filter(s=>s && s.id && !s.anulado).map(s=>[s.id,s]));
    const mmdd=today.slice(5), feb28=mmdd==='02-28' && !leap(+today.slice(0,4));
    const out=[];
    for(const p of patients){
      if(!p || !p.id || p.anulado || !['activo','screening'].includes(p.estado) ||
         !studiesById.has(p.estudioId) || !validBirthDate(p.fechaNacimiento,today)) continue;
      const birthday=p.fechaNacimiento.slice(5);
      if(birthday!==mmdd && !(feb28 && birthday==='02-29')) continue;
      out.push({patientId:p.id,studyId:p.estudioId,code:String(p.codigo||''),studyCode:String(studiesById.get(p.estudioId).codigo||'')});
    }
    return out.sort((a,b)=>a.studyCode.localeCompare(b.studyCode,'es',{numeric:true}) || a.code.localeCompare(b.code,'es',{numeric:true}));
  }
  return {priorities,openState,validBirthDate,birthdaysToday};
});
