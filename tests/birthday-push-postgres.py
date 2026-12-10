#!/usr/bin/env python3
"""Prueba SQL de cumpleaños en un clúster local, efímero y exclusivamente sintético.
PG_BIN_DIR=/ruta/a/postgresql/17/bin python3 tests/birthday-push-postgres.py
Solo usa initdb, pg_ctl y psql locales; no acepta una conexión existente.
"""
import base64
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess as sp
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / 'supabase/migrations'
BIN = Path(os.environ.get('PG_BIN_DIR', str(Path(shutil.which('initdb') or '/not-found/initdb').parent)))
A, B, O, P = [f'00000000-0000-4000-8000-{n:012d}' for n in (101,102,1,2)]
E = 'https://fcm.googleapis.com/fcm/send/' + 'q'*80
E2 = E + 'b'
def b64(raw): return base64.urlsafe_b64encode(raw).decode().rstrip('=')
KEY = b64(bytes([4]) + bytes(range(64)))
AUTH = b64(bytes(range(16)))

def integration(run, sql, cmd, env):
    run("""
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; grant usage on schema auth to authenticated, service_role;
      create schema extensions; create extension pgcrypto schema extensions;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claims',true)::jsonb->>'sub','')::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select current_setting('request.jwt.claims', true)::jsonb $$;
      create table auth.users(id uuid primary key,email text,deleted_at timestamptz,banned_until timestamptz);
      create table public.ec_orgs(id uuid primary key,nombre text,activo boolean not null);
      create table public.ec_members(user_id uuid primary key references auth.users,org_id uuid references ec_orgs,
        rol text,superadmin bool default false,activo bool not null);
      create table public.ec_users(id text primary key,org_id uuid,data jsonb);
      create table public.ec_studies(id text primary key,org_id uuid,data jsonb);
      create table public.ec_patients(id text primary key,org_id uuid,data jsonb);
      create function public.current_org() returns uuid language sql stable security definer as $$
        select org_id from public.ec_members where user_id=auth.uid() and activo $$;
      create function public.current_rol() returns text language sql stable security definer as $$
        select rol from public.ec_members where user_id=auth.uid() and activo $$;
    """)
    run(next(MIGRATIONS.glob('*_birthday_push.sql')).read_text())
    run(f"""
      insert into auth.users(id,email) values ('{A}','a@example.invalid'),('{B}','b@example.invalid');
      insert into ec_orgs values ('{O}','Demo Uno',true),('{P}','Demo Dos',true);
      insert into ec_members(user_id,org_id,rol,activo) values ('{A}','{O}','coord',true),('{B}','{P}','admin',true);
      insert into ec_users values ('u1','{O}','{{"authId":"{A}","email":"a@example.invalid","estudios":["s1"],"activo":true}}'),
        ('u2','{P}','{{"authId":"{B}","email":"b@example.invalid","estudios":[],"activo":true}}');
      insert into ec_studies values ('s1','{O}','{{"codigo":"DEM-1"}}'),('s2','{O}','{{"codigo":"DEM-2"}}'),
        ('s3','{O}','{{"anulado":true}}'),('s4','{P}','{{"codigo":"DEM-4"}}');
    """)
    def tz(hour):
        return sql(f"""select name from pg_timezone_names where name like 'Etc/%' and
          extract(hour from timezone(name,now()))={hour} order by name limit 1""")
    # Choose zones at midday/night independently of the instant when CI runs.
    zone, night = tz(12), tz(2)
    assert zone and night
    def as_user(uid, statement):
        email='a' if uid==A else 'b'
        return f"""set role authenticated; set request.jwt.claims='{{"sub":"{uid}","email":"{email}@example.invalid","role":"authenticated"}}';
          {statement}"""
    def register(uid,endpoint,where):
        return as_user(uid, f"select ec_birthday_push_register('{endpoint}','{KEY}','{AUTH}','{where}')")
    def enabled(uid,endpoint):
        return sql(as_user(uid,f"select ec_birthday_push_enabled('{endpoint}')"))
    def claim(): return sql("set role service_role; select count(*) from ec_birthday_push_claim(20)")
    def rejected(statement):
        assert run(statement, check=False).returncode != 0
    def changed(id, state):
        sql(f"""update ec_patients set data=jsonb_set(data,'{{estado}}',to_jsonb('{state}'::text)) where id='{id}'""")
    run(register(A,E,zone))
    run(register(A,E,zone))
    run(register(A,E2,night))
    assert enabled(A,E)=='t' and enabled(B,E)=='f'
    rejected(register(B,E,zone))
    run(as_user(B,f"select ec_birthday_push_unregister('{E}')"), check=False)
    assert enabled(A,E)=='t'
    forbidden=sql("""select count(*) from pg_proc p join pg_namespace n on p.pronamespace=n.oid
       where n.nspname='public' and p.proname like 'ec_birthday_push_%'
       and (has_function_privilege('anon',p.oid,'execute') or
         p.proname in ('ec_birthday_push_claim','ec_birthday_push_finish') and
         has_function_privilege('authenticated',p.oid,'execute'))""")
    assert forbidden=='0'
    assert sql("select has_schema_privilege('authenticated','zonda_push','usage')")=='f'
    day=sql(f"select to_char(timezone('{zone}',now()),'MM-DD')")
    birth=('2000-'+day)
    data=[
      ('p1',O,'s1','screening',birth,False),
      ('p2',O,'s2','activo',birth,False), ('p3',P,'s4','activo',birth,False),
      ('p4',O,'s1','activo',birth,True), ('p5',O,'s1','finalizado',birth,False),
      ('p6',O,'s1','activo','bad-date',False), ('p7',O,'s1','activo','2096-'+day,False),
      ('p8',O,'s3','activo',birth,False)]
    for code,org,study,status,born,void in data:
        doc=json.dumps(dict(codigo=code,estudioId=study,estado=status,fechaNacimiento=born,anulado=void))
        run(f"insert into ec_patients values ('{code}','{org}','{doc}')")
    run(register(B,E+'c',zone))
    admin_row=json.loads(sql("set role service_role; select to_json(c) from ec_birthday_push_claim(20) c"))
    assert admin_row['endpoint']==E+'c'
    sql(f"""set role service_role; select ec_birthday_push_finish('{admin_row['subscription_id']}',
        '{admin_row['lease_id']}','{admin_row['local_day']}','gone')""")
    assert enabled(B,E+'c')=='f','suscripción caducada no debe reclamarse de nuevo'
    assert claim()=='0','screening, no asignado, ajeno, anulado, fecha inválida o futura'
    # Fixed dates independently verify the local midnight, inclusive opening hour,
    # exclusive closing hour, leap-day fallback and standard/daylight offsets.
    assert sql("select zonda_push.birthday_on('2000-02-29','2027-02-28') and not zonda_push.birthday_on('2000-02-29','2028-02-28') and zonda_push.birthday_on('2000-02-29','2028-02-29') and not zonda_push.birthday_on('2000-02-29','2027-03-01')")=='t'
    run(register(A,E,'America/Argentina/Buenos_Aires'))
    run("update ec_patients set data=data||'{\"estado\":\"activo\",\"fechaNacimiento\":\"2000-02-29\"}'::jsonb where id='p1'")
    def due(instant):
        return sql(f"""select count(*) from zonda_push.due('{instant}') d join zonda_push.subscriptions s on s.id=d.id where s.endpoint='{E}'""")
    for moment, expected in [('2027-02-28 11:59:59Z','0'),('2027-02-28 12:00Z','1'),
                             ('2027-02-28 23:59:59Z','1'),('2027-03-01 00:00Z','0'),
                             ('2028-02-28 13:00Z','0'),('2028-02-29 13:00Z','1')]:
        assert due(moment)==expected, moment
    run(register(A,E,'America/New_York'))
    run("update ec_patients set data=jsonb_set(data,'{fechaNacimiento}','\"2000-06-10\"') where id='p1'")
    assert due('2027-06-10 12:59:59Z')=='0' and due('2027-06-10 13:00Z')=='1'
    run(register(A,E,zone))
    run(f"update ec_patients set data=jsonb_set(data,'{{fechaNacimiento}}','\"{birth}\"') where id='p1'")
    changed('p1','activo')
    for field,value in [('banned_until',"now()+interval '1 day'"),('deleted_at','now()')]:
        run(f"update auth.users set {field}={value} where id='{A}'"); assert claim()=='0'
        run(f"update auth.users set {field}=null where id='{A}'")
    for table,where,col in [('ec_orgs',f"id='{O}'",'activo'),('ec_members',f"user_id='{A}'",'activo')]:
        run(f"update {table} set {col}=false where {where}"); assert claim()=='0'
        run(f"update {table} set {col}=true where {where}")
    run("update ec_users set data=jsonb_set(data,'{estudios}','[]') where id='u1'"); assert claim()=='0'
    run("update ec_users set data=jsonb_set(data,'{estudios}','[\"s1\"]') where id='u1'")
    run("update ec_users set data=jsonb_set(data,'{activo}','false') where id='u1'"); assert claim()=='0'
    run("update ec_users set data=jsonb_set(data,'{activo}','true') where id='u1'")
    hold=sp.Popen(cmd,env={**env,'PGAPPNAME':'birthday_qa_holder'},text=True,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE)
    hold.stdin.write("begin; set role service_role; select to_json(c) from ec_birthday_push_claim(20) c; select pg_sleep(2.5); commit;\n"); hold.stdin.close()
    for _ in range(120):
        if sql("select count(*) from pg_stat_activity where application_name='birthday_qa_holder' and wait_event='PgSleep'")=='1': break
        if hold.poll() is not None: raise RuntimeError(hold.stderr.read())
        time.sleep(.02)
    else: raise AssertionError('No se observó la primera transacción abierta')
    assert claim()=='0','otro worker no debe recibir la misma suscripción ni la de madrugada'
    assert hold.wait(timeout=10)==0,hold.stderr.read()
    rows=[json.loads(x) for x in hold.stdout.read().splitlines() if x.startswith('{')]
    assert len(rows)==1 and rows[0]['endpoint']==E
    r=rows[0]
    assert set(r)=={'subscription_id','lease_id','local_day','endpoint','expires_at'}
    def finish(outcome, lease=None):
        return sql(f"""set role service_role; select ec_birthday_push_finish('{r["subscription_id"]}',
           '{lease or r["lease_id"]}', '{r["local_day"]}', '{outcome}')""")
    # An old worker may not confirm or remove a newer lease. Transient errors
    # wait for the backoff; retries recheck the patient before disclosing anything.
    finish('gone','00000000-0000-4000-8000-000000000000')
    assert enabled(A,E)=='t'
    finish('retry')
    assert claim()=='0','debe respetar la espera entre reintentos'
    sql(f"update zonda_push.subscriptions set lease_until=now()-interval '1 second' where endpoint='{E}'")
    changed('p1','screening'); assert claim()=='0','paciente ya no activo'
    changed('p1','activo')
    prior=r['lease_id']; r=json.loads(sql("set role service_role; select to_json(c) from ec_birthday_push_claim(20) c"))
    assert prior!=r['lease_id']
    finish('gone',prior); assert enabled(A,E)=='t'
    finish('sent')
    assert claim()=='0','no debe repetirse ese día'
    run(as_user(A,f"select ec_birthday_push_unregister('{E}')"))
    assert enabled(A,E)=='f'
    print('PASS PostgreSQL · opt-in idempotente y por cuenta, privilegios, solo activos, fecha, estudios y centro, exclusión horaria, workers simultáneos, día único y baja.')

