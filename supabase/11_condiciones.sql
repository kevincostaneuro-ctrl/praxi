-- ═════════════════════════════════════════════════════════════════════════════
-- PRAXI — Condiciones unificadas (diciembre 2026)
--   1. Fundador: plaza por ORDEN DE REGISTRO de la cuenta (no de pago), hasta el
--      31-03-2027 incluido (hora de Madrid), máximo 100. La plaza se asigna al crear
--      la clínica y no se pierde aunque otras cuentas se borren. No cuentan las
--      clínicas de cortesía del titular de Praxi.
--   2. Nora: 50 consultas al día en Básico; 300 (o el límite general) en el resto,
--      incluida la prueba. Sin acceso si la cuenta está caducada o el admin la apaga.
--   3. Solo lectura ampliado: tampoco se pueden crear ni cambiar tareas, la
--      configuración de la clínica ni invitaciones. Se puede borrar (no cambia).
--   4. Recordatorios por email: registro de envíos y lista de citas de mañana.
-- Requiere 09 y 10. Pegar entero en Supabase → SQL Editor → Run. Repetible.
-- ═════════════════════════════════════════════════════════════════════════════

-- ── 1. Plazas de fundador ────────────────────────────────────────────────────
alter table clinicas add column if not exists fundador_plaza int unique;

create or replace function asignar_plaza_fundador() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if new.fundador_plaza is not null then return new; end if;
  if (coalesce(new.creado_en, now()) at time zone 'Europe/Madrid')::date > date '2027-03-31' then return new; end if;
  perform pg_advisory_xact_lock(hashtext('praxi_fundador'));
  select coalesce(max(fundador_plaza), 0) into n from clinicas;
  if n < 100 then new.fundador_plaza := n + 1; end if;
  return new;
end $$;
drop trigger if exists tr_plaza_fundador on clinicas;
create trigger tr_plaza_fundador before insert on clinicas
  for each row execute function asignar_plaza_fundador();

-- Clínicas ya existentes: por orden de registro, sin las de cortesía
with orden as (
  select c.id, row_number() over (order by c.creado_en, c.id) as n
  from clinicas c
  where c.fundador_plaza is null
    and (c.creado_en at time zone 'Europe/Madrid')::date <= date '2027-03-31'
    and not exists (select 1 from suscripciones s where s.clinica_id = c.id and s.estado = 'cortesia')
)
update clinicas c set fundador_plaza = o.n + coalesce((select max(fundador_plaza) from clinicas), 0)
from orden o where c.id = o.id and o.n + coalesce((select max(fundador_plaza) from clinicas), 0) <= 100;

-- Plazas ocupadas (para mostrar cuántas quedan; no dice de quién son)
create or replace function plazas_fundador() returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from clinicas where fundador_plaza is not null;
$$;
grant execute on function plazas_fundador() to anon, authenticated;

-- ── 2. Nora: límite por plan ─────────────────────────────────────────────────
create or replace function consumir_ia(p_limite int)
returns int language plpgsql security definer set search_path = public as $$
declare yo miembros%rowtype; hoy date := (now() at time zone 'Europe/Madrid')::date; n int; pl text; lim int;
begin
  select * into yo from miembros where user_id = auth.uid() and activo limit 1;
  if not found then raise exception 'No autorizado'; end if;
  pl := plan_efectivo(yo.clinica_id);
  if pl = 'caducado' then raise exception 'Plan caducado'; end if;
  if coalesce((select (config ->> 'nora_desactivada')::boolean from clinicas where id = yo.clinica_id), false) then
    raise exception 'Nora desactivada';
  end if;
  lim := case when pl = 'basico' then least(50, greatest(p_limite, 1)) else greatest(p_limite, 1) end;
  insert into uso_ia (miembro_id, clinica_id, dia, consultas)
  values (yo.id, yo.clinica_id, hoy, 0)
  on conflict (miembro_id, dia) do nothing;
  update uso_ia set consultas = consultas + 1
  where miembro_id = yo.id and dia = hoy and consultas < lim
  returning consultas into n;
  if n is null then raise exception 'Límite diario del asistente alcanzado'; end if;
  return n;
end $$;
revoke all on function consumir_ia(int) from public, anon;
grant execute on function consumir_ia(int) to authenticated;

-- ── 3. Solo lectura: tareas, configuración e invitaciones ────────────────────
drop policy if exists tar_plan_insert on tareas;
drop policy if exists tar_plan_update on tareas;
drop policy if exists cli_plan_update on clinicas;
drop policy if exists inv_plan_insert on invitaciones;
create policy tar_plan_insert on tareas as restrictive for insert to authenticated with check (puede_escribir(clinica_id));
create policy tar_plan_update on tareas as restrictive for update to authenticated using (puede_escribir(clinica_id)) with check (puede_escribir(clinica_id));
create policy cli_plan_update on clinicas as restrictive for update to authenticated using (puede_escribir(id)) with check (puede_escribir(id));
create policy inv_plan_insert on invitaciones as restrictive for insert to authenticated with check (puede_escribir(clinica_id));

-- ── 4. Recordatorios por email ───────────────────────────────────────────────
create table if not exists recordatorios_enviados (
  clinica_id  uuid not null references clinicas(id) on delete cascade,
  cita_id     bigint not null,
  fecha_cita  date not null,
  enviado_en  timestamptz not null default now(),
  primary key (clinica_id, cita_id, fecha_cita)
);
alter table recordatorios_enviados enable row level security;
revoke all on recordatorios_enviados from anon, authenticated;

-- Citas de un día de las clínicas que tienen los recordatorios activados y un plan
-- que los incluye (prueba, Profesional, Fundador, Clínica). Solo lo usa el servidor.
-- Devuelve lo mínimo para el email: nada clínico.
create or replace function citas_para_recordar(p_dia date)
returns table (clinica_id uuid, cita_id bigint, fecha date, hora text, email text,
               nombre text, profesional text, email_profesional text, enlace text)
language sql stable security definer set search_path = public as $$
  select c.clinica_id, c.id, c.fecha, c.datos ->> 'hora',
         coalesce(nullif(p.datos ->> 'email', ''), nullif(c.datos ->> 'emailExterno', '')),
         split_part(coalesce(nullif(p.datos ->> 'nombre', ''), c.datos ->> 'nombreExterno', ''), ' ', 1),
         m.nombre, m.email, nullif(c.datos ->> 'zoomLink', '')
  from citas c
  join clinicas cl on cl.id = c.clinica_id
  left join pacientes p on p.clinica_id = c.clinica_id and p.id::text = c.datos ->> 'pacienteId'
  left join miembros m on m.id = c.profesional_id
  where c.fecha = p_dia
    and coalesce((cl.config ->> 'recordatorios_email')::boolean, false)
    and plan_efectivo(c.clinica_id) in ('prueba', 'profesional', 'fundador', 'clinica')
    and coalesce(nullif(p.datos ->> 'email', ''), nullif(c.datos ->> 'emailExterno', '')) is not null
    and not exists (select 1 from recordatorios_enviados r
                    where r.clinica_id = c.clinica_id and r.cita_id = c.id and r.fecha_cita = c.fecha);
$$;
revoke all on function citas_para_recordar(date) from public, anon, authenticated;
