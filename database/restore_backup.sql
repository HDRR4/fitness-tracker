create or replace function public.ironlog_restore_backup(backup_tables jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  table_name text;
  rows jsonb;
  inserted integer;
  result jsonb := '{}'::jsonb;
begin
  if owner_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if jsonb_typeof(backup_tables) is distinct from 'object' then
    raise exception 'Invalid backup' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 5214));
  foreach table_name in array array[
    'profiles','training_phases','phase_muscles','user_equipment','workout_programs',
    'workouts','workout_exercises','workout_sets','exercise_notes',
    'training_restrictions','sport_activities','body_measurements','progress_photos'
  ] loop
    rows := coalesce(backup_tables->table_name,'[]'::jsonb);
    if jsonb_typeof(rows) is distinct from 'array' then
      raise exception 'Invalid table backup' using errcode = '22023';
    end if;
    if exists(select from jsonb_array_elements(rows) as r where (r->>'user_id') is distinct from owner_id::text) then
      raise exception 'Backup belongs to another account' using errcode = '42501';
    end if;
    if table_name = 'training_phases' and exists(
      select from public.training_phases where user_id = owner_id and active
    ) then
      rows := coalesce((select jsonb_agg(r || '{"active":false}'::jsonb) from jsonb_array_elements(rows) r), '[]'::jsonb);
    end if;
    execute format('insert into public.%1$I select * from jsonb_populate_recordset(null::public.%1$I, $1) on conflict do nothing', table_name)
    using rows;
    get diagnostics inserted = row_count;
    result := result || jsonb_build_object(table_name, inserted);
  end loop;
  return result;
end;
$$;
revoke all on function public.ironlog_restore_backup(jsonb) from public, anon;
grant execute on function public.ironlog_restore_backup(jsonb) to authenticated;
