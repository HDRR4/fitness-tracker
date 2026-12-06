create or replace function public.ironlog_muscle_coverage(zone_name text)
returns table (muscle_id text, name_he text, status text, weekly_target integer, direct_sets bigint, secondary_sets bigint)
language sql stable security invoker set search_path = '' as $$
with day as (
  select (now() at time zone zone_name)::date as today
), bounds as (
  select today, (today - extract(dow from today)::int)::timestamp at time zone zone_name as week_start from day
), phase as (
  select p.id from public.training_phases p cross join bounds b
  where p.user_id = auth.uid() and p.active and p.starts_on <= b.today
    and (p.ends_on is null or p.ends_on >= b.today)
), performed as (
  select e.exercise_id, e.muscle_snapshot, count(*) as set_count
  from public.workouts w join public.workout_exercises e on e.workout_id = w.id
  join public.workout_sets s on s.workout_exercise_id = e.id cross join bounds b
  where w.user_id = auth.uid() and w.completed_at between b.week_start and now() and s.completed
  group by e.id
), hits as (
  select m.id, sum(p.set_count) filter (where m.role = 'primary')::bigint as direct,
    sum(p.set_count) filter (where m.role = 'secondary')::bigint as secondary
  from performed p cross join lateral (
    select j->>'muscle_id' as id, j->>'role' as role
    from jsonb_array_elements(case when jsonb_typeof(p.muscle_snapshot) = 'array'
      then p.muscle_snapshot else '[]'::jsonb end) j where j ? 'muscle_id'
    union all
    select em.muscle_id, em.role from public.exercise_muscles em
    where em.exercise_id = p.exercise_id
      and not coalesce(jsonb_path_exists(p.muscle_snapshot, '$[*].muscle_id'), false)
  ) m group by m.id
)
select m.id, m.name_he, coalesce(t.status, 'active'), coalesce(t.weekly_target, 0),
  coalesce(h.direct, 0), coalesce(h.secondary, 0)
from public.muscles m
left join public.phase_muscles t on t.muscle_id = m.id and t.phase_id in (select id from phase)
left join hits h on h.id = m.id
order by m.region, m.name_he
$$;
revoke all on function public.ironlog_muscle_coverage(text) from public, anon;
grant execute on function public.ironlog_muscle_coverage(text) to authenticated;
