import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../index.js';

async function withBoard(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-task-board-'));
  const previous = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = root;
  const effects = [];
  const routes = [];
  const sessions = new Map();
  const prompts = [];
  const executedCommands = [];
  let sessionSeq = 0;

  const ctx = {
    get(name) {
      if (name === 'workingDirectory') return { defaultDirectory: root };
      if (name === 'sessionQuery') {
        return {
          async readTitleSnapshots(ids) {
            return ids.map((sessionId) => ({
              sessionId,
              status: 'fulfilled',
              value: { title: { title: `会话标题 ${sessionId}`, updatedAt: Date.now() } },
            }));
          },
        };
      }
      if (name === 'skills') {
        return {
          async list() {
            return [{
              name: 'demo-skill',
              description: '演示技能',
              invocation: { modelInvocable: true, userInvocable: true },
              source: 'test',
            }];
          },
        };
      }
      if (name === 'sessionSkillCatalog') {
        return {
          async list() {
            return {
              skills: [{
                name: 'demo-skill',
                description: '演示技能',
                whenToUse: '演示',
                modelInvocable: true,
              }],
            };
          },
        };
      }
      if (name === 'commands') {
        return {
          find(_agent, commandName) {
            return commandName === 'goal' ? { name: 'goal' } : undefined;
          },
          async list() {
            return [{ name: 'goal', description: '设置目标', input: { hint: '目标' } }];
          },
          async execute(_agent, line) {
            executedCommands.push(line);
            return { result: { kind: 'success' } };
          },
        };
      }
      return undefined;
    },
    effect(register) {
      const cleanup = register();
      if (typeof cleanup === 'function') effects.push(cleanup);
      return cleanup;
    },
    webServer: {
      register(route) {
        routes.push(route);
        return () => {};
      },
    },
    sessionController: {
      async create({ cwd }) {
        sessionSeq += 1;
        const sessionId = `sess_${sessionSeq}`;
        sessions.set(sessionId, { cwd });
        return { sessionId };
      },
      async prompt(request, signal) {
        assert.ok(signal && typeof signal.throwIfAborted === 'function', 'prompt needs a signal');
        prompts.push(request);
        return { accepted: true };
      },
      async cancel() {
        return { accepted: true };
      },
      async state(_request, signal) {
        assert.ok(signal && typeof signal.throwIfAborted === 'function', 'state needs a signal');
        return { running: false, active: false, pendingInput: [], queue: null, cursor: 0 };
      },
      async list(_request, signal) {
        assert.ok(signal && typeof signal.throwIfAborted === 'function', 'list needs a signal');
        return {
          items: [...sessions.entries()].map(([sessionId, value]) => ({
            sessionId,
            cwd: value.cwd,
            updatedAt: Date.now(),
            running: false,
            blank: true,
          })),
        };
      },
      async resolveAgent(sessionId) {
        return { agent: { id: sessionId } };
      },
    },
  };

  apply(ctx);
  const route = routes[0];

  async function call(body) {
    let status = 0;
    let text = '';
    const req = (async function* request() {
      yield Buffer.from(JSON.stringify(body));
    }());
    const res = {
      writeHead(code) {
        status = code;
      },
      end(value) {
        text = value;
      },
    };
    await route.handler(req, res);
    return { status, payload: JSON.parse(text) };
  }

  try {
    await run({ call, prompts, sessions, root, executedCommands });
  } finally {
    for (const cleanup of effects.reverse()) {
      try {
        await cleanup();
      } catch {
        /* ignore */
      }
    }
    if (previous === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('host API seeds a project, runs a task in a session and moves it through acceptance', async () => {
  await withBoard(async ({ call, prompts, sessions }) => {
    const boot = await call({ action: 'bootstrap' });
    assert.equal(boot.payload.ok, true);
    assert.equal(boot.payload.value.projects.length, 1);
    const project = boot.payload.value.projects[0];

    const created = await call({
      action: 'task.create',
      projectId: project.id,
      title: '实现任务看板',
      acceptance: ['能拖动', '能验收'],
    });
    assert.equal(created.payload.ok, true);
    const task = created.payload.value;
    assert.equal(task.key, 'DSH-1');
    assert.equal(task.status, 'todo');

    const started = await call({ action: 'task.start', id: task.id });
    assert.equal(started.payload.ok, true);
    assert.equal(started.payload.value.task.status, 'doing');
    assert.equal(sessions.size, 1);
    assert.match(prompts[0].content[0].text, /DSH-1/);

    const afterStart = await call({ action: 'bootstrap' });
    const runningTask = afterStart.payload.value.tasks.find((item) => item.id === task.id);
    assert.ok(runningTask.activeRun);
    assert.equal(runningTask.threadSessionId, 'sess_1');

    const stopped = await call({ action: 'task.stop', id: task.id });
    assert.equal(stopped.payload.ok, true);
    assert.equal(stopped.payload.value.stopped, 1);
    assert.equal(stopped.payload.value.runs[0].state, 'stopped');

    const reviewed = await call({ action: 'task.submitReview', id: task.id });
    assert.equal(reviewed.payload.value.status, 'review');

    const accepted = await call({ action: 'task.accept', id: task.id, mergeRef: '!12' });
    assert.equal(accepted.payload.value.status, 'merged');
    assert.equal(accepted.payload.value.mergeRef, '!12');
    assert.ok(accepted.payload.value.mergedAt);
  });
});

test('scheduled trigger validates, pauses and resumes', async () => {
  await withBoard(async ({ call }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const created = await call({ action: 'task.create', projectId: project.id, title: '定时任务' });
    const task = created.payload.value;

    const saved = await call({
      action: 'trigger.save',
      taskId: task.id,
      rule: { kind: 'daily', time: '09:30' },
    });
    assert.equal(saved.payload.ok, true);
    const trigger = saved.payload.value;
    assert.equal(trigger.status, 'active');
    assert.ok(trigger.nextAt > Date.now());

    const paused = await call({ action: 'trigger.pause', id: trigger.id });
    assert.equal(paused.payload.value.status, 'paused');

    const resumed = await call({ action: 'trigger.resume', id: trigger.id });
    assert.equal(resumed.payload.value.status, 'active');
  });
});

test('split terminal accepts first and merges second', async () => {
  await withBoard(async ({ call }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const created = await call({ action: 'task.create', projectId: project.id, title: '拆分终态' });
    const task = created.payload.value;

    await call({ action: 'settings.update', splitTerminal: true });
    await call({ action: 'task.move', id: task.id, status: 'review' });
    const accepted = await call({ action: 'task.accept', id: task.id });
    assert.equal(accepted.payload.value.status, 'accepted');
    assert.ok(accepted.payload.value.acceptedAt);
    assert.equal(accepted.payload.value.mergedAt, undefined);

    const merged = await call({ action: 'task.merge', id: task.id, mergeRef: 'abc123' });
    assert.equal(merged.payload.value.status, 'merged');
    assert.ok(merged.payload.value.mergedAt);
  });
});

test('two concurrent starts create one run and one session', async () => {
  await withBoard(async ({ call, prompts, sessions }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const created = await call({ action: 'task.create', projectId: project.id, title: '并发启动' });
    const task = created.payload.value;

    const [first, second] = await Promise.all([
      call({ action: 'task.start', id: task.id }),
      call({ action: 'task.start', id: task.id }),
    ]);
    assert.equal([first, second].filter((result) => result.payload.ok).length, 1);
    assert.equal(sessions.size, 1);
    assert.equal(prompts.length, 1);

    const after = await call({ action: 'bootstrap' });
    const active = after.payload.value.tasks.find((item) => item.id === task.id).activeRun;
    assert.ok(active);
  });
});

test('review and merged transitions are guarded', async () => {
  await withBoard(async ({ call }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const created = await call({ action: 'task.create', projectId: project.id, title: '验收门禁' });
    const task = created.payload.value;

    const directMerge = await call({ action: 'task.move', id: task.id, status: 'merged' });
    assert.equal(directMerge.payload.ok, false);

    const review = await call({ action: 'task.move', id: task.id, status: 'review' });
    assert.equal(review.payload.ok, true);

    const started = await call({ action: 'task.start', id: task.id });
    assert.equal(started.payload.ok, false);

    const accepted = await call({ action: 'task.accept', id: task.id });
    assert.equal(accepted.payload.ok, true);
    assert.equal(accepted.payload.value.status, 'merged');
  });
});

test('session picker returns a readable title next to the id', async () => {
  await withBoard(async ({ call }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const created = await call({ action: 'task.create', projectId: project.id, title: '会话标题' });
    await call({ action: 'task.start', id: created.payload.value.id });

    const sessions = await call({ action: 'sessions' });
    assert.equal(sessions.payload.ok, true);
    assert.equal(sessions.payload.value.items.length, 1);
    assert.match(sessions.payload.value.items[0].title, /会话标题/);
  });
});

test('subtasks can be created, linked to a session, run and deleted', async () => {
  await withBoard(async ({ call, prompts }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const created = await call({ action: 'task.create', projectId: project.id, title: '拆分任务' });
    const task = created.payload.value;

    await call({ action: 'task.start', id: task.id });
    await call({ action: 'task.stop', id: task.id });

    const withSubtask = await call({ action: 'subtask.create', taskId: task.id, title: '子任务 A' });
    assert.equal(withSubtask.payload.ok, true);
    assert.equal(withSubtask.payload.value.subtasks.length, 1);
    const subtask = withSubtask.payload.value.subtasks[0];

    const linked = await call({
      action: 'subtask.linkSession',
      taskId: task.id,
      subtaskId: subtask.id,
      sessionId: 'sess_1',
    });
    assert.equal(linked.payload.ok, true);
    assert.deepEqual(linked.payload.value.subtasks[0].sessionIds, ['sess_1']);

    const started = await call({
      action: 'subtask.run',
      taskId: task.id,
      subtaskId: subtask.id,
      sessionId: 'sess_1',
    });
    assert.equal(started.payload.ok, true);
    assert.equal(started.payload.value.subtask.status, 'doing');
    assert.match(prompts.at(-1).content[0].text, /子任务 A/);

    const stopped = await call({ action: 'subtask.stop', taskId: task.id, subtaskId: subtask.id });
    assert.equal(stopped.payload.ok, true);
    assert.equal(stopped.payload.value.run.state, 'stopped');

    const done = await call({
      action: 'subtask.update',
      taskId: task.id,
      subtaskId: subtask.id,
      status: 'done',
    });
    assert.equal(done.payload.value.subtasks[0].status, 'done');

    const deleted = await call({ action: 'subtask.delete', taskId: task.id, subtaskId: subtask.id });
    assert.equal(deleted.payload.value.subtasks.length, 0);
  });
});

test('a subtask without a linked session creates one by default', async () => {
  await withBoard(async ({ call, prompts, sessions }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const created = await call({ action: 'task.create', projectId: project.id, title: '默认新建会话' });
    const task = created.payload.value;
    const withSubtask = await call({ action: 'subtask.create', taskId: task.id, title: '子任务 B' });
    const subtask = withSubtask.payload.value.subtasks[0];

    const started = await call({
      action: 'subtask.run',
      taskId: task.id,
      subtaskId: subtask.id,
    });
    assert.equal(started.payload.ok, true);
    assert.equal(sessions.size, 1);
    assert.deepEqual(started.payload.value.subtask.sessionIds, ['sess_1']);
    assert.match(prompts.at(-1).content[0].text, /子任务 B/);
  });
});

test('tasks can move projects and subtasks can override their project', async () => {
  await withBoard(async ({ call, sessions, root }) => {
    const projectBPath = path.join(root, 'project-b');
    await fs.mkdir(projectBPath, { recursive: true });
    const boot = await call({ action: 'bootstrap' });
    const projectA = boot.payload.value.projects[0];
    const projectB = (await call({
      action: 'project.create',
      name: '项目 B',
      key: 'PRJB',
      workdir: projectBPath,
    })).payload.value;

    const created = await call({ action: 'task.create', projectId: projectA.id, title: '跨项目任务' });
    const task = created.payload.value;
    await call({ action: 'task.start', id: task.id });
    await call({ action: 'task.stop', id: task.id });

    const moved = await call({ action: 'task.moveProject', id: task.id, projectId: projectB.id });
    assert.equal(moved.payload.ok, true);
    assert.equal(moved.payload.value.projectId, projectB.id);
    assert.match(moved.payload.value.key, /^PRJB-/);
    assert.equal(moved.payload.value.threadSessionId, undefined);

    const withSubtask = await call({ action: 'subtask.create', taskId: task.id, title: '使用 B 项目' });
    const subtask = withSubtask.payload.value.subtasks[0];
    const updated = await call({
      action: 'subtask.update',
      taskId: task.id,
      subtaskId: subtask.id,
      projectId: projectB.id,
    });
    assert.equal(updated.payload.value.subtasks[0].projectId, projectB.id);

    const started = await call({ action: 'subtask.run', taskId: task.id, subtaskId: subtask.id });
    assert.equal(started.payload.ok, true);
    const createdSessionId = started.payload.value.run.sessionId;
    assert.equal(sessions.get(createdSessionId).cwd, projectBPath);
  });
});

test('prompt catalog lists user-invocable skills and commands', async () => {
  await withBoard(async ({ call }) => {
    const catalog = await call({ action: 'promptCatalog', sessionId: 'sess_1' });
    assert.equal(catalog.payload.ok, true);
    assert.equal(catalog.payload.value.skills[0].name, 'demo-skill');
    assert.equal(catalog.payload.value.commands[0].name, 'goal');
  });
});

test('a leading slash command executes before the task prompt', async () => {
  await withBoard(async ({ call, prompts, executedCommands }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const created = await call({
      action: 'task.create',
      projectId: project.id,
      title: '命令任务',
      description: '/goal 目标\n完成实际工作',
    });
    const started = await call({ action: 'task.start', id: created.payload.value.id });
    assert.equal(started.payload.ok, true);
    assert.deepEqual(executedCommands, ['/goal 目标']);
    assert.match(prompts.at(-1).content[0].text, /完成实际工作/);
    assert.doesNotMatch(prompts.at(-1).content[0].text, /\/goal 目标/);
  });
});

test('a bound subtask uses its session by default and rejects a second link', async () => {
  await withBoard(async ({ call, sessions }) => {
    const boot = await call({ action: 'bootstrap' });
    const project = boot.payload.value.projects[0];
    const firstTask = (await call({ action: 'task.create', projectId: project.id, title: '任务一' })).payload.value;
    await call({ action: 'task.start', id: firstTask.id });
    await call({ action: 'task.stop', id: firstTask.id });

    const secondTask = (await call({ action: 'task.create', projectId: project.id, title: '任务二' })).payload.value;
    await call({ action: 'task.start', id: secondTask.id });
    await call({ action: 'task.stop', id: secondTask.id });

    const subtask = (await call({ action: 'subtask.create', taskId: firstTask.id, title: '单会话子任务' }))
      .payload.value.subtasks[0];
    await call({ action: 'subtask.linkSession', taskId: firstTask.id, subtaskId: subtask.id, sessionId: 'sess_1' });
    const rejected = await call({
      action: 'subtask.linkSession',
      taskId: firstTask.id,
      subtaskId: subtask.id,
      sessionId: 'sess_2',
    });
    assert.equal(rejected.payload.ok, false);
    assert.match(rejected.payload.error, /已经绑定/);

    const started = await call({ action: 'subtask.run', taskId: firstTask.id, subtaskId: subtask.id });
    assert.equal(started.payload.ok, true);
    assert.equal(started.payload.value.run.sessionId, 'sess_1');
    await call({ action: 'subtask.stop', taskId: firstTask.id, subtaskId: subtask.id });

    await call({ action: 'subtask.unlinkSession', taskId: firstTask.id, subtaskId: subtask.id, sessionId: 'sess_1' });
    const relinked = await call({
      action: 'subtask.linkSession',
      taskId: firstTask.id,
      subtaskId: subtask.id,
      sessionId: 'sess_2',
    });
    assert.deepEqual(relinked.payload.value.subtasks[0].sessionIds, ['sess_2']);
    const startedAgain = await call({ action: 'subtask.run', taskId: firstTask.id, subtaskId: subtask.id });
    assert.equal(startedAgain.payload.value.run.sessionId, 'sess_2');
    assert.equal(sessions.size, 2);
  });
});
