import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeNext,
  makeTask,
  moveTask,
  normalizeState,
  orderedTasks,
  validateRule,
  taskPrompt,
} from '../board-core.js';

test('daily trigger picks the next local occurrence', () => {
  const now = new Date(2026, 11, 18, 10, 30, 0, 0).getTime();
  const next = computeNext({ kind: 'daily', time: '09:00' }, now);
  assert.equal(new Date(next).getDate(), 19);
  assert.equal(new Date(next).getHours(), 9);

  const laterToday = computeNext({ kind: 'daily', time: '18:00' }, now);
  assert.equal(new Date(laterToday).getDate(), 18);
});

test('weekly trigger skips to the next selected weekday', () => {
  const now = new Date(2026, 11, 18, 10, 0, 0, 0).getTime(); // Friday
  const next = computeNext({ kind: 'weekly', time: '09:00', weekdays: [1] }, now);
  const date = new Date(next);
  assert.equal(date.getDay(), 1);
  assert.ok(next > now);
});

test('every trigger adds its interval', () => {
  const now = 1_000_000;
  assert.equal(computeNext({ kind: 'every', minutes: 30 }, now), now + 30 * 60_000);
});

test('one-shot trigger cannot be in the past', () => {
  const past = new Date(Date.now() - 120_000).toISOString();
  const result = validateRule({ kind: 'once', at: past });
  assert.equal(result.ok, false);
});

test('task move reorders within a column and clamps terminal timestamps', () => {
  const tasks = [
    makeTask({ id: 'a', projectId: 'p', status: 'todo', rank: 1000, title: 'a' }),
    makeTask({ id: 'b', projectId: 'p', status: 'todo', rank: 2000, title: 'b' }),
    makeTask({ id: 'c', projectId: 'p', status: 'todo', rank: 3000, title: 'c' }),
  ];
  moveTask(tasks, 'c', 'todo', 'a');
  assert.deepEqual(orderedTasks(tasks, 'p', 'todo').map((task) => task.id), ['c', 'a', 'b']);

  const merged = moveTask(tasks, 'a', 'merged');
  assert.equal(merged.status, 'merged');
  const reopened = moveTask(tasks, 'a', 'doing');
  assert.equal(reopened.status, 'doing');
  assert.equal(reopened.mergedAt, undefined);
});

test('normalising legacy accepted tasks collapses them when terminal is not split', () => {
  const state = normalizeState({
    seed: true,
    settings: { splitTerminal: false },
    projects: [{ id: 'p', key: 'DSH', name: 'Demo', workdir: '/tmp' }],
    tasks: [{ id: 't', key: 'DSH-1', projectId: 'p', title: 'x', status: 'accepted' }],
  }, { defaultWorkdir: '/tmp' });
  assert.equal(state.tasks[0].status, 'merged');
  assert.ok(state.tasks[0].mergedAt);
});

test('prompt carries the task identity and the no-auto-merge rule', () => {
  const prompt = taskPrompt(
    makeTask({ key: 'DSH-7', title: '修复登录', description: '描述', acceptance: ['通过测试'] }),
    { name: 'Demo', workdir: '/tmp/demo' },
  );
  assert.match(prompt, /DSH-7/);
  assert.match(prompt, /通过测试/);
  assert.match(prompt, /不要自行合并代码/);
});

test('prompt lists subtasks and the current subtask', () => {
  const task = makeTask({
    key: 'DSH-9',
    title: '总任务',
    subtasks: [
      { id: 's1', title: '接口改造', status: 'doing', includeSiblingContext: true },
      { id: 's2', title: '前端联调', status: 'todo' },
    ],
  });
  const prompt = taskPrompt(task, { name: 'Demo' }, task.subtasks[0]);
  assert.match(prompt, /接口改造/);
  assert.match(prompt, /前端联调/);
  assert.match(prompt, /当前子任务/);
});

test('subtask prompt carries parent and sibling descriptions, with a sibling-context toggle', () => {
  const task = makeTask({
    key: 'DSH-10',
    title: '父任务',
    description: '父任务说明',
    reviewNote: '需要按验收意见修改',
    subtasks: [
      {
        id: 's1', title: '接口', description: '接口细节', status: 'doing',
        includeParentContext: true, includeSiblingContext: true,
      },
      {
        id: 's2', title: '前端', description: '前端细节', status: 'todo',
        includeParentContext: true, includeSiblingContext: true,
      },
    ],
  });
  const prompt = taskPrompt(task, { name: 'Demo' }, task.subtasks[1]);
  assert.match(prompt, /父任务说明/);
  assert.match(prompt, /需要按验收意见修改/);
  assert.match(prompt, /接口细节/);
  assert.match(prompt, /当前子任务/);
  assert.match(prompt, /前端细节/);

  const withoutSiblings = taskPrompt(task, { name: 'Demo' }, {
    ...task.subtasks[1],
    includeSiblingContext: false,
  });
  assert.doesNotMatch(withoutSiblings, /接口细节/);
  assert.doesNotMatch(withoutSiblings, /接口/);

  const defaults = makeTask({
    key: 'DSH-11',
    title: '父任务',
    description: '不该出现的父任务说明',
    reviewNote: '不该出现的验收意见',
    acceptance: ['不该出现的验收标准'],
    subtasks: [
      { id: 's1', title: '接口', description: '不该出现的兄弟描述', status: 'doing' },
      { id: 's2', title: '前端', description: '前端自己的说明', status: 'todo' },
    ],
  });
  const defaultPrompt = taskPrompt(defaults, { name: 'Demo' }, defaults.subtasks[1]);
  assert.doesNotMatch(defaultPrompt, /不该出现的父任务说明/);
  assert.doesNotMatch(defaultPrompt, /不该出现的验收标准/);
  assert.doesNotMatch(defaultPrompt, /不该出现的验收意见/);
  assert.doesNotMatch(defaultPrompt, /不该出现的兄弟描述/);
  assert.doesNotMatch(defaultPrompt, /接口/);
  assert.match(defaultPrompt, /前端自己的说明/);
});
