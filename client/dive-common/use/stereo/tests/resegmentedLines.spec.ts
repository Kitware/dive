import resegmentedLines from '../resegmentedLines';

it('holds back the measurement until both cameras followed, or the other line is the user\'s', () => {
  const lines = resegmentedLines();
  const left = (userLine = false) => lines.measurable(1, 0, 'left', 'right', userLine);
  const right = () => lines.measurable(1, 0, 'right', 'left', false);
  expect(left()).toBe(true);
  lines.mark(1, 0, 'left');
  expect(left()).toBe(false);
  expect(left(true)).toBe(true);
  expect(lines.measurable(1, 5, 'left', 'right', false)).toBe(true);
  // A commit does not make a one-sided move agree; the other side's does.
  lines.settle(1, 0);
  expect(left()).toBe(false);
  lines.mark(1, 0, 'right');
  expect(right()).toBe(true);
  lines.settle(1, 0);
  lines.mark(1, 0, 'right');
  expect(right()).toBe(false);
  expect(lines.unmark(1, 0, 'right')).toBe(true);
  expect(lines.unmark(1, 0, 'right')).toBe(false);
  expect(right()).toBe(true);
  lines.mark(1, 0, 'left');
  lines.forget(1, 0);
  expect(left()).toBe(true);
});
