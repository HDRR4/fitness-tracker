-- Groups are derived per owner, including workouts synced after their start date.
create or replace function public.ironlog_session_members()
returns table(workout_id uuid, session_id uuid, session_start timestamptz)
language plpgsql stable security invoker set search_path='' as $$
declare entry record;
begin
 for entry in select w.id,w.started_at from public.workouts w
   where w.user_id=auth.uid() and w.completed_at is not null order by w.started_at,w.id loop
   if session_start is null or entry.started_at > session_start + interval '3 hours' then
     session_id := entry.id;
     session_start := entry.started_at;
   end if;
   workout_id := entry.id;
   return next;
 end loop;
end $$;

create or replace function public.ironlog_sessions()
returns table(id uuid, started_at timestamptz, members uuid[])
language sql stable security invoker set search_path='' as $$
 select session_id, session_start, array_agg(workout_id order by w.started_at,w.id)
 from public.ironlog_session_members() m join public.workouts w on w.id=m.workout_id
 group by session_id,session_start order by session_start desc,session_id desc
$$;

create or replace function public.ironlog_edit_record(record_id uuid, original_name text, original_notes text,
 new_name text, new_notes text, changes jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare patch jsonb;
begin
 if auth.uid() is null or coalesce(length(trim(new_name)),0) not between 1 and 100
 or length(new_notes)>2000 or jsonb_typeof(changes) is distinct from 'array' then
   raise exception 'Invalid edit';
 end if;
 update public.workouts set name=trim(new_name),notes=nullif(new_notes,'')
 where id=record_id and user_id=auth.uid() and name=original_name and notes is not distinct from original_notes;
 if not found then raise exception 'Record changed or unavailable'; end if;
 for patch in select value from jsonb_array_elements(changes) loop
   update public.workout_sets s set weight=(patch->>'weight')::numeric,reps=(patch->>'reps')::integer,updated_at=now()
   from public.workout_exercises e where s.id=(patch->>'id')::uuid and s.workout_exercise_id=e.id
   and e.workout_id=record_id and s.user_id=auth.uid() and e.user_id=auth.uid()
   and s.weight=(patch->>'old_weight')::numeric and s.reps=(patch->>'old_reps')::integer;
   if not found then raise exception 'Set changed or unavailable'; end if;
 end loop;
end $$;

alter table public.workout_exercises add column if not exists superset text;
create table if not exists public.sport_activities (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id),
 activity text not null check(length(trim(activity)) between 1 and 80),
 performed_on date not null, minutes integer not null check(minutes between 1 and 1440)
);
alter table public.sport_activities enable row level security;
drop policy if exists own_rows on public.sport_activities;
create policy own_rows on public.sport_activities to authenticated
using(user_id=(select auth.uid())) with check(user_id=(select auth.uid()));
grant select,insert,update,delete on public.sport_activities to authenticated;
revoke all on function public.ironlog_session_members(),public.ironlog_sessions(),public.ironlog_edit_record(uuid,text,text,text,text,jsonb) from public,anon;
grant execute on function public.ironlog_session_members(),public.ironlog_sessions(),public.ironlog_edit_record(uuid,text,text,text,text,jsonb) to authenticated;

create or replace function public.ironlog_profile_settings(display_label text,program_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if auth.uid() is null or length(display_label)>100 or (program_id is not null and not exists(
 select from public.workout_programs where id=program_id and user_id=auth.uid())) then raise exception 'Invalid profile'; end if;
 insert into public.profiles(user_id,display_name,preferences) values(auth.uid(),display_label,jsonb_build_object('next_program',program_id))
 on conflict(user_id) do update set display_name=excluded.display_name,
 preferences=public.profiles.preferences || excluded.preferences;
end $$;
revoke all on function public.ironlog_profile_settings(text,uuid) from public,anon;
grant execute on function public.ironlog_profile_settings(text,uuid) to authenticated;

create or replace function public.ironlog_recent_load()
returns table(muscle_id text, weighted_sets numeric)
language sql stable security invoker set search_path='' as $$
select link->>'muscle_id', sum((case link->>'role' when 'primary' then 1.0 else 0.5 end)
 * power(0.5::numeric, extract(epoch from (now()-w.started_at))/86400))
from public.workouts w join public.workout_exercises e on e.workout_id=w.id
join public.workout_sets s on s.workout_exercise_id=e.id and s.completed
cross join lateral jsonb_array_elements(case when jsonb_typeof(e.muscle_snapshot)='array'
 and e.muscle_snapshot<>'[]'::jsonb then e.muscle_snapshot else
 (select jsonb_agg(jsonb_build_object('muscle_id',em.muscle_id,'role',em.role))
 from public.exercise_muscles em where em.exercise_id=e.exercise_id) end) link
where w.user_id=auth.uid() and w.completed_at is not null and w.started_at between now()-interval '7 days' and now()
group by link->>'muscle_id'
$$;
revoke all on function public.ironlog_recent_load() from public,anon;
grant execute on function public.ironlog_recent_load() to authenticated;
