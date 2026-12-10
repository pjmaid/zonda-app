const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const {attach}=require('../birthday-demo.js');
const orgId='55e431c7-c6a9-4e71-91a0-5fea8b21a184';

class Element {
  constructor(tag){ this.tag=tag;this.events={};this.children=[];this.content='';}
  addEventListener(event,handler){this.events[event]=handler;}
  append(...nodes){for(const n of nodes)this.children.push(...(n.tag==='#fragment'?n.children:[n]));}
  replaceChildren(...nodes){this.children=[];this.content='';this.append(...nodes);}
  set textContent(x){this.content=x;this.children=[];}
  get textContent(){return this.content+this.children.map(n=>n.textContent).join(' ');}
}
function setup(){
  const panel=new Element('details'),body=new Element('div');
  let ctx=null;panel.hidden=true;panel.open=false;
  const doc={getElementById:id=>({birthdayDemo:panel,birthdayDemoBody:body})[id],createElement:t=>new Element(t),createDocumentFragment:()=>new Element('#fragment')};
  const api=attach({document:doc,context:()=>ctx});
  return {panel,body,api,set:x=>{ctx=x;api.refresh();},open:()=>{panel.open=true;panel.events.toggle();}};
}
const mark='centro-demo-2026-11';
const a={id:'a',codigo:'PROTO-A',muestraZonda:mark},b={id:'b',codigo:'PROTO-B',muestraZonda:mark};
test('el centro demo muestra el ejemplo al abrirlo y limpia el panel al perder el acceso',()=>{
  const h=setup();h.set({orgId:'otro',studies:[a]});h.open();
  assert.equal(h.panel.hidden,true); assert.equal(h.body.textContent,'');
  h.set({orgId,studies:[a]});assert.equal(h.panel.hidden,false);assert.equal(h.body.textContent,'');
  h.open();assert.match(h.body.textContent,/Lucía Ejemplo/);
  h.set(null);assert.equal(h.panel.open,false);assert.equal(h.panel.hidden,true);assert.equal(h.body.textContent,'');
  h.set({orgId,studies:[a]});h.open();h.api.clear();assert.equal(h.body.textContent,'');
});
test('cada fila muestra su protocolo visible, prefiere estudios de muestra e ignora fichas reales y estudios anulados',()=>{
  const h=setup();h.set({orgId,patients:[{contact_name:'FICHA_PRIVADA'}],studies:[{id:'s3',codigo:'NO-PRIORITARIO'},{id:'s4',codigo:'ANULADO',anulado:true},b,a]});h.open();
  const list=h.body.children.find(e=>e.tag==='ul');assert.equal(list.children.length,2);
  assert.match(list.children[0].textContent,/Lucía Ejemplo.*CUM-DEMO-01.*PROTO-A.*XXXX-0101.*lucia@example.invalid/);
  assert.match(list.children[1].textContent,/Mateo Muestra.*CUM-DEMO-02.*PROTO-B.*XXXX-0102.*mateo@example.invalid/);
  assert.doesNotMatch(h.body.textContent,/NO-PRIORITARIO|ANULADO|FICHA_PRIVADA/);
  function flatten(e){return [e,...e.children.flatMap(flatten)];}
  assert.equal(flatten(h.body).some(e=>['a','button','img','iframe','form'].includes(e.tag)),false);
  h.set({orgId,studies:[b]});assert.doesNotMatch(h.body.textContent,/PROTO-A/);assert.equal(h.body.textContent.split('PROTO-B').length,3);
  h.set({orgId,studies:[]});assert.doesNotMatch(h.body.textContent,/CUM-DEMO/);
});
test('la notificación ilustrativa reproduce exactamente el aviso genérico del service worker',async()=>{
  let message,rendered;const events={};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../birthday-sw.js'),'utf8'),{self:{
    addEventListener:(t,f)=>{events[t]=f;},
    registration:{showNotification:(title,opts)=>{message={title,body:opts.body};return Promise.resolve();}}
  }});
  events.push({waitUntil:p=>{rendered=p;}});await rendered;
  const h=setup();h.set({orgId,studies:[a,b]});h.open();
  const n=h.body.children.find(e=>e.tag==='blockquote');
  assert.deepEqual(n.children.map(e=>e.textContent),[message.title,message.body]);
  assert.doesNotMatch(n.textContent,/Lucía|Mateo|PROTO|CUM-DEMO|WhatsApp|Correo/);
});
