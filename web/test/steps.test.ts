import { expect, test } from 'vitest';
import { advance, finish, PLANS, STEPS, type Mark } from '../src/core/steps';

const plan = PLANS.setUp;
const run = (...calls: [string, `0x${string}`?][]) =>
  calls.reduce<Mark[]>((marks, [text, tx], i) => advance(marks, plan, text, tx, i * 1000), []);

test('a step ends only when the next one starts', () => {
  const marks = run([STEPS.keys.doing], [STEPS.account.doing]);
  expect(marks.map((m) => m.to)).toEqual([1000, undefined]);
  expect(finish(marks, 5000)[1].to).toBe(5000);
});

test('a transaction and its detail stay with their own step', () => {
  const marks = run([STEPS.account.doing], [STEPS.account.doing, '0xaa'], ['Delivered'], [STEPS.viewing.doing]);
  expect(marks[0]).toMatchObject({ from: 0, to: 3000, tx: '0xaa', detail: 'Delivered' });
  expect(marks[1]).toMatchObject({ from: 3000, tx: undefined });
});

test('a step that was not needed is never marked', () => {
  expect(run([STEPS.keys.doing], [STEPS.viewing.doing]).map((m) => m.step)).toEqual([1, 3]);
});

test('going back repeats the later steps', () => {
  const marks = run([STEPS.keys.doing], [STEPS.account.doing], [STEPS.keys.doing]);
  expect(marks).toEqual([{ step: 1, from: 2000, tx: undefined }]);
});
