create or replace function public.ironlog_save_workout(
  workout_id uuid, workout_name text, workout_started timestamptz, workout_notes text, items jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  saved_id uuid;
  entry record;
  set_entry record;
  exercise_row_id uuid;
  selected_equipment uuid;
begin
  if owner_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if workout_id is null or workout_started is null or
     coalesce(char_length(btrim(workout_name)), 0) not between 1 and 100 or
     char_length(coalesce(workout_notes, '')) > 2000 or
     items is null or jsonb_typeof(items) <> 'array' then
    raise exception 'Invalid workout' using errcode = '22023';
  end if;
  if jsonb_array_length(items) not between 1 and 40 then
    raise exception 'Invalid exercise count' using errcode = '22023';
  end if;

  insert into public.workouts (id, user_id, name, started_at, completed_at, notes, phase_id)
  values (workout_id, owner_id, btrim(workout_name), workout_started, now(), nullif(workout_notes, ''), (
    select p.id from public.training_phases p
    where p.user_id = owner_id and p.effective_from <= workout_started
      and (p.ends_on is null or p.ends_on >= (workout_started at time zone 'Asia/Jerusalem')::date)
    order by p.effective_from desc, p.id limit 1
  ))
  on conflict (id) do nothing returning id into saved_id;

  if saved_id is null then
    select w.id into saved_id from public.workouts w
    where w.id = workout_id and w.user_id = owner_id and w.completed_at is not null;
    if saved_id is null then
      raise exception 'Workout unavailable' using errcode = '42501';
    end if;
    return saved_id;
  end if;

  for entry in select value, ordinality from jsonb_array_elements(items) with ordinality loop
    if coalesce(jsonb_typeof(entry.value->'sets'), '') <> 'array' then
      raise exception 'Invalid sets' using errcode = '22023';
    end if;
    if jsonb_array_length(entry.value->'sets') not between 1 and 30 then
      raise exception 'Invalid set count' using errcode = '22023';
    end if;

    selected_equipment := nullif(entry.value->>'equipment_id','')::uuid;
    if selected_equipment is not null and not exists (
      select from public.user_equipment as eq where eq.id = selected_equipment
        and eq.user_id = owner_id and eq.exercise_id = entry.value->>'exercise'
    ) then
      raise exception 'Equipment unavailable' using errcode = '42501';
    end if;

    insert into public.workout_exercises
      (user_id, workout_id, exercise_id, equipment_id, position, superset, muscle_snapshot)
    select owner_id, saved_id, entry.value->>'exercise', selected_equipment, entry.ordinality - 1, left(entry.value->>'superset',30),
      coalesce(jsonb_agg(jsonb_build_object('muscle_id', m.muscle_id, 'role', m.role)
                         order by m.muscle_id) filter (where m.muscle_id is not null), '[]'::jsonb)
    from public.exercise_muscles m where m.exercise_id = entry.value->>'exercise'
    returning id into exercise_row_id;

    for set_entry in select value, ordinality
      from jsonb_array_elements(entry.value->'sets') with ordinality loop
      insert into public.workout_sets
        (user_id, workout_exercise_id, position, weight, reps, side, completed)
      values (owner_id, exercise_row_id, set_entry.ordinality - 1,
        (set_entry.value->>'weight')::numeric, (set_entry.value->>'reps')::integer,
        coalesce(set_entry.value->>'side', 'both'), true);
    end loop;
  end loop;
  return saved_id;
end;
$$;

revoke all on function public.ironlog_save_workout(uuid, text, timestamptz, text, jsonb)
from public, anon;
grant execute on function public.ironlog_save_workout(uuid, text, timestamptz, text, jsonb)
to authenticated;
