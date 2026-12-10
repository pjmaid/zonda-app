-- Private per-device queue; no patient IDs, dates of birth or names are stored in it.
create schema if not exists zonda_push;
revoke all on schema zonda_push from public, anon, authenticated, service_role;

create table zonda_push.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid not null references public.ec_orgs(id) on delete cascade,
  endpoint text not null unique check (octet_length(endpoint) between 20 and 2000),
  timezone text not null,
  last_sent_day date,
  lease_id uuid,
  lease_day date,
  lease_until timestamptz,
  attempts smallint not null default 0
);
create index birthday_push_owner on zonda_push.subscriptions(user_id,org_id);
alter table zonda_push.subscriptions enable row level security;
revoke all on zonda_push.subscriptions from public, anon, authenticated, service_role;

-- Use the bound profile in preference to a legacy unbound email match. Ambiguous
-- or disabled profiles fail closed, including when an unrelated active copy exists.
create function zonda_push.profile(p_uid uuid,p_org uuid) returns jsonb
language sql stable set search_path = '' as $$
  with ranked as (
    select u.data,rank() over (order by case when btrim(u.data->>'authId')=p_uid::text then 0 else 1 end) as priority
    from public.ec_users u join auth.users a on a.id=p_uid
    where u.org_id=p_org and a.deleted_at is null and (a.banned_until is null or a.banned_until<=now()) and (
      btrim(u.data->>'authId')=p_uid::text or
      (nullif(btrim(u.data->>'authId'),'') is null
        and nullif(lower(btrim(u.data->>'email')),'')=nullif(lower(btrim(a.email)),''))
    )
  ), selected as (
    select (array_agg(data))[1] as data from ranked where priority=1 having count(*)=1
  )
  select data from selected where coalesce(data->>'activo','true')='true'
    and coalesce(data->>'pendiente','false')='false' and coalesce(data->>'anulado','false')='false'
$$;
create function zonda_push.endpoint_allowed(value text) returns boolean
language sql immutable strict set search_path = '' as $$
  select octet_length(value) between 20 and 2000 and value !~ '[[:space:][:cntrl:]#\\]'
    and value ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*notify\.windows\.com)(:443)?/[!-~]+$'
$$;

create function public.ec_birthday_push_register(
  p_endpoint text,p_p256dh text,p_auth text,p_timezone text default 'America/Argentina/Buenos_Aires'
) returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  site uuid;
  sub zonda_push.subscriptions%rowtype;
begin
  if actor is null then raise exception 'Sesión requerida.' using errcode='42501'; end if;
  if not coalesce(zonda_push.endpoint_allowed(p_endpoint),false)
    or coalesce(p_p256dh,'') !~ '^B[A-Za-z0-9_-]{86}$' or coalesce(p_auth,'') !~ '^[A-Za-z0-9_-]{22}$'
    or p_timezone is null or octet_length(p_timezone)>100
    or not exists(select 1 from pg_catalog.pg_timezone_names tz where tz.name=p_timezone)
    then raise exception 'Suscripción de navegador no válida.' using errcode='22023'; end if;
  -- Serialize enrollment for this account, limiting even concurrent requests.
  select m.org_id into site from public.ec_members m join public.ec_orgs o on o.id=m.org_id
    where m.user_id=actor and m.activo and o.activo for update of m;
  if site is null or zonda_push.profile(actor,site) is null then
    raise exception 'Cuenta sin acceso activo al centro.' using errcode='42501';
  end if;
  select * into sub from zonda_push.subscriptions where endpoint=p_endpoint for update;
  if found then
    if sub.user_id<>actor or sub.org_id<>site then
      raise exception 'Renová la suscripción de este navegador.' using errcode='23505';
    end if;
    update zonda_push.subscriptions set timezone=p_timezone where id=sub.id;
    return;
  end if;
  if (select count(*) from zonda_push.subscriptions where user_id=actor and org_id=site)>=12 then
    raise exception 'Se alcanzó el límite de dispositivos para la cuenta.' using errcode='54000';
  end if;
  insert into zonda_push.subscriptions(user_id,org_id,endpoint,timezone) values(actor,site,p_endpoint,p_timezone);
end $$;

