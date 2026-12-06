create or replace function public.ironlog_save_phase(phase_id uuid, phase_name text, local_day date, targets jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  saved_id uuid;
begin
  if owner_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if coalesce(char_length(btrim(phase_name)), 0) not between 1 and 100
     or local_day is null or jsonb_typeof(targets) is distinct from 'array' then
    raise exception 'Invalid phase' using errcode = '22023';
  end if;
  if jsonb_array_length(targets) not between 1 and 100 then
    raise exception 'Invalid targets' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 5214));
  if phase_id is not null then
    update public.training_phases as p set name = btrim(phase_name)
    where p.id = ironlog_save_phase.phase_id and p.user_id = owner_id and p.active
    returning p.id into saved_id;
    if saved_id is null then
      raise exception 'Phase unavailable' using errcode = '42501';
    end if;
  else
    update public.training_phases set active = false
    where user_id = owner_id and active;
    insert into public.training_phases (user_id, name, starts_on, active)
    values (owner_id, btrim(phase_name), local_day, true)
    returning id into saved_id;
  end if;

  insert into public.phase_muscles (phase_id, user_id, muscle_id, status, weekly_target)
  select saved_id, owner_id, t.muscle_id, t.status, t.weekly_target
  from jsonb_to_recordset(targets) as t(muscle_id text, status text, weekly_target integer)
  on conflict on constraint phase_muscles_pkey
  do update set status = excluded.status, weekly_target = excluded.weekly_target;
  return saved_id;
end;
$$;
revoke all on function public.ironlog_save_phase(uuid,text,date,jsonb) from public, anon;
grant execute on function public.ironlog_save_phase(uuid,text,date,jsonb) to authenticated;