def scheduled_jobs(run,sql):
    # Stock PostgreSQL has no managed extensions. Replace only their installation
    # and the external calls with local test doubles. The Zonda SQL, pgcrypto
    # signatures, privileges, expiry and database locking still execute for real.
    run("""
      create schema net; create schema cron; create schema vault;
      create table net.http_request_queue(id bigserial primary key,url text,headers jsonb,body jsonb);
      create table net._http_response(id bigint);
      create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds integer)
        returns bigint language sql as $$ insert into net.http_request_queue(url,body,headers)
          values($1,$2,$3) returning id $$;
      create table cron.job(id bigserial primary key,name text unique,schedule text,command text);
      create function cron.schedule(text,text,text) returns bigint language sql as $$
        insert into cron.job(name,schedule,command) values($1,$2,$3) on conflict(name)
        do update set schedule=excluded.schedule,command=excluded.command returning id $$;
      create table vault.secrets(id uuid default gen_random_uuid(), name text unique, secret text);
      create view vault.decrypted_secrets as select id,name,secret as decrypted_secret from vault.secrets;
      create function vault.create_secret(text,text) returns uuid language sql as $$
        insert into vault.secrets(secret,name) values($1,$2) returning id $$;
    """)
    scheduler=next(MIGRATIONS.glob('*_birthday_push_cron.sql')).read_text()
    extension_lines=[line for line in scheduler.splitlines() if line.lower().startswith('create extension ')]
    assert len(extension_lines)==3 and all(any(x in line for x in ['pg_net','pg_cron','supabase_vault']) for line in extension_lines)
    run('\n'.join(line for line in scheduler.splitlines() if line not in extension_lines))
    assert sql("select count(*) from vault.secrets where name='zonda_birthday_push_hmac_v1'")=='1'
    assert sql("select zonda_push.tick(true) is null")=='t'
    ref='a'*20
    for _ in range(2): sql(f"select zonda_push.configure_scheduler('{ref}')")
    assert sql("select count(*) from cron.job where name='zonda-birthday-push' and schedule='*/5 * * * *' and command='select zonda_push.tick()'")=='1'
    assert sql('select zonda_push.tick() is null')=='t'
    assert sql('select zonda_push.tick(true) is not null')=='t'
    assert sql(f"""select count(*) from net.http_request_queue where url='https://{ref}.supabase.co/functions/v1/birthday-push'
       and body=jsonb_build_object('action','dispatch')""")=='1'
    assert sql("""select ec_birthday_push_job_auth(headers->>'X-Zonda-Job') from net.http_request_queue""")=='t'
    assert sql("""select not ec_birthday_push_job_auth('123') and not ec_birthday_push_job_auth(null)
       and not ec_birthday_push_job_auth(to_char(now(),'YYYYMMDDHH24')||'_'||repeat('0',64))""")=='t'
    assert sql("""with stale(s) as (select (extract(epoch from now())::bigint-240)::text)
      select not ec_birthday_push_job_auth(s||'_'||zonda_push.job_signature(s)) from stale""")=='t'
    for role in ['anon','authenticated']:
        assert sql(f"""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where ((n.nspname='zonda_push') or (n.nspname='public' and p.proname in ('ec_birthday_push_job_auth','ec_birthday_push_vapid')))
          and has_function_privilege('{role}',p.oid,'execute')""")=='0'
    def vapid(candidate):
        return sql("set role service_role; select ec_birthday_push_vapid("+candidate+")")
    assert vapid('null')==''
    assert run("set role service_role; select ec_birthday_push_vapid('{}')",check=False).returncode!=0
    pair={'publicKey':KEY,'privateJwk':{'kty':'EC','crv':'P-256','d':b64(b'd'*32),'x':b64(b'x'*32),'y':b64(b'y'*32)}}
    assert json.loads(vapid("'"+json.dumps(pair)+"'"))==pair and json.loads(vapid('null'))==pair
    assert sql("select count(*) from vault.secrets where name='zonda_birthday_push_vapid_v1'")=='1'
    print('PASS PostgreSQL · configuración única, horario cron, firma HMAC y vencimiento, permisos, claves VAPID privadas y estables. Servicios gestionados cron/net/Vault simulados; cero llamadas externas.')