create function public.ec_birthday_push_unregister(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from zonda_push.subscriptions s where s.user_id=auth.uid() and s.endpoint=p_endpoint
$$;
create function public.ec_birthday_push_enabled(p_endpoint text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from zonda_push.subscriptions s join public.ec_members m on m.user_id=s.user_id and m.org_id=s.org_id
    join public.ec_orgs o on o.id=m.org_id
    where s.user_id=auth.uid() and s.endpoint=p_endpoint and m.activo and o.activo and zonda_push.profile(s.user_id,s.org_id) is not null)
$$;

-- Avoid raising on malformed dates in imported/historical records. Check MM-DD
-- first to avoid running a conversion for every patient on each scheduler tick.
create function zonda_push.birthday_on(dob text,local_day date) returns boolean
language plpgsql immutable strict set search_path = '' as $$
declare month_day text := substring(dob,6,5);
begin
  if month_day<>to_char(local_day,'MM-DD') and not
    (month_day='02-29' and to_char(local_day,'MM-DD')='02-28' and extract(day from local_day+1)=1)
    then return false; end if;
  if length(dob)<>10 or dob !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return false; end if;
  return dob::date<=local_day;
exception when invalid_datetime_format or datetime_field_overflow then return false;
end $$;

create function zonda_push.due(p_now timestamptz) returns table(id uuid,local_day date,expires_at timestamptz)
language sql stable set search_path = '' as $$
  select s.id, z.local_time::date,(z.local_time::date+1)::timestamp at time zone s.timezone
  from zonda_push.subscriptions s
  join public.ec_members m on m.user_id=s.user_id and m.org_id=s.org_id and m.activo
  join public.ec_orgs o on o.id=m.org_id and o.activo
  cross join lateral (select p_now at time zone s.timezone as local_time) z
  cross join lateral (select zonda_push.profile(s.user_id,s.org_id) as data) profile
  where z.local_time::time>=time '09:00' and z.local_time::time<time '21:00'
    and (s.last_sent_day is null or s.last_sent_day<z.local_time::date)
    and (s.lease_until is null or s.lease_until<=p_now)
    and (s.lease_day is distinct from z.local_time::date or s.attempts<8)
    and profile.data is not null and exists (
      select 1 from public.ec_patients p join public.ec_studies st
        on st.org_id=p.org_id and st.id=p.data->>'estudioId'
      where p.org_id=s.org_id and coalesce(st.data->>'anulado','false')='false'
        and coalesce(p.data->>'anulado','false')='false' and p.data->>'estado'='activo'
        and (m.rol='admin' or (jsonb_typeof(profile.data->'estudios')='array' and (profile.data->'estudios') ? st.id))
        and zonda_push.birthday_on(p.data->>'fechaNacimiento',z.local_time::date)
    )
$$;
create function public.ec_birthday_push_claim(p_limit integer default 50)
returns table(subscription_id uuid, lease_id uuid, local_day date, endpoint text,expires_at timestamptz)
language sql security definer set search_path = '' as $$
  with eligible as materialized (
    select s.id,d.local_day,d.expires_at from zonda_push.due(now()) d join zonda_push.subscriptions s on s.id=d.id
    order by s.attempts,s.id limit greatest(1,least(coalesce(p_limit,50),100)) for update of s skip locked
  )
  update zonda_push.subscriptions s set lease_day=e.local_day,lease_id=gen_random_uuid(),
    lease_until=now()+interval '10 minutes',attempts=case when s.lease_day=e.local_day then s.attempts+1 else 1 end
  from eligible e where e.id=s.id and (s.lease_until is null or s.lease_until<=now())
    and (s.last_sent_day is null or s.last_sent_day<e.local_day)
  returning s.id,s.lease_id,e.local_day,s.endpoint,e.expires_at
$$;

create function public.ec_birthday_push_finish(p_subscription_id uuid,p_lease_id uuid,p_local_day date,p_result text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_result in ('gone','invalid') then
    delete from zonda_push.subscriptions where id=p_subscription_id and lease_id=p_lease_id and lease_day=p_local_day;
  elsif p_result='sent' then
    update zonda_push.subscriptions set last_sent_day=p_local_day,lease_id=null,lease_until=null,attempts=0
      where id=p_subscription_id and lease_id=p_lease_id and lease_day=p_local_day;
  elsif p_result='retry' then
    update zonda_push.subscriptions set lease_id=null,lease_until=now()+least(interval '60 minutes',interval '5 minutes'*greatest(1,attempts))
      where id=p_subscription_id and lease_id=p_lease_id and lease_day=p_local_day;
  else raise exception 'Resultado de envío desconocido.' using errcode='22023'; end if;
end $$;

revoke all on all functions in schema zonda_push from public,anon,authenticated,service_role;
revoke all on function public.ec_birthday_push_register(text,text,text,text),public.ec_birthday_push_unregister(text),
  public.ec_birthday_push_enabled(text),public.ec_birthday_push_claim(integer),public.ec_birthday_push_finish(uuid,uuid,date,text)
  from public,anon,authenticated,service_role;
grant execute on function public.ec_birthday_push_register(text,text,text,text),public.ec_birthday_push_unregister(text),
  public.ec_birthday_push_enabled(text) to authenticated;
grant execute on function public.ec_birthday_push_claim(integer),public.ec_birthday_push_finish(uuid,uuid,date,text) to service_role;
