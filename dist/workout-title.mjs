// Ordered labels keep a mixed workout's name stable when exercises are reordered.
const categories = [
  ['רגליים', ['quads','hamstrings','abductors','adductors','calves','soleus','tibialis']],
  ['ישבן', ['glutes']],
  ['בטן', ['abs','core','externaloblique','internaloblique']],
  ['חזה', ['chest']],
  ['גב', ['lats','upperback','lowerback','traps']],
  ['כתפיים', ['frontdelt','sidedelt','reardelt']],
  ['ידיים', ['biceps','triceps','forearms']],
  ['צוואר', ['neck']]
];

function categoryLabels(setsOfMuscles) {
  const trained = new Set();
  for (const links of setsOfMuscles) {
    for (const link of links ?? []) {
      if (link.role === 'primary') trained.add(link.muscle_id ?? link.muscles?.id);
    }
  }
  return categories.filter(([,ids]) => ids.some(id => trained.has(id))).map(([label]) => label);
}

export function groupExercises(exercises) {
  const grouped = new Map(categories.map(([label]) => [label, []]));
  for (const exercise of exercises) {
    const labels = categoryLabels([exercise.exercise_muscles]);
    if (!labels.length) labels.push('תרגילים נוספים');
    for (const label of labels) {
      if (!grouped.has(label)) grouped.set(label, []);
      grouped.get(label).push(exercise);
    }
  }
  return [...grouped].filter(([,entries]) => entries.length);
}

export function workoutTitle(setsOfMuscles, fallback = 'אימון כוח') {
  const labels = categoryLabels(setsOfMuscles);
  return new Intl.ListFormat('he', {style:'long', type:'conjunction'}).format(labels) || fallback;
}
