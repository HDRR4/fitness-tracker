create or replace function public.ironlog_muscle_week(zone_name text)
returns table(muscle_id text, name_he text, workouts_this_week bigint, suggestions jsonb)
language sql stable security invoker set search_path = '' as $$
with local_day as (
  select (now() at time zone zone_name)::date as today
), bounds as (
  select today, (today - extract(dow from today)::int)::timestamp at time zone zone_name as week_start,
    (today - 27)::timestamp at time zone zone_name as recent_start from local_day
), phase as (
  select p.id from public.training_phases p, bounds b
  where p.user_id = auth.uid() and p.active and p.starts_on <= b.today and (p.ends_on is null or p.ends_on >= b.today)
), targets as (
  select pm.muscle_id, pm.status from public.phase_muscles pm join phase p on p.id=pm.phase_id
), performed as (
  select sm.session_id as id, w.completed_at, e.exercise_id, e.muscle_snapshot
  from public.workouts w join public.ironlog_session_members() sm on sm.workout_id=w.id join public.workout_exercises e on e.workout_id=w.id, bounds b
  where w.user_id=auth.uid() and w.completed_at between b.recent_start and now()
    and exists (select from public.workout_sets s where s.workout_exercise_id=e.id and s.completed)
), hits as (
  select distinct p.id, p.completed_at, mm.id as muscle_id from performed p
  cross join lateral (
    select j->>'muscle_id' as id from jsonb_array_elements(
      case when jsonb_typeof(p.muscle_snapshot)='array' then p.muscle_snapshot else '[]'::jsonb end) j
      where j ? 'muscle_id'
    union all
    select em.muscle_id from public.exercise_muscles em where em.exercise_id=p.exercise_id
      and not jsonb_path_exists(p.muscle_snapshot,'$[*].muscle_id')
  ) mm
), relevant as (
  select t.muscle_id from targets t where t.status in ('active','priority')
  union select h.muscle_id from hits h where not exists(select from targets)
)
select m.id, m.name_he,
  (select count(distinct h.id) from hits h where h.muscle_id=m.id and h.completed_at>=b.week_start),
  coalesce((select jsonb_agg(to_jsonb(s) order by s.rank,s.name_he) from (
    select e.id,e.name_he, case when em.role='primary' then 0 else 1 end as rank
    from public.exercise_muscles em join public.exercises e on e.id=em.exercise_id
    where em.muscle_id=m.id order by rank,e.name_he limit 4
  ) s),'[]'::jsonb)
from public.muscles m join relevant r on r.muscle_id=m.id cross join bounds b order by m.name_he
$$;
revoke all on function public.ironlog_muscle_week(text) from public,anon;
grant execute on function public.ironlog_muscle_week(text) to authenticated;
