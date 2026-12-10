-- The scheduler is enabled per installation by its administrator after deploying
-- the matching Edge Function. No embedded project URL, API key or signing secret.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

-- The request queue holds short-lived authentication headers while pg_net sends.
-- These tables are extension internals, not application-facing API resources.
revoke all on table net.http_request_queue,net._http_response from public,anon,authenticated;

create table zonda_push.scheduler_config (
  singleton boolean primary key default true check(singleton),
  project_ref text not null check(project_ref ~ '^[a-z0-9]{20}$')
);
alter table zonda_push.scheduler_config enable row level security;
revoke all on zonda_push.scheduler_config from public,anon,authenticated,service_role;

-- Generate the HMAC key in the database. Only an expiring signature travels in
-- HTTP requests. Vault encrypts the long-lived credentials and signing keys.
do $$
begin
  if not exists(select 1 from vault.secrets where name='zonda_birthday_push_hmac_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'zonda_birthday_push_hmac_v1');
  end if;
end $$;

create function zonda_push.job_signature(p_seconds text) returns text
language sql stable set search_path = '' as $$
  select encode(extensions.hmac('zonda-birthday-dispatch-v1:'||p_seconds,s.decrypted_secret,'sha256'),'hex')
  from vault.decrypted_secrets s where s.name='zonda_birthday_push_hmac_v1'
$$;

create function public.ec_birthday_push_job_auth(p_token text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare issued text; delta bigint; expected text;
begin
  if p_token is null or length(p_token)<>75 or p_token !~ '^[0-9]{10}_[0-9a-f]{64}$' then return false; end if;
  issued:=left(p_token,10);
  delta:=floor(extract(epoch from now()))::bigint-issued::bigint;
  if delta < -30 or delta>180 then return false; end if;
  expected:=zonda_push.job_signature(issued);
  return coalesce(sha256(convert_to(expected,'utf8'))=sha256(convert_to(right(p_token,64),'utf8')),false);
end $$;

create function public.ec_birthday_push_vapid(p_candidate jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare saved jsonb;
begin
  if p_candidate is not null then perform pg_advisory_xact_lock(278325701063::bigint); end if;
  select decrypted_secret::jsonb into saved from vault.decrypted_secrets where name='zonda_birthday_push_vapid_v1';
  if saved is null and p_candidate is not null then
    if not coalesce(
      jsonb_typeof(p_candidate)='object' and p_candidate->>'publicKey' ~ '^B[A-Za-z0-9_-]{86}$'
      and p_candidate#>>'{privateJwk,kty}'='EC' and p_candidate#>>'{privateJwk,crv}'='P-256'
      and p_candidate#>>'{privateJwk,d}' ~ '^[A-Za-z0-9_-]{43}$'
      and p_candidate#>>'{privateJwk,x}' ~ '^[A-Za-z0-9_-]{43}$'
      and p_candidate#>>'{privateJwk,y}' ~ '^[A-Za-z0-9_-]{43}$' and octet_length(p_candidate::text)<2048,false
    ) then raise exception 'Material de firma no válido.' using errcode='22023'; end if;
    perform vault.create_secret(p_candidate::text,'zonda_birthday_push_vapid_v1');
    saved:=p_candidate;
  end if;
  return saved;
end $$;

create function zonda_push.tick(p_force boolean default false) returns bigint
language plpgsql security definer set search_path = '' as $$
declare project_ref text; issued text; signature text; request_id bigint;
begin
  select c.project_ref into project_ref from zonda_push.scheduler_config c where c.singleton;
  if project_ref is null or (not p_force and not exists(select 1 from zonda_push.due(now()))) then return null; end if;
  issued:=floor(extract(epoch from now()))::bigint::text;
  signature:=zonda_push.job_signature(issued);
  if signature is null then raise exception 'No se configuró la firma de avisos.'; end if;
  select net.http_post(
    url:='https://'||project_ref||'.supabase.co/functions/v1/birthday-push',
    body:='{"action":"dispatch"}'::jsonb,
    headers:=jsonb_build_object('Content-Type','application/json','X-Zonda-Job',issued||'_'||signature),
    timeout_milliseconds:=55000
  ) into request_id;
  return request_id;
end $$;

create function zonda_push.configure_scheduler(p_project_ref text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare job_id bigint;
begin
  if p_project_ref is null or p_project_ref !~ '^[a-z0-9]{20}$' then raise exception 'Proyecto de Supabase no válido.'; end if;
  insert into zonda_push.scheduler_config(singleton,project_ref) values(true,p_project_ref)
    on conflict(singleton) do update set project_ref=excluded.project_ref;
  select cron.schedule('zonda-birthday-push','*/5 * * * *','select zonda_push.tick()') into job_id;
  return job_id;
end $$;
revoke all on all functions in schema zonda_push from public,anon,authenticated,service_role;
revoke all on function public.ec_birthday_push_vapid(jsonb),public.ec_birthday_push_job_auth(text)
  from public,anon,authenticated,service_role;
grant execute on function public.ec_birthday_push_vapid(jsonb),public.ec_birthday_push_job_auth(text) to service_role;
