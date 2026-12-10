const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {attach,phoneURL,emailURL}=require('../patient-contacts.js');
const wait=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const elements=new Map(),rows=new Map(),calls=[],f={failRead:false,loseReply:false,grant:true,allowDiscard:true};
  function el(id){
    if(!elements.has(id))elements.set(id,{value:'',events:{},textContent:'',classList:{contains:()=>false},addEventListener(k,fn){this.events[k]=fn;},click(){return this.events.click?.();},focus(){}});
    return elements.get(id);
  }
  const ctx={session:{},scope:'site-A / medico A'},doc={getElementById:el,querySelectorAll:()=>[]};
  const request=async(fn,args)=>{
    calls.push({fn,args});if(f.gate){const gate=f.gate;f.gate=null;await gate;}
    const key=id=>args.p_study_id+'/'+id;
    if(fn==='ec_patient_contacts_read'){
      if(f.failRead)throw Error('net');
      return args.p_patient_ids.map(id=>rows.get(key(id))).filter(Boolean).map(x=>structuredClone(x));
    }
    const old=rows.get(key(args.p_patient_id));if((old?.revision||0)!==args.p_revision)throw Object.assign(Error('conflict'),{code:'40001'});
    if(f.failWrite)throw Error('net');
    const rev=(old?.revision||0)+1;rows.set(key(args.p_patient_id),{patient_id:args.p_patient_id,contact_name:args.p_contact_name,whatsapp:args.p_whatsapp,email:args.p_email,revision:rev});
    if(f.loseReply){f.loseReply=false;throw Error('respuesta perdida');}return rev;
  };
  const ui=attach({doc,getContext:()=>f.grant?ctx:null,getBirthdays:()=>[],request,notify(){},confirmDiscard:()=>f.allowDiscard});
  const set=(id,v)=>{el(id).value=v;};
  const open=async(id,study='A')=>{
    set('paEstudio',study);set('paId',id||'');ui.openEditor(id,study);el('paContactPanel').open=true;el('paContactPanel').events.toggle();await wait();
  };
  return Object.assign(f,{ui,set,el,open,calls,rows,ctx});
}
test('el alta puede guardar y vaciar el contacto sin incrustarlo en el objeto clínico',async()=>{
  const f=fixture();await f.open('');assert.equal(f.calls.length,0);
  f.set('paContactName','Ejemplo');f.set('paContactEmail','example+demo@example.invalid');f.set('paContactWhatsApp','+54 9 11 1111 1111');
  const p={id:'p1',estudioId:'A'};assert.equal(f.ui.validate(),true);assert.equal(await f.ui.saveAfterPatient(p),true);assert.deepEqual(p,{id:'p1',estudioId:'A'});
  assert.equal(f.rows.get('A/p1').contact_name,'Ejemplo');assert.equal(f.rows.get('A/p1').revision,1);
  await f.open('p1');f.set('paContactName','');f.set('paContactEmail','');f.set('paContactWhatsApp','');
  await f.el('paContactSave').click();assert.equal(f.rows.get('A/p1').revision,2);assert.equal(f.rows.get('A/p1').email,'');
});
test('un fallo parcial permite guardar solo el contacto y una respuesta perdida se reconcilia sin duplicar',async()=>{
  const f=fixture();await f.open('');f.set('paContactName','Ficticio');f.failWrite=true;
  const p={id:'p1',estudioId:'A',codigo:'demo1'};assert.equal(await f.ui.saveAfterPatient(p),false);f.set('paId',p.id);
  assert.equal(f.ui.retryOfSavedPatient(p,{...p}),true);assert.equal(f.ui.retryOfSavedPatient({...p,codigo:'demo2'},p),false);
  assert.equal(f.el('paContactName').value,'Ficticio');assert.equal(f.el('paContactSave').hidden,false);
  f.failWrite=false;f.loseReply=true;await f.el('paContactSave').click();assert.equal(f.rows.get('A/p1').revision,1);assert.equal(f.ui.canLeave(),true);
  await f.open('p1');assert.equal(f.el('paContactName').value,'Ficticio');
});
test('un conflicto conserva la edición hasta poder consultar la versión vigente, sin sobrescribir',async()=>{
  const f=fixture();await f.open('p1');f.set('paContactName','Mi edición');
  f.rows.set('A/p1',{patient_id:'p1',revision:1,contact_name:'Otra edición'});
  await f.el('paContactSave').click();assert.match(f.el('paContactInfo').textContent,/Otra persona/);
  f.failRead=true;f.el('paContactRetry').click();await wait();assert.equal(f.el('paContactName').value,'Mi edición');
  f.allowDiscard=false;assert.equal(f.ui.canLeave(),false);await f.el('paContactSave').click();assert.equal(f.rows.get('A/p1').contact_name,'Otra edición');
  f.failRead=false;f.allowDiscard=true;f.el('paContactRetry').click();await wait();assert.equal(f.el('paContactName').value,'Otra edición');
});
test('estudio distinto, modo local y respuestas tardías no transfieren contacto entre fichas',async()=>{
  const f=fixture();f.rows.set('A/p1',{patient_id:'p1',revision:1,contact_name:'PERSONA DE A'});
  await f.open('p1');f.set('paEstudio','B');f.ui.studyChanged();assert.equal(f.el('paContactName').value,'');
  await f.ui.saveAfterPatient({id:'p1',estudioId:'B'});assert.equal(f.rows.has('B/p1'),false);
  let finish;f.gate=new Promise(r=>finish=r);await f.open('p1');await f.open('p2');finish();await wait();assert.equal(f.el('paContactName').value,'');
  f.grant=false;await f.open('p1');assert.match(f.el('paContactInfo').textContent,/online/);assert.equal(f.el('paContactName').disabled,true);
});
test('enlaces manuales de WhatsApp y correo no aceptan cabeceras inyectadas ni protocolo clínico',()=>{
  assert.equal(phoneURL('+54 9 11 1111-1111'),'https://wa.me/5491111111111');
  assert.equal(phoneURL('1111111111'),'');assert.equal(phoneURL('+1123456789?text=demo'),'');
  assert.equal(emailURL('demo+alias@example.invalid'),'mailto:demo%2Balias@example.invalid');
  for(const s of ['a@example.invalid?subject=test','a@example.invalid\r\nbcc:test@example.invalid','a@example.invalid,b@example.invalid','x%0d%0abcc@example.invalid'])assert.equal(emailURL(s),'');
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  for(const field of ['paContactName','paContactWhatsApp','paContactEmail'])assert.equal((html.match(new RegExp(field,'g'))||[]).length,2,'solo label + input, nunca IA ni datos clínicos');
});
