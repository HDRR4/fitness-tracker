create or replace function public.ironlog_muscle_last_worked()
returns table (muscle_id text, last_direct timestamptz)
language sql stable security invoker set search_path = '' as $$
with performed as (
  select w.completed_at, e.exercise_id, e.muscle_snapshot
  from public.workouts w join public.workout_exercises e on e.workout_id = w.id
  where w.user_id = auth.uid() and w.completed_at between now() - interval '28 days' and now()
    and exists(select from public.workout_sets s where s.workout_exercise_id = e.id and s.completed)
)
select m.id, max(p.completed_at)
from performed p cross join lateral (
  select j->>'muscle_id' as id
  from jsonb_array_elements(case when jsonb_typeof(p.muscle_snapshot) = 'array'
    then p.muscle_snapshot else '[]'::jsonb end) j
  where j->>'role' = 'primary' and j ? 'muscle_id'
  union all
  select em.muscle_id from public.exercise_muscles em
  where em.exercise_id = p.exercise_id and em.role = 'primary'
    and not coalesce(jsonb_path_exists(p.muscle_snapshot, '$[*].muscle_id'), false)
) m group by m.id
$$;
revoke all on function public.ironlog_muscle_last_worked() from public, anon;
grant execute on function public.ironlog_muscle_last_worked() to authenticated;
