// Ordered labels keep a mixed workout's name stable when exercises are reordered.
const categories = [
  ['רגליים', ['quads','hamstrings','glutes','abductors','adductors','calves','soleus','tibialis']],
  ['בטן', ['abs','core','externaloblique','internaloblique']],
  ['חזה', ['chest']],
  ['גב', ['lats','upperback','lowerback','traps']],
  ['כתפיים', ['frontdelt','sidedelt','reardelt']],
  ['ידיים', ['biceps','triceps','forearms']],
  ['צוואר', ['neck']]
];

export function workoutTitle(setsOfMuscles, fallback = 'אימון כוח') {
  const trained = new Set();
  for (const links of setsOfMuscles) {
    for (const link of links ?? []) {
      if (link.role === 'primary') trained.add(link.muscle_id ?? link.muscles?.id);
    }
  }
  const labels = categories.filter(([,ids]) => ids.some(id => trained.has(id))).map(([label]) => label);
  return new Intl.ListFormat('he', {style:'long', type:'conjunction'}).format(labels) || fallback;
}
