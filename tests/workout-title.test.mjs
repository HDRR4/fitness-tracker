import assert from 'node:assert/strict';
import {test} from 'node:test';
import {workoutTitle} from '../dist/workout-title.mjs';

test('live and archived muscle links produce one stable heading using primary muscles', () => {
  const legs = [{role:'primary',muscles:{id:'quads'}},{role:'secondary',muscles:{id:'lowerback'}}];
  const abs = [{role:'primary',muscle_id:'externaloblique'}];
  assert.equal(workoutTitle([abs,legs,legs]),'רגליים ובטן');
  assert.equal(workoutTitle([legs]),'רגליים');
  assert.equal(workoutTitle([[]],'שם ישן'),'שם ישן');
});

test('exercise sections use exactly the categories that name a workout', async () => {
  const {groupExercises} = await import('../dist/workout-title.mjs');
  const exercise = {exercise_muscles:[
    {role:'primary',muscles:{id:'abs'}}, {role:'primary',muscles:{id:'quads'}},
    {role:'primary',muscles:{id:'glutes'}}, {role:'secondary',muscles:{id:'triceps'}}
  ]};
  const groups = groupExercises([exercise]);
  assert.deepEqual(groups.map(([label])=>label),['רגליים','ישבן','בטן']);
  assert.ok(groups.every(([,items]) => items.length===1 && items[0]===exercise));
  assert.equal(workoutTitle([exercise.exercise_muscles]),'רגליים, ישבן ובטן');
});
