const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=path.join(__dirname,'..');
const fakes=[
  {p:'participant-A',study:'protocol-A',code:'DEMO-A-001',studyCode:'DEMO-ALFA',name:'Ficticia Alfa',wa:'+12025550110',email:'alfa@example.invalid'},
  {p:'participant-B',study:'protocol-B',code:'DEMO-B-002',studyCode:'DEMO-BETA',name:'Ficticio Beta',wa:'+12025550111',email:'beta@example.invalid'}
];
const {birthdaysToday}=require('../today-rules.js');
const due=()=>birthdaysToday({today:'2026-12-10',studies:fakes.map(r=>({id:r.study,codigo:r.studyCode})),patients:fakes.map(r=>({id:r.p,estudioId:r.study,estado:'activo',codigo:r.code,fechaNacimiento:'1980-12-10'}))});
const worker=fs.readFileSync(path.join(root,'birthday-sw.js'),'utf8');
test('dos cumpleaños del mismo día despiertan un solo recordatorio genérico sin revelar contactos',async()=>{
  const rows=due();
  assert.equal(rows.length,2);
  for(const r of rows) assert.deepEqual(Object.keys(r).sort(),['code','patientId','studyCode','studyId']);
  const {createHandler,newVapid}=await import('../supabase/functions/birthday-push/handler.mjs');
  const pair=await newVapid(), actions=[], notifications=[], providerCalls=[];
  const json=o=>new Response(JSON.stringify(o),{status:200}),endpoint='https://fcm.googleapis.com/fcm/send/ficticio';
  const edge=createHandler({
    env:k=>({SUPABASE_URL:'https://db.example.invalid',SUPABASE_ANON_KEY:'fake-anon',SUPABASE_SERVICE_ROLE_KEY:'fake-role'})[k],
    now:()=>Date.parse('2026-12-10T13:00:00Z'),
    send:async (url,opts)=>{
      if(url===endpoint){providerCalls.push({endpoint:url,headers:opts.headers,body:opts.body});return new Response(null,{status:201});}
      const action=new URL(url).pathname.split('/').pop(); actions.push(action);
      switch(action){
        case 'ec_birthday_push_job_auth':return json(true);
        case 'ec_birthday_push_vapid':return json(pair);
        case 'ec_birthday_push_claim':return json(rows.length?[{subscription_id:'fake-device',lease_id:'lease',local_day:'2026-12-10',expires_at:'2026-12-11T03:00:00Z',endpoint}]:[]);
        case 'ec_birthday_push_finish':return new Response(null,{status:204});
        default:throw new Error('El envío nunca debe consultar fichas ni contactos.');
      }
    }
  });
  const result=await edge(new Request('https://edge.example.invalid/birthday-push',{method:'POST',headers:{'x-zonda-job':'x'.repeat(64)},body:JSON.stringify({action:'dispatch'})}));
  assert.equal(result.status,200);assert.equal((await result.json()).sent,1);
  assert.equal(providerCalls.length,1); assert.equal(providerCalls[0].body,undefined);
  assert.ok(!actions.includes('ec_patient_contacts_read'));
  const handlers={};
  vm.runInNewContext(worker,{URL,self:{
    addEventListener:(k,fn)=>handlers[k]=fn,
    registration:{showNotification:(title,options)=>notifications.push({title,options})}
  }});
  let finished;
  handlers.push({get data(){throw Error('La pantalla bloqueada nunca debe leer un payload.');},waitUntil:p=>{finished=p;}});
  await finished;
  assert.equal(notifications.length,1); assert.equal(notifications[0].title,'Zonda');
  assert.match(notifications[0].options.body,/recordatorio/i);
  const visible=JSON.stringify({providerCalls,notifications});
  for(const data of fakes) for(const value of Object.values(data)) assert.ok(!visible.includes(value),'No debe salir '+value);
  assert.doesNotMatch(visible,/cumpleaños|1980-12-10|mailto:|wa\.me/i);
});

