create or replace function public.ironlog_exercise_history(selected_exercise text, selected_equipment uuid)
returns table (completed_at timestamptz, sets jsonb)
language sql stable security invoker set search_path = '' as $$
select max(w.completed_at), jsonb_agg(jsonb_build_object('weight', s.weight, 'reps', s.reps, 'side', s.side) order by w.started_at,w.id,e.position,s.position)
from public.workouts w
join public.ironlog_session_members() m on m.workout_id=w.id
join public.workout_exercises e on e.workout_id = w.id
join public.workout_sets s on s.workout_exercise_id = e.id
where w.user_id = auth.uid() and w.completed_at is not null and s.completed
  and e.exercise_id = selected_exercise and e.equipment_id is not distinct from selected_equipment
group by m.session_id,m.session_start
order by m.session_start desc,m.session_id desc
limit 12
$$;
revoke all on function public.ironlog_exercise_history(text,uuid) from public, anon;
grant execute on function public.ironlog_exercise_history(text,uuid) to authenticated;
