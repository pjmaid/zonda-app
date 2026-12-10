-- Optional contact details never enter ec_patients.data or the general audit,
-- clinical prompts, bulk backup, birthday push queue, or notification payload.
create schema zonda_contacts;
revoke all on schema zonda_contacts from public,anon,authenticated,service_role;
create table zonda_contacts.patient_contacts (
  patient_id text not null references public.ec_patients(id) on delete cascade,
  org_id uuid not null references public.ec_orgs(id) on delete cascade,
  study_id text not null references public.ec_studies(id) on delete cascade,
  contact_name text not null check(length(contact_name)<=160),
  whatsapp text not null check(length(whatsapp)<=40),
  email text not null check(length(email)<=254),
  revision integer not null check(revision>=1),
  primary key(org_id,study_id,patient_id)
);
create table zonda_contacts.change_log (
  id uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  actor uuid,
  org_id uuid not null references public.ec_orgs(id) on delete cascade,
  study_id text not null,
  patient_id text not null,
  action text not null check(action in ('create','update','clear')),
  revision integer not null
);
alter table zonda_contacts.patient_contacts enable row level security;
alter table zonda_contacts.change_log enable row level security;
revoke all on all tables in schema zonda_contacts from public,anon,authenticated,service_role;

-- Derive both the site and the effective role from membership. A valid bound
-- profile is mandatory, including for administrators. Never trust client scope.
create function zonda_contacts.site_for_study(requested_study text) returns uuid
language sql stable set search_path = '' as $$
  select m.org_id from public.ec_members m join public.ec_orgs o on o.id=m.org_id and o.activo
  join public.ec_studies st on st.org_id=m.org_id and st.id=requested_study
  cross join lateral (select zonda_push.profile(m.user_id,m.org_id) as data) profile
  where m.user_id=auth.uid() and m.activo and m.rol in ('admin','medico','coord')
    and profile.data is not null and coalesce(st.data->>'anulado','false')='false'
    and (m.rol='admin' or (jsonb_typeof(profile.data->'estudios')='array' and (profile.data->'estudios') ? st.id))
$$;

create function public.ec_patient_contacts_read(p_study_id text,p_patient_ids text[])
returns table(patient_id text,contact_name text,whatsapp text,email text,revision integer)
language plpgsql stable security definer set search_path = '' as $$
declare site uuid;
begin
  if p_patient_ids is null or cardinality(p_patient_ids)>100 then
    raise exception 'Solicite hasta 100 fichas por consulta.' using errcode='22023';
  end if;
  if cardinality(p_patient_ids)=0 then return; end if;
  site:=zonda_contacts.site_for_study(p_study_id);
  if site is null then return; end if;
  return query select c.patient_id,c.contact_name,c.whatsapp,c.email,c.revision
    from zonda_contacts.patient_contacts c join public.ec_patients p on p.id=c.patient_id and p.org_id=c.org_id
    where c.org_id=site and c.study_id=p_study_id and p.data->>'estudioId'=c.study_id
      and p.id=any(p_patient_ids) and coalesce(p.data->>'anulado','false')='false';
end $$;

create function public.ec_patient_contact_write(
  p_patient_id text,p_study_id text,p_contact_name text,p_whatsapp text,p_email text,p_revision integer
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  site uuid; old zonda_contacts.patient_contacts%rowtype; rev integer; event_name text;
  nm text:=btrim(coalesce(p_contact_name,'')); wa text:=btrim(coalesce(p_whatsapp,'')); em text:=btrim(coalesce(p_email,''));
begin
  if p_revision is null or p_revision<0 or length(nm)>160 or length(wa)>40 or length(em)>254
    or nm ~ '[[:cntrl:]]' or (wa<>'' and (wa !~ '^[+0-9(). -]+$' or wa !~ '[0-9]'))
    or (em<>'' and em !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+\.[^@[:space:][:cntrl:]]+$') then
    raise exception 'Revise los datos de contacto.' using errcode='22023';
  end if;
  site:=zonda_contacts.site_for_study(p_study_id);
  -- All contact writers lock the same parent row (also when inserting the
  -- first contact), preventing lost updates or a concurrent reassignment.
  perform 1 from public.ec_patients p where p.id=p_patient_id and p.org_id=site
    and p.data->>'estudioId'=p_study_id and coalesce(p.data->>'anulado','false')='false' for update of p;
  if site is null or not found then raise exception 'Ficha no disponible.' using errcode='42501'; end if;
  select * into old from zonda_contacts.patient_contacts where org_id=site and study_id=p_study_id and patient_id=p_patient_id;
  if p_revision<>coalesce(old.revision,0) then
    raise exception 'Otra persona modificó los datos de contacto. Vuelva a abrir la ficha.' using errcode='40001';
  end if;
  if (nm,wa,em)=(coalesce(old.contact_name,''),coalesce(old.whatsapp,''),coalesce(old.email,'')) then
    return coalesce(old.revision,0);
  end if;
  rev:=p_revision+1;
  if old.patient_id is null then
    insert into zonda_contacts.patient_contacts values(p_patient_id,site,p_study_id,nm,wa,em,rev);
    event_name:='create';
  else
    update zonda_contacts.patient_contacts set contact_name=nm,whatsapp=wa,email=em,revision=rev
      where patient_id=p_patient_id and org_id=site and study_id=p_study_id;
    event_name:=case when nm='' and wa='' and em='' then 'clear' else 'update' end;
  end if;
  insert into zonda_contacts.change_log(actor,org_id,study_id,patient_id,action,revision)
    values(auth.uid(),site,p_study_id,p_patient_id,event_name,rev);
  return rev;
end $$;

-- Reassignment changes only which scope is readable. Never move or erase the
-- earlier contact on a routine clinical edit. Its original scope and revision
-- remain intact if the patient returns and the user is still authorized.
revoke all on all functions in schema zonda_contacts from public,anon,authenticated,service_role;
revoke all on function public.ec_patient_contacts_read(text,text[]),public.ec_patient_contact_write(text,text,text,text,text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.ec_patient_contacts_read(text,text[]),public.ec_patient_contact_write(text,text,text,text,text,integer)
  to authenticated;