// In-memory DOM for the contact panel, exercising the shipped contact module
// with its real RPC argument shapes. No dependency on a browser or network.
class El {
  constructor(tag){this.tag=tag;this.attrs={};this.children=[];this.listeners={};this.value='';this.text='';this.className='';this.flags=new Set();this.classList={contains:k=>this.flags.has(k)};}
  addEventListener(k,fn){this.listeners[k]=fn;}
  append(...nodes){nodes.forEach(n=>{n.parent=this;this.children.push(n);});}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(c=>c!==this);}
  setAttribute(k,v){this.attrs[k]=v;}
  getAttribute(k){return this.attrs[k]??null;}
  set textContent(t){this.text=t;this.children=[];}
  get textContent(){return this.text+this.children.map(c=>c.textContent).join(' ');}
  all(){return this.children.flatMap(c=>[c,...c.all()]);}
  querySelectorAll(s){assert.equal(s,'li[data-patient-id]');return this.children.filter(c=>c.tag==='li'&&c.getAttribute('data-patient-id'));}
}
function dashboardFixture(){
  const {attach}=require('../patient-contacts.js'), id=new Map(), requests=[], ctx={session:{},scope:'site-1'};
  const el=k=>{if(!id.has(k))id.set(k,new El(k)); return id.get(k);};
  const doc={getElementById:el,createElement:t=>new El(t),querySelectorAll(s){
    assert.equal(s,'#birthdayRows .birthday-contact');return el('birthdayRows').all().filter(x=>x.className==='birthday-contact');}};
  const list=el('birthdayRows'), items=due();
  for(const r of items){
    const li=new El('li');li.setAttribute('data-patient-id',r.patientId);li.setAttribute('data-study-id',r.studyId);
    const label=new El('span');label.textContent='Paciente '+r.code+' · Estudio '+r.studyCode;
    li.append(label);list.append(li);
  }
  let active=ctx, requestGate=null, access=items;
  const request=async (rpc,args)=>{
    assert.equal(rpc,'ec_patient_contacts_read');requests.push(args);
    if(requestGate) await requestGate;
    return fakes.filter(r=>r.study===args.p_study_id && args.p_patient_ids.includes(r.p))
      .map(r=>({patient_id:r.p,contact_name:r.name,whatsapp:r.wa,email:r.email,revision:1}));
  };
  const api=attach({doc,request,getContext:()=>active,getBirthdays:()=>access,notify(){},confirmDiscard:()=>true});
  return {api,list,el,ctx,items,requests,setActive:a=>active=a,setRows:rows=>access=rows,setGate:g=>requestGate=g};
}
test('Hoy asocia cada nombre y sus enlaces de WhatsApp y correo con la fila de su protocolo',async()=>{
  const f=dashboardFixture();
  await f.api.dashboard();
  assert.equal(f.list.children.length,2);
  for(const r of fakes){
    const li=f.list.children.find(li=>li.getAttribute('data-patient-id')===r.p);
    assert.ok(li);const details=li.children.filter(c=>c.className==='birthday-contact');assert.equal(details.length,1);
    for(const value of [r.studyCode,r.code,r.name,r.wa,r.email]) assert.ok(li.textContent.includes(value),value);
    const peer=fakes.find(x=>x.p!==r.p);
    for(const value of [peer.studyCode,peer.name,peer.email,peer.wa])assert.ok(!li.textContent.includes(value),value);
    const links=details[0].all().filter(n=>n.tag==='a');
    assert.deepEqual(links.map(a=>a.href).sort(),['https://wa.me/'+r.wa.slice(1),'mailto:'+r.email].sort());
    for(const a of links){assert.match(a.rel,/noreferrer/); assert.equal(a.referrerPolicy,'no-referrer');}
  }
  assert.deepEqual(f.requests,[{p_study_id:fakes[0].study,p_patient_ids:[fakes[0].p]},{p_study_id:fakes[1].study,p_patient_ids:[fakes[1].p]}]);
  await f.api.dashboard();assert.equal(f.requests.length,2);
  f.el('view-dashboard').flags.add('hidden');await f.api.dashboard();assert.ok(!f.list.textContent.includes(fakes[0].name));
  f.el('view-dashboard').flags.clear();await f.api.dashboard();assert.ok(f.list.textContent.includes(fakes[0].name));
  f.setActive(null); f.api.reset();
  for(const r of fakes)assert.ok(!f.list.textContent.includes(r.name));
});
test('una respuesta de contactos pendiente queda sin efecto si el usuario sale o pierde el estudio',async()=>{
  const f=dashboardFixture(); let release;f.setGate(new Promise(resolve=>{release=resolve;}));
  const p=f.api.dashboard(); f.setRows(f.items.slice(1));release();await p;
  assert.ok(!f.list.textContent.includes(fakes[0].name));assert.ok(f.list.textContent.includes(fakes[1].name));
  let release2;f.setGate(new Promise(resolve=>{release2=resolve;}));
  const again=f.api.dashboard(true);f.setActive(null);f.api.reset();release2();await again;
  for(const r of fakes){assert.ok(!f.list.textContent.includes(r.name));assert.ok(!f.list.textContent.includes(r.email));}
});
