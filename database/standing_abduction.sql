begin;
insert into public.exercises (id,name_he,name_en,equipment,metric,cues)
values ('standingabduction','הרחקת ירכיים בעמידה','Standing hip abduction','bodyweight','reps',
        'בעמידה עם תמיכה, הרחיקו רגל אחת הצידה תוך שמירה על אגן יציב. חזרו בשליטה והחליפו צד.')
on conflict (id) do nothing;
insert into public.exercise_muscles (exercise_id,muscle_id,role)
values ('standingabduction','abductors','primary'), ('standingabduction','glutes','secondary')
on conflict do nothing;
commit;
