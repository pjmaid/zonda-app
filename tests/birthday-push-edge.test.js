const {test}=require('node:test');
const assert=require('node:assert/strict');
const load=() => import('../supabase/functions/birthday-push/handler.mjs');
const {webcrypto}=require('node:crypto');
const userId='03d9df45-0068-4bba-be11-cd23d694cd85';
const url='https://edge.example.invalid/birthday-push', origin='https://zonda-app.pages.dev';
const env=k=>({SUPABASE_URL:'https://db.example.invalid',SUPABASE_ANON_KEY:'test-public',SUPABASE_SERVICE_ROLE_KEY:'test-service'})[k];
const json=(val,status=200)=>new Response(JSON.stringify(val),{status});
const req=(action,headers={})=>new Request(url,{method:'POST',headers,body:JSON.stringify({action})});
const token='a'.repeat(64);
const fixture=async extra=>{
  const {createHandler}=await load();
  const log=[], finishes=[];
  const cfg={membership:true, organization:true, endpointStatus:201, users:true, tokenOK:true, rows:[], ...extra};
  let pair;
  const send=async (url,opts={})=>{
    const u=new URL(url), body=opts.body ? JSON.parse(opts.body) : undefined;
    log.push({u,opts,body});
    if(u.pathname==='/auth/v1/user') return cfg.users?json({id:userId}):json({},401);
    if(u.pathname==='/rest/v1/ec_members') return json(cfg.membership?[{org_id:'site'}]:[]);
    if(u.pathname==='/rest/v1/ec_orgs') return json(cfg.organization?[{id:'site'}]:[]);
    if(u.pathname.endsWith('/ec_birthday_push_vapid')){ if(!pair && body.p_candidate)pair=body.p_candidate; return json(pair||null); }
    if(u.pathname.endsWith('/ec_birthday_push_job_auth')) return json(cfg.tokenOK && body.p_token===token);
    if(u.pathname.endsWith('/ec_birthday_push_claim'))return json(cfg.rows);
    if(u.pathname.endsWith('/ec_birthday_push_finish')){ finishes.push(body);return new Response(null,{status:204}); }
    return new Response(null,{status:cfg.endpointStatus});
  };
  return {run:createHandler({env,send,now:()=>Date.parse('2026-12-11T12:00Z')}),log,finishes,cfg};
};
const auth={authorization:'Bearer '+'x'.repeat(32),origin};
test('VAPID del proveedor tiene ES256 verificable, audiencia correcta y expiración acotada',async()=>{
  const {newVapid,vapidHeader}=await load();
  const k=await newVapid(),source='https://web.push.apple.com',now=Date.parse('2026-12-11T00:00Z');
  const match=/^vapid t=([^,]+), k=(\S+)$/.exec(await vapidHeader(k,source,now));
  assert.equal(match[2],k.publicKey);
  const [a,b,s]=match[1].split('.');
  assert.deepEqual(JSON.parse(Buffer.from(a,'base64url')),{typ:'JWT',alg:'ES256'});
  assert.deepEqual(JSON.parse(Buffer.from(b,'base64url')),{aud:source,sub:origin+'/',exp:now/1000+3600});
  const key=await webcrypto.subtle.importKey('raw',Buffer.from(k.publicKey,'base64url'),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  assert.ok(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Buffer.from(s,'base64url'),Buffer.from(a+'.'+b)));
});
test('la ruta de alta devuelve solo la clave pública, estable y con membresía activa',async()=>{
  const f=await fixture();
  const r=await f.run(new Request(url,{headers:auth}));
  assert.equal(r.status,200);assert.equal(r.headers.get('access-control-allow-origin'),origin);
  const info=await r.json(); assert.deepEqual(Object.keys(info),['publicKey']);assert.equal(Buffer.from(info.publicKey,'base64url').length,65);
  const second=await f.run(req('public-key',auth));assert.deepEqual(await second.json(),info);
  assert.equal(f.log.filter(x=>x.body?.p_candidate).length,1);
  for(const flag of ['membership','organization','users']){
    const b=await fixture({[flag]:false}); assert.ok([401,403].includes((await b.run(req('public-key',auth))).status));
    assert.ok(!b.log.some(x=>x.u.href.includes('ec_birthday_push_vapid')));
  }
});
test('CORS siempre permite Zonda aunque APP_URL indique otro callback o sea inválida',async()=>{
  const {createHandler}=await load();
  for(const configured of ['https://site-ficticio.invalid/recuperar', 'invalid']){
    const handle=createHandler({env:k=>k==='APP_URL'?configured:env(k),send:()=>{throw Error('no debe enviar');}});
    const preflight=await handle(new Request(url,{method:'OPTIONS',headers:{origin}}));
    assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
    assert.equal((await handle(new Request(url,{method:'OPTIONS',headers:{origin:'https://otro.invalid'}}))).status,403);
  }
});
test('un origen ajeno, un token de sesión o un token de cron inválido no pueden despachar',async()=>{
  const f=await fixture();
  for(const hdr of [auth,{'x-zonda-job':'q'.repeat(64)},{'x-zonda-job':token,origin},{'x-zonda-job':token,origin:'https://unrelated.invalid'}])
    assert.equal((await f.run(req('dispatch',hdr))).status,403);
  assert.ok(!f.log.some(x=>x.u.href.includes('ec_birthday_push_claim')));
  assert.equal((await f.run(new Request(url,{headers:{...auth,origin:'https://unrelated.invalid'}}))).status,403);
  assert.equal((await f.run(req('public-key'))).status,401);
  assert.equal((await f.run(new Request(url,{method:'POST',body:JSON.stringify({action:'public-key',unused:'x'.repeat(600)})}))).status,413);
});
test('los proveedores aprobados reciben solo push vacío y TTL limitado hasta el fin del día',async()=>{
  const row={subscription_id:'subscription',lease_id:'lease',local_day:'2026-12-11',expires_at:'2026-12-11T12:48Z',endpoint:'https://fcm.googleapis.com/fcm/send/test'};
  for(const [code,outcome] of [[201,'sent'],[200,'sent'],[404,'gone'],[410,'gone'],[401,'retry'],[302,'retry'],[503,'retry']]){
    const f=await fixture({rows:[row],endpointStatus:code});
    const resp=await f.run(req('dispatch',{'x-zonda-job':token}));assert.equal(resp.status,200);
    const counts=await resp.json();assert.equal(counts[outcome],1);
    assert.deepEqual(f.finishes,[{p_subscription_id:'subscription',p_lease_id:'lease',p_local_day:'2026-12-11',p_result:outcome}]);
    const send=f.log.find(x=>x.u.hostname==='fcm.googleapis.com');
    assert.ok(send);assert.equal(send.opts.method,'POST');assert.equal(send.opts.redirect,'manual');assert.equal(send.opts.body,undefined);
    assert.equal(send.opts.headers.TTL,'2880');assert.equal(send.opts.headers.Topic,'zonda-reminder');
    assert.ok(!Object.keys(send.opts.headers).includes('apikey'));assert.ok(!JSON.stringify(counts).includes('endpoint'));
  }
});
test('rechaza proveedores inválidos y no envía un recordatorio vencido',async()=>{
  const {providerURL}=await load();
  for(const url of ['https://fcm.googleapis.com/fcm/send/test','https://updates.push.services.mozilla.com/wpush/v2/test','https://web.push.apple.com/test','https://wns2-bl2p.notify.windows.com/w/?token=test'])
    assert.ok(providerURL(url));
  for(const url of ['https://fcm.googleapis.com.invalid/x','https://notify.windows.com.invalid/x','https://localhost/x','https://127.0.0.1/x','https://evil.invalid@fcm.googleapis.com/x','https://fcm.googleapis.com:444/x','https://web.push.apple.com/x#fragment','http://fcm.googleapis.com/x'])
    assert.equal(providerURL(url),null);
  const entries=['https://untrusted.invalid/subscribe','https://web.push.apple.com/test'].map((endpoint,i)=>({subscription_id:'s'+i,lease_id:'l',local_day:'2026-12-10',expires_at:'2026-12-11T02:00Z',endpoint}));
  const f=await fixture({rows:entries});assert.equal((await f.run(req('dispatch',{'x-zonda-job':token}))).status,200);
  assert.ok(!f.log.some(x=>x.u.hostname==='web.push.apple.com'||x.u.hostname==='untrusted.invalid'));
});

test('comprobar firma de producción no consulta la cola ni contacta a proveedores',async()=>{
  const f=await fixture({rows:[{endpoint:'https://fcm.googleapis.com/fcm/send/never'}]});
  for(const hdr of [{},auth,{'x-zonda-job':'n'.repeat(64)},{origin,'x-zonda-job':token}]){
    assert.equal((await f.run(req('check',hdr))).status,403);
  }
  const r=await f.run(req('check',{'x-zonda-job':token}));
  assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true});
  assert.deepEqual([...new Set(f.log.map(x=>x.u.hostname))],['db.example.invalid']);
  assert.deepEqual([...new Set(f.log.map(x=>x.u.pathname.split('/').pop()))],['ec_birthday_push_job_auth','ec_birthday_push_vapid']);
});