def patient_contacts(run,sql,cmd,env):
    run(next(MIGRATIONS.glob('*_patient_contacts.sql')).read_text())
    ids={'a':A,'b':B}
    def user(who, statement):
        return f"""set role authenticated; set request.jwt.claims='{{"sub":"{ids[who]}","email":"{who}@example.invalid","role":"authenticated"}}';
          {statement}"""
    def read(who='a',study='s1',patients=('p1',)):
        values=','.join(f"'{pid}'" for pid in patients)
        select=f"select to_json(r) from public.ec_patient_contacts_read('{study}',array[{values}]::text[]) r"
        return [json.loads(x) for x in sql(user(who,select)).splitlines() if x]
    def write(who='a',study='s1',patient='p1',name='Contacto Ficticio QA',wa='+5491100000001',
              email='contacto.ficticio@example.invalid',rev=0):
        # Only fixed synthetic fixture strings enter this locally executed SQL.
        return user(who,f"select public.ec_patient_contact_write('{patient}','{study}','{name}','{wa}','{email}',{rev})")
    def blank(rows):
        return not rows or all(not any(r.get(k) for k in ['contact_name','whatsapp','email']) for r in rows)
    def rejects(query,code=None):
        attempt=run('\\set VERBOSITY verbose\n'+query,check=False)
        assert attempt.returncode!=0
        if code: assert code in attempt.stderr,attempt.stderr
    # Plain patient records are exactly what standard clinical read/export paths consume.
    clinical_before=sql("select data::text from ec_patients where id='p1'")
    assert sql(write(name='',wa='',email=''))=='0'
    assert sql("select count(*) from zonda_contacts.change_log")=='0'
    assert sql(write())=='1'
    r=read()[0]; assert r==dict(patient_id='p1',contact_name='Contacto Ficticio QA',
        whatsapp='+5491100000001',email='contacto.ficticio@example.invalid',revision=1)
    assert sql("select data::text from ec_patients where id='p1'")==clinical_before
    assert blank(read('b')) and blank(read(study='s2')) and not any(x['patient_id']=='p2' for x in read(patients=['p1','p2']))
    assert not read(study='s4',patients=['p3'])
    rejects(write('b'))
    rejects(write(study='s2'))
    rejects(write(patient='p2'))
    rejects(user('a',"select * from public.ec_patient_contacts_read('s1',array_fill('p1'::text,array[101]))"),'22023')
    for uid_role in ['anon','authenticated','service_role']:
        assert sql(f"select has_schema_privilege('{uid_role}','zonda_contacts','USAGE')")=='f'
    rejects("set role anon; select * from public.ec_patient_contacts_read('s1',array['p1'])",'42501')
    for role in ['anon','service_role']:
        assert sql(f"select bool_or(has_function_privilege('{role}',p.oid,'execute')) from pg_proc p where p.proname in ('ec_patient_contact_write','ec_patient_contacts_read')")=='f'
    run("update ec_users set data=jsonb_set(data,'{estudios}','[]') where id='u1'")
    assert not read(); rejects(write(rev=1))
    run("update ec_users set data=jsonb_set(data,'{estudios}','[\"s1\"]') where id='u1'")
    # Allow one edit to hold its row lock. An overlapping edit based on the same
    # revision must receive a version conflict even if its transaction started earlier.
    holder=sp.Popen(cmd,env={**env,'PGAPPNAME':'contacts_qa_holder'},text=True,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE)
    holder.stdin.write('begin;'+write(name='Segundo Contacto QA',rev=1)+'; select pg_sleep(1.5); commit;\n');holder.stdin.close()
    for _ in range(120):
        if sql("select count(*) from pg_stat_activity where application_name='contacts_qa_holder' and wait_event='PgSleep'")=='1': break
        if holder.poll() is not None: raise RuntimeError(holder.stderr.read())
        time.sleep(.02)
    else: raise AssertionError('No se observó la edición en curso')
    rejects(write(name='Revisión obsoleta',rev=1),'40001')
    assert holder.wait(timeout=10)==0,holder.stderr.read()
    assert read()[0]['contact_name']=='Segundo Contacto QA' and read()[0]['revision']==2
    assert sql(write(name='',wa='',email='',rev=2))=='3'
    assert blank(read())
    rejects(write(rev=2),'40001')
    assert sql(write(rev=3))=='4'
    # Keep independent contact/revision histories per patient, site and study.
    # A move never transmits contact information to the new scope. Returning
    # to an authorized original scope restores only its earlier values.
    def move(site,study):
        run(f"update ec_patients set org_id='{site}',data=jsonb_set(data,'{{estudioId}}','\"{study}\"') where id='p1'")
    move(O,'s2')
    assert not read() and not read(study='s2')
    rejects(write(study='s2'))
    run("update ec_users set data=jsonb_set(data,'{estudios}','[\"s1\",\"s2\"]') where id='u1'")
    assert blank(read(study='s2'))
    assert sql(write(study='s2',name='Independiente QA S2',wa='',email=''))=='1'
    assert read(study='s2')[0]['contact_name']=='Independiente QA S2' and not read()
    move(O,'s1')
    src=read()[0]
    assert src['contact_name']=='Contacto Ficticio QA' and src['revision']==4 and not read(study='s2')
    move(P,'s4')
    assert not read() and blank(read('b','s4'))
    assert sql(write('b','s4',name='Nuevo contacto QA',wa='',email=''))=='1'
    assert read('b','s4')[0]['contact_name']=='Nuevo contacto QA' and not read()
    move(O,'s1')
    assert read()[0]==src and not read('b','s4')
    move(O,'s2')
    assert read(study='s2')[0]['revision']==1 and read(study='s2')[0]['contact_name']=='Independiente QA S2'
    assert not read() and not read('b','s4')
    # Actual deletion of the patient cascades into every contact scope.
    run("delete from ec_patients where id='p1'")
    assert blank(read('b','s4')) and sql("select count(*) from zonda_contacts.patient_contacts where patient_id='p1'")=='0'
    # The change log contains event metadata only. No raw or partial contact fact persists in the log.
    assert sql("select count(*) from zonda_contacts.change_log")!='0'
    audit=sql('select row_to_json(x)::text from zonda_contacts.change_log x')
    for marker in ['Contacto Ficticio','Segundo Contacto','1100000001','contacto.ficticio@']:
        assert marker not in audit
    print('PASS PostgreSQL · contacto privado por paciente y estudio, edición concurrente, borrado y traslado sin fuga, auditoría sin datos de contacto; JSON clínico sin cambios.')


