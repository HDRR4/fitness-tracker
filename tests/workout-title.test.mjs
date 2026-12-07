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
