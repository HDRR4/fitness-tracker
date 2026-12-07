-- Catalog additions for existing and restored installations.
BEGIN;
INSERT INTO public.exercises (id, name_he, name_en, equipment, metric, cues)
VALUES
  ('obliquecrunch', 'בטן אלכסונים', 'Cross-body crunch', 'bodyweight', 'reps', 'בשכיבה על הגב עם ברכיים כפופות, קרבו כתף לברך הנגדית וחזרו לאט. החליפו צד.'),
  ('pronehipextension', 'דחיקת רגל לאחור בשכיבה', 'Prone hip extension', 'bodyweight', 'reps', 'בשכיבה על הבטן, האריכו רגל אחת והרימו אותה מעט תוך שמירה על אגן יציב. הורידו בשליטה והחליפו צד.'),
  ('sidelyinglegcircles', 'סיבובי רגליים בשכיבה', 'Side-lying leg circles', 'bodyweight', 'reps', 'בשכיבה על הצד הרימו מעט את הרגל העליונה וציירו מעגל קטן בכף הרגל. שמרו על אגן יציב, החליפו כיוון ואז צד. כל מעגל הוא חזרה.')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.exercise_muscles (exercise_id, muscle_id, role)
VALUES
  ('obliquecrunch', 'externaloblique', 'primary'),
  ('obliquecrunch', 'internaloblique', 'primary'),
  ('obliquecrunch', 'abs', 'secondary'),
  ('pronehipextension', 'glutes', 'primary'),
  ('pronehipextension', 'hamstrings', 'secondary'),
  ('sidelyinglegcircles', 'abductors', 'primary'),
  ('sidelyinglegcircles', 'core', 'secondary')
ON CONFLICT DO NOTHING;
COMMIT;
