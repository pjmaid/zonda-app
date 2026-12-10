// Web Push (RFC 8030), VAPID ES256 (RFC 8292). Sending no payload keeps the
// message generic and removes the need to retain device encryption secrets.
const PRODUCTION = 'https://zonda-app.pages.dev';
const encoder = new TextEncoder();
const MAX_BATCH = 30;
const REQUEST_TIMEOUT = 7500;
const JOB_TOKEN = /^[A-Za-z0-9_+=/-]{32,128}$/;
const TIMEOUT = () => AbortSignal.timeout(REQUEST_TIMEOUT);
const trustedHosts = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com']);
const b64 = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const jwtPart = obj => b64(encoder.encode(JSON.stringify(obj)));
export function providerURL(value) {
  if(typeof value !== 'string' || value.length > 4096 || !value.startsWith('https://') || /[\s\\#]/.test(value)) return null;
  try {
    const u = new URL(value);
    if(u.protocol !== 'https:' || u.username || u.password || u.port || u.pathname==='/' && !u.search) return null;
    if(!trustedHosts.has(u.hostname) && !/^(?:[a-z0-9-]+\.)+notify\.windows\.com$/.test(u.hostname)) return null;
    return u;
  } catch { return null; }
}
export async function newVapid() {
  const pair = await crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, true, ['sign','verify']);
  return {publicKey:b64(await crypto.subtle.exportKey('raw',pair.publicKey)), privateJwk:await crypto.subtle.exportKey('jwk',pair.privateKey)};
}
function goodPair(k) {
  return typeof k?.publicKey==='string' && /^B[A-Za-z0-9_-]{86}$/.test(k.publicKey) &&
    k?.privateJwk?.kty==='EC' && k.privateJwk.crv==='P-256' && /^[A-Za-z0-9_-]{43}$/.test(k.privateJwk.d || '');
}
export async function vapidHeader(pair, origin, now = Date.now()) {
  const key = await crypto.subtle.importKey('jwk',pair.privateJwk,{name:'ECDSA', namedCurve:'P-256'},false,['sign']);
  const data = jwtPart({typ:'JWT',alg:'ES256'}) + '.' + jwtPart({aud:origin,exp:Math.floor(now/1000)+3600,sub:PRODUCTION+'/'});
  const sig = await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,encoder.encode(data));
  return 'vapid t='+data+'.'+b64(sig)+', k='+pair.publicKey;
}
async function smallRequest(req) {
  const reader=req.body?.getReader();
  if(!reader) return {status:400};
  let n=0, body='';
  const decoder=new TextDecoder();
  try {
    while(true){
      const {done,value}=await reader.read(); if(done) break;
      n+=value.byteLength;
      if(n>512){ await reader.cancel(); return {status:413}; }
      body+=decoder.decode(value,{stream:true});
    }
    return {value:JSON.parse(body+decoder.decode())};
  } catch {return {status:400};}
  finally {reader.releaseLock();}
}
// Validate the stored key pair locally. No queue access and no external call.
async function verifyPairLocally(pair) {
  const b64raw=pair.publicKey.replaceAll('-','+').replaceAll('_','/');
  const raw=Uint8Array.from(atob(b64raw),c=>c.charCodeAt(0));
  const alg={name:'ECDSA',namedCurve:'P-256'};
  const [priv,pub]=await Promise.all([
    crypto.subtle.importKey('jwk',pair.privateJwk,alg,false,['sign']),
    crypto.subtle.importKey('raw',raw,alg,false,['verify'])
  ]);
  const bytes=crypto.getRandomValues(new Uint8Array(32));
  const sigAlg={name:'ECDSA',hash:'SHA-256'};
  const signature=await crypto.subtle.sign(sigAlg,priv,bytes);
  if(!(await crypto.subtle.verify(sigAlg,pub,signature,bytes))) throw new Error('VAPID_PAIR_MISMATCH');
}
export function createHandler({env, send, now=Date.now}) {
  const base = (env('SUPABASE_URL')||'').replace(/\/+$/,'');
  const service = env('SUPABASE_SERVICE_ROLE_KEY'), anon = env('SUPABASE_ANON_KEY');
  const appOrigins = new Set([PRODUCTION]);
  try {
    const configured = new URL(env('APP_URL') || PRODUCTION);
    if(configured.protocol==='https:' && !configured.username && !configured.password) appOrigins.add(configured.origin);
  } catch { /* An unrelated invalid callback URL must not disable the production UI or scheduler. */ }
  const dbHeaders = {apikey:service,authorization:'Bearer '+service,'content-type':'application/json'};
  async function rpc(name,args) {
    const r = await send(base+'/rest/v1/rpc/'+name,{method:'POST',headers:dbHeaders,body:JSON.stringify(args),redirect:'error',signal:TIMEOUT()});
    if(!r.ok) throw new Error('RPC_FAILED');
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  }
  async function keyPair() {
    let pair = await rpc('ec_birthday_push_vapid',{p_candidate:null});
    if(pair===null) pair=await rpc('ec_birthday_push_vapid',{p_candidate:await newVapid()});
    if(!goodPair(pair)) throw new Error('VAPID_UNAVAILABLE');
    return pair;
  }
  async function authorizeUser(req) {
    const auth=req.headers.get('authorization')||'';
    if(!/^Bearer [^\s]{16,8192}$/i.test(auth)) return 401;
    const r=await send(base+'/auth/v1/user',{headers:{apikey:anon,authorization:auth},redirect:'error',signal:TIMEOUT()});
    if(!r.ok) return r.status>=500?503:401;
    const u=await r.json();
    if(typeof u.id!=='string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(u.id)) return 401;
    const m=await send(base+'/rest/v1/ec_members?select=org_id&user_id=eq.'+encodeURIComponent(u.id)+'&activo=eq.true&limit=1',{headers:dbHeaders,redirect:'error',signal:TIMEOUT()});
    if(!m.ok) return 503;
    const orgId=(await m.json())?.[0]?.org_id;
    if(!orgId) return 403;
    const o=await send(base+'/rest/v1/ec_orgs?select=id&id=eq.'+encodeURIComponent(orgId)+'&activo=eq.true&limit=1',{headers:dbHeaders,redirect:'error',signal:TIMEOUT()});
    if(!o.ok) return 503;
    return (await o.json())?.[0]?.id===orgId?200:403;
  }
  async function dispatch() {
    const pair=await keyPair(); // No lease will be consumed if signing is unavailable.
    const rows=await rpc('ec_birthday_push_claim',{p_limit:MAX_BATCH});
    if(!Array.isArray(rows) || rows.length>MAX_BATCH) throw new Error('CLAIM_FAILED');
    const count={claimed:rows.length,sent:0,gone:0,retry:0,failedToRecord:0}, authByOrigin=new Map();
    const deliver=async row=>{
      let result='retry';
      try {
        const u=providerURL(row.endpoint), deadline=Date.parse(row.expires_at);
        if(!u) result='gone';
        else if(Number.isFinite(deadline) && deadline>now()){
          if(!authByOrigin.has(u.origin)) authByOrigin.set(u.origin,vapidHeader(pair,u.origin,now()));
          const ttl=Math.min(86400, Math.max(0,Math.floor((deadline-now())/1000)));
          const r=await send(u.href,{method:'POST',headers:{Authorization:await authByOrigin.get(u.origin),
            TTL:String(ttl),Urgency:'normal',Topic:'zonda-reminder'},redirect:'manual',signal:TIMEOUT()});
          // Never follow a redirect or forward credentials to a second host.
          result = r.status>=200 && r.status<300 ? 'sent' : (r.status===404 || r.status===410 ? 'gone':'retry');
          if(r.body) await r.body.cancel().catch(()=>{});
        }
      } catch { result='retry'; }
      try {
        await rpc('ec_birthday_push_finish',{p_subscription_id:row.subscription_id,p_lease_id:row.lease_id,p_local_day:row.local_day,p_result:result});
        count[result]++;
      } catch { count.failedToRecord++; }
    };
    for(let i=0;i<rows.length;i+=10) await Promise.all(rows.slice(i,i+10).map(deliver));
    return count;
  }
  return async req=>{
    const origin=req.headers.get('origin');
    const headers={'content-type':'application/json','cache-control':'no-store','vary':'Origin'};
    if(appOrigins.has(origin)){ headers['access-control-allow-origin']=origin;headers['access-control-allow-headers']='authorization, apikey, x-client-info, content-type';headers['access-control-allow-methods']='GET, POST, OPTIONS'; }
    const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
    // Browser preflights never need or receive scheduler credentials.
    if(origin && !appOrigins.has(origin)) return reply({error:'Origen no autorizado.'},403);
    if(req.method==='OPTIONS') return new Response(null,{status:204,headers});
    if(req.method!=='GET' && req.method!=='POST') return reply({error:'Método no admitido.'},405);
    if(!base || !service || !anon) return reply({error:'El servicio no está configurado.'},503);
    try {
      let action='public-key';
      if(req.method==='POST'){
        if(Number(req.headers.get('content-length')||0)>512) return reply({error:'Solicitud no válida.'},413);
        const input=await smallRequest(req);
        if(input.status) return reply({error:'Solicitud no válida.'},input.status);
        action=input.value?.action;
      }
      if(action==='public-key'){
        const status=await authorizeUser(req);
        if(status!==200) return reply({error:status===503?'El servicio no está disponible.':'Se requiere una cuenta activa del centro.'},status);
        const {publicKey}=await keyPair();
        return reply({publicKey});
      }
      if(action!=='dispatch' && action!=='check') return reply({error:'Acción no admitida.'},400);
      const token=req.headers.get('x-zonda-job')||'';
      if(origin || !JOB_TOKEN.test(token) || (await rpc('ec_birthday_push_job_auth',{p_token:token}))!==true) return reply({error:'No autorizado.'},403);
      if(action==='check'){ await verifyPairLocally(await keyPair()); return reply({ok:true}); }
      const counts=await dispatch();
      return reply(counts,counts.failedToRecord?503:200);
    } catch { return reply({error:'No se pudo completar la operación. Volvé a intentar.'},503); }
  };
}
