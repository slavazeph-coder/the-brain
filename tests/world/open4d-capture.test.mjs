import assert from 'node:assert/strict';
import test from 'node:test';
import {compareCameraMarks} from '../../brainsnn-r3f-app/public/world/open4d-capture.mjs';

test('a second shared event checks elapsed durations across different clip start times', () => {
  const marks = [{mark: 1, check: 3}, {mark: 5, check: 7}];
  assert.deepEqual(compareCameraMarks(marks, '30'), {status: 'within-one-frame', spread: 0, span: 2});
  marks[1].check += 1 / 30;
  assert.equal(compareCameraMarks(marks, '30').status, 'within-one-frame');
  assert.equal(compareCameraMarks(marks, '60000/1001').status, 'disagreement');
});

test('a started timing check requires a later event from every camera', () => {
  const first = {mark: 1, check: null};
  assert.equal(compareCameraMarks([first, first], '30').status, 'unchecked');
  assert.equal(compareCameraMarks([first, {mark: 1, check: 4}], '30').status, 'incomplete');
  assert.equal(compareCameraMarks([first, {mark: null, check: 4}], '30').status, 'incomplete');
  assert.equal(compareCameraMarks([{mark: 1, check: 1}, {mark: 2, check: 3}], '30').status, 'too-close');
});