def main():
    if not (BIN/'initdb').exists(): raise SystemExit('Indique PG_BIN_DIR con PostgreSQL 17 local.')
    with tempfile.TemporaryDirectory(prefix='zonda-birthday-qa-') as tmp:
        tmp=Path(tmp); data=tmp/'data'; logfile=tmp/'postgres.log'; password=secrets.token_urlsafe(32)
        with socket.socket() as sock: sock.bind(('127.0.0.1',0)); port=str(sock.getsockname()[1])
        env={'PATH':os.environ.get('PATH',''),'LC_ALL':'C','PGHOST':'127.0.0.1','PGPORT':port,'PGUSER':'postgres',
             'PGDATABASE':'postgres','PGPASSWORD':password,'PGCONNECT_TIMEOUT':'4'}
        pwfile=tmp/'pw';pwfile.write_text(password+'\n');pwfile.chmod(0o600)
        def utility(exe,*args):
            return sp.run([str(BIN/exe),*map(str,args)],check=True,env=env,capture_output=True,text=True)
        utility('initdb','-D',data,'-U','postgres','--pwfile='+str(pwfile),'--auth=scram-sha-256','--no-locale','--encoding=UTF8')
        pwfile.unlink()
        utility('pg_ctl','-D',data,'-l',logfile,'-o',f"-h 127.0.0.1 -p {port} -c unix_socket_directories='' ",'-w','start')
        try:
            cmd=[str(BIN/'psql'),'-X','-qAt','-v','ON_ERROR_STOP=1']
            def run(query,check=True):
                r=sp.run(cmd,input=query,env=env,text=True,capture_output=True,timeout=20)
                if check and r.returncode: raise RuntimeError(r.stderr.strip())
                return r
            def sql(query): return run(query).stdout.strip()
            assert sql("select current_setting('data_directory')")==str(data)
            integration(run,sql,cmd,env)
            scheduled_jobs(run,sql)
            patient_contacts(run,sql,cmd,env)
        finally: utility('pg_ctl','-D',data,'-w','stop')
if __name__=='__main__': main()
