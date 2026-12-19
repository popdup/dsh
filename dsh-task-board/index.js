// dsh-task-board — Host half.
//
// Owns the durable board state (projects, tasks, runs, triggers) in a JSON
// document under the DSH profile, exposes one same-origin HTTP endpoint for
// the Client half, runs the local trigger scheduler, and bridges runs to DSH
// Sessions through the `sessionController` service.
//
// One endpoint: POST /api-task-board { action, ... }

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ACTIVE_RUN_STATES,
  activeRunFor,
  capRuns,
  computeNext,
  emptyState,
  isTriggerDue,
  makeProject,
  makeRun,
  makeSubtask,
  makeTask,
  makeTrigger,
  moveTask,
  nextAfterFire,
  normalizeKey,
  normalizeState,
  taskPrompt,
  validateRule,
} from './board-core.js';

const TICK_MS = 15_000;
const POLL_MS = 2_500;
const MISSED_GRACE_MS = 5 * 60_000;
const MAX_BODY_BYTES = 1_000_000;
const READ_TIMEOUT_MS = 10_000;
const PROMPT_TIMEOUT_MS = 60_000;

export const inject = ['webServer', 'sessionController'];

function profileRoot() {
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR;
  const cwd = process.cwd();
  if (cwd && cwd.includes(`${path.sep}profiles${path.sep}`)) return cwd;
  return path.join(os.homedir(), '.dsh');
}

function resolveStateFile() {
  return path.join(profileRoot(), 'task-board', 'state.json');
}

async function migrateLegacyStateFile(file) {
  const legacy = path.join(os.homedir(), '.dsh', 'task-board', 'state.json');
  if (file === legacy) return;
  try {
    await fs.access(file);
    return;
  } catch {
    /* new location does not exist yet */
  }
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.copyFile(legacy, file);
  } catch {
    /* no legacy board to migrate */
  }
}

function expandHome(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text === '~') return os.homedir();
  if (text.startsWith('~/')) return path.join(os.homedir(), text.slice(2));
  return text;
}

function toIso(value) {
  if (Number.isFinite(value)) return new Date(value).toISOString();
  return typeof value === 'string' ? value : '';
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(text || '{}');
}

class BoardStore {
  constructor(file, defaultWorkdir) {
    this.file = file;
    this.defaultWorkdir = defaultWorkdir;
    this.state = emptyState(defaultWorkdir);
    this.writeChain = Promise.resolve();
    this.warning = '';
  }

  async load(seedWorkdir = this.defaultWorkdir) {
    this.defaultWorkdir = seedWorkdir;
    try {
      const text = await fs.readFile(this.file, 'utf8');
      this.state = normalizeState(JSON.parse(text), { defaultWorkdir: seedWorkdir });
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        this.state = normalizeState(emptyState(seedWorkdir), {
          defaultWorkdir: seedWorkdir,
        });
        await this.save();
        return this.state;
      }
      if (!(error instanceof SyntaxError)) throw error;
      const backup = `${this.file}.corrupt-${Date.now()}`;
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.rename(this.file, backup);
      this.warning = `看板状态文件损坏，已备份到 ${backup}，并新建了空看板。`;
      this.state = normalizeState(emptyState(seedWorkdir), {
        defaultWorkdir: seedWorkdir,
      });
      await this.save();
    }
    return this.state;
  }

  save() {
    const snapshot = JSON.stringify(this.state, null, 2);
    const file = this.file;
    this.writeChain = this.writeChain
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const temporary = `${file}.${process.pid}.tmp`;
        const handle = await fs.open(temporary, 'w');
        try {
          await handle.writeFile(snapshot, 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
        await fs.rename(temporary, file);
      });
    return this.writeChain;
  }
}

function summarizeRun(run) {
  return {
    id: run.id,
    taskId: run.taskId,
    sessionId: run.sessionId,
    trigger: run.trigger,
    state: run.state,
    startedAt: run.startedAt,
    promptedAt: run.promptedAt,
    endedAt: run.endedAt,
    subtaskId: run.subtaskId,
    subtaskTitle: run.subtaskTitle,
    error: run.error,
  };
}

function summarizeTask(task, runs) {
  const taskRuns = runs
    .filter((run) => run.taskId === task.id)
    .sort((left, right) => right.startedAt - left.startedAt);
  const latest = taskRuns[0];
  const active = taskRuns.find((run) => ACTIVE_RUN_STATES.includes(run.state));
  const activeRunCount = taskRuns.filter((run) => ACTIVE_RUN_STATES.includes(run.state)).length;
  return {
    ...task,
    activeRun: active ? summarizeRun(active) : undefined,
    activeRunCount,
    latestRun: latest ? summarizeRun(latest) : undefined,
  };
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block && typeof block === 'object' && typeof block.text === 'string' ? block.text : ''))
    .join('');
}

export function apply(ctx) {
  const workingDirectory = ctx.get('workingDirectory');
  const defaultWorkdir = workingDirectory && typeof workingDirectory.defaultDirectory === 'string'
    ? workingDirectory.defaultDirectory
    : os.homedir();
  const store = new BoardStore(resolveStateFile(), defaultWorkdir);
  const state = () => store.state;
  const startingTasks = new Set();

  async function pickSeedWorkdir() {
    try {
      const list = await ctx.sessionController.list({}, AbortSignal.timeout(READ_TIMEOUT_MS));
      const items = Array.isArray(list.items) ? list.items : [];
      for (const item of items) {
        const cwd = typeof item.cwd === 'string' ? item.cwd : '';
        if (path.isAbsolute(cwd) && !cwd.startsWith(profileRoot() + path.sep) && cwd !== profileRoot()) {
          return cwd;
        }
      }
    } catch {
      /* Session listing is optional for seeding. */
    }
    return defaultWorkdir;
  }

  const findProject = (id) => state().projects.find((project) => project.id === id);
  const findTask = (id) => state().tasks.find((task) => task.id === id);
  const findSubtask = (task, id) => (task?.subtasks || []).find((subtask) => subtask.id === id);
  const findTrigger = (id) => state().triggers.find((trigger) => trigger.id === id);
  const triggerForTask = (taskId) => state().triggers.find((trigger) => trigger.taskId === taskId);

  function pauseTriggerForTask(taskId) {
    const trigger = triggerForTask(taskId);
    if (trigger && trigger.status === 'active') trigger.status = 'paused';
  }

  function activeRunForSubtask(taskId, subtaskId) {
    return state().runs.find((run) => run.taskId === taskId
      && run.subtaskId === subtaskId
      && ACTIVE_RUN_STATES.includes(run.state));
  }

  function splitLeadingCommand(text) {
    const lines = String(text || '').split(/\r?\n/);
    const index = lines.findIndex((line) => line.trim().length > 0);
    if (index < 0) return null;
    const first = lines[index].trim();
    const match = /^\/([a-z0-9][a-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(first);
    if (!match) return null;
    return {
      name: match[1],
      line: first,
      rest: lines.slice(index + 1).join('\n').trim(),
    };
  }

  async function executeLeadingCommand(text, sessionId) {
    const parsed = splitLeadingCommand(text);
    if (!parsed) return { text: String(text || ''), executed: false };
    const commandsService = ctx.get('commands');
    if (!commandsService) return { text: String(text || ''), executed: false };
    let agent;
    try {
      const resolved = await ctx.sessionController.resolveAgent(sessionId);
      if (!resolved || !resolved.agent) return { text: String(text || ''), executed: false };
      agent = resolved.agent;
    } catch {
      return { text: String(text || ''), executed: false };
    }
    const command = commandsService.find(agent, parsed.name);
    if (!command) return { text: String(text || ''), executed: false };
    const execution = await commandsService.execute(
      agent,
      parsed.line,
      [],
      AbortSignal.timeout(READ_TIMEOUT_MS),
    );
    if (!execution) return { text: String(text || ''), executed: false };
    if (execution.result?.kind === 'error') {
      throw new Error(execution.result.text || `命令 /${parsed.name} 执行失败`);
    }
    return { text: parsed.rest, executed: true };
  }

  function normalizeDir(value) {
    return String(value || '').replace(/[\\/]+$/, '');
  }

  function sessionInProject(cwd, project) {
    if (!project || !project.workdir) return true;
    if (!cwd) return false;
    const root = normalizeDir(project.workdir);
    const target = normalizeDir(cwd);
    return target === root || target.startsWith(root + path.sep);
  }

  async function sessionCwdOf(sessionId) {
    const list = await ctx.sessionController.list({}, AbortSignal.timeout(READ_TIMEOUT_MS));
    const item = (list.items || []).find((entry) => entry.sessionId === sessionId);
    return item && typeof item.cwd === 'string' ? item.cwd : undefined;
  }

  async function validateSessionProject(sessionId, project) {
    if (!project || !project.workdir) return;
    const cwd = await sessionCwdOf(sessionId);
    if (!cwd) throw new Error('无法确认执行会话所属的项目目录');
    if (!sessionInProject(cwd, project)) {
      throw new Error(`执行会话不在项目「${project.name}」的工作目录下`);
    }
  }

  async function ensureProjectWorkdir(workdir) {
    const expanded = expandHome(workdir);
    if (!expanded) return { ok: false, error: '请填写项目工作目录' };
    if (!path.isAbsolute(expanded)) return { ok: false, error: '项目工作目录必须是绝对路径' };
    try {
      const stat = await fs.stat(expanded);
      if (!stat.isDirectory()) return { ok: false, error: '项目工作目录不是文件夹' };
    } catch {
      return { ok: false, error: `项目工作目录不存在：${expanded}` };
    }
    return { ok: true, workdir: expanded };
  }

  async function validateSessionBinding(sessionId, taskId, project) {
    if (!sessionId) return;
    await validateSessionExists(sessionId);
    if (project) await validateSessionProject(sessionId, project);
    const shared = state().tasks.find((task) => task.id !== taskId
      && task.threadSessionId === sessionId);
    if (shared) throw new Error(`这条会话已经绑定任务 ${shared.key}`);
  }

  async function validateSessionExists(sessionId) {
    if (!sessionId) return;
    try {
      await ctx.sessionController.state({ sessionId }, AbortSignal.timeout(READ_TIMEOUT_MS));
    } catch (error) {
      const detail = error && error.message ? `：${error.message}` : '';
      throw new Error(`无法读取执行会话${detail}`);
    }
  }

  function bootstrapValue() {
    const runs = state().runs.slice(-200);
    return {
      now: Date.now(),
      settings: state().settings,
      projects: state().projects,
      tasks: state().tasks.map((task) => summarizeTask(task, runs)),
      runs: runs.map(summarizeRun),
      triggers: state().triggers,
      stateFile: store.file,
      stateWarning: store.warning || undefined,
    };
  }

  async function ensureThreadSession(task, project, preferredSessionId) {
    if (preferredSessionId) return preferredSessionId;
    if (task.threadSessionId) return task.threadSessionId;

    const created = await ctx.sessionController.create({
      cwd: project.workdir || undefined,
      agentPreset: project.agentPreset || undefined,
    });
    task.threadSessionId = created.sessionId;
    task.sessionMode = 'new';
    return created.sessionId;
  }

  async function startTask(task, source, preferredSessionId) {
    const project = findProject(task.projectId);
    if (!project) throw new Error('任务所属项目不存在');
    if (task.status === 'merged' || task.status === 'accepted' || task.status === 'review') {
      throw new Error('任务已经在验收流程中，请先退回再运行');
    }
    const parentKey = `parent:${task.id}`;
    if (startingTasks.has(parentKey)) throw new Error('该任务正在启动中');
    if ([...startingTasks].some((key) => key.startsWith(`subtask:${task.id}:`))) {
      throw new Error('该任务的子任务正在启动，请稍后再试');
    }
    const active = activeRunFor(state().runs, task.id);
    if (active) throw new Error('该任务已有正在执行的一轮');

    startingTasks.add(parentKey);
    try {
      const sessionId = await ensureThreadSession(task, project, preferredSessionId);
      await validateSessionProject(sessionId, project);
      const shared = state().tasks.find((item) => item.id !== task.id
        && item.threadSessionId === sessionId);
      if (shared) throw new Error(`这条会话已经绑定任务 ${shared.key}`);
      const otherBoardRun = state().runs.find((run) => run.sessionId === sessionId
        && ACTIVE_RUN_STATES.includes(run.state));
      if (otherBoardRun) throw new Error('这条会话还有另一个看板任务在运行');
      let snapshot;
      try {
        snapshot = await ctx.sessionController.state({ sessionId }, AbortSignal.timeout(READ_TIMEOUT_MS));
      } catch (error) {
        const detail = error && error.message ? `：${error.message}` : '';
        throw new Error(`无法读取执行会话${detail}`);
      }
      if (snapshot.running || (Array.isArray(snapshot.pendingInput) && snapshot.pendingInput.length > 0)) {
        throw new Error('执行会话正忙，请等待本轮结束或选择其他会话');
      }
      const command = await executeLeadingCommand(task.description, sessionId);
      const run = makeRun({
        taskId: task.id,
        sessionId,
        trigger: source,
        state: 'starting',
      });
      state().runs.push(run);
      task.status = 'doing';
      task.updatedAt = Date.now();
      await store.save();

      try {
        await ctx.sessionController.prompt({
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: `${taskPrompt(task, project, undefined, { taskDescription: command.text })}\n\n【看板运行 ${run.id}】` }],
        }, AbortSignal.timeout(PROMPT_TIMEOUT_MS));
        run.promptedAt = Date.now();
      } catch (error) {
        run.state = 'failed';
        run.error = String(error && error.message ? error.message : error);
        run.endedAt = Date.now();
      }
      if (run.state === 'stopped') {
        await dequeueRunPrompt(run);
        await ctx.sessionController.cancel({ sessionId }).catch(() => {});
        await dequeueRunPrompt(run);
      }
      state().runs = capRuns(state().runs);
      await store.save();
      if (run.state === 'failed') throw new Error(run.error || '启动运行失败');
      return { task: summarizeTask(task, state().runs), run: summarizeRun(run) };
    } finally {
      startingTasks.delete(parentKey);
    }
  }

  async function startSubtaskRun(task, subtask, project, sessionId, source = 'manual') {
    if (!sessionId) throw new Error('请先为子任务关联一个会话');
    if (!subtask.sessionIds.includes(sessionId)) throw new Error('这条会话还没有关联到该子任务');
    if (task.status === 'merged' || task.status === 'accepted' || task.status === 'review') {
      throw new Error('任务已经在验收流程中，请先退回再运行');
    }
    const key = `subtask:${task.id}:${subtask.id}`;
    if (startingTasks.has(key)) throw new Error('该子任务正在启动中');
    if (startingTasks.has(`parent:${task.id}`)) throw new Error('任务主线程正在启动，请稍后再试');
    if (activeRunForSubtask(task.id, subtask.id)) throw new Error('该子任务已有正在执行的一轮');
    const parentRun = state().runs.find((run) => run.taskId === task.id
      && !run.subtaskId
      && ACTIVE_RUN_STATES.includes(run.state));
    if (parentRun) throw new Error('任务主线程正在运行，等它结束再启动子任务');

    startingTasks.add(key);
    try {
      const sameSession = state().runs.find((run) => run.sessionId === sessionId
        && ACTIVE_RUN_STATES.includes(run.state));
      if (sameSession) throw new Error('这条会话还有另一个运行中的任务');
      let snapshot;
      try {
        snapshot = await ctx.sessionController.state({ sessionId }, AbortSignal.timeout(READ_TIMEOUT_MS));
      } catch (error) {
        const detail = error && error.message ? `：${error.message}` : '';
        throw new Error(`无法读取执行会话${detail}`);
      }
      if (snapshot.running || (Array.isArray(snapshot.pendingInput) && snapshot.pendingInput.length > 0)) {
        throw new Error('执行会话正忙，请等待本轮结束或选择其他会话');
      }
      await validateSessionProject(sessionId, project);
      const command = await executeLeadingCommand(subtask.description || '', sessionId);

      const run = makeRun({
        taskId: task.id,
        sessionId,
        trigger: source,
        state: 'starting',
        subtaskId: subtask.id,
        subtaskTitle: subtask.title,
      });
      state().runs.push(run);
      task.status = 'doing';
      task.updatedAt = Date.now();
      subtask.status = 'doing';
      subtask.updatedAt = Date.now();
      await store.save();

      try {
        await ctx.sessionController.prompt({
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: `${taskPrompt(task, project, subtask, { subtaskDescription: command.text })}\n\n【看板运行 ${run.id}】` }],
        }, AbortSignal.timeout(PROMPT_TIMEOUT_MS));
        run.promptedAt = Date.now();
      } catch (error) {
        run.state = 'failed';
        run.error = String(error && error.message ? error.message : error);
        run.endedAt = Date.now();
      }
      if (run.state === 'stopped') {
        await dequeueRunPrompt(run);
        await ctx.sessionController.cancel({ sessionId }).catch(() => {});
        await dequeueRunPrompt(run);
      }
      state().runs = capRuns(state().runs);
      await store.save();
      if (run.state === 'failed') throw new Error(run.error || '启动运行失败');
      return {
        task: summarizeTask(task, state().runs),
        subtask,
        run: summarizeRun(run),
      };
    } finally {
      startingTasks.delete(key);
    }
  }

  async function stopRun(run) {
    await dequeueRunPrompt(run);
    try {
      await ctx.sessionController.cancel({ sessionId: run.sessionId });
    } catch {
      // The turn may have ended between the read and the cancel.
    }
    await dequeueRunPrompt(run);
    run.state = 'stopped';
    run.endedAt = Date.now();
  }

  async function stopTask(task) {
    const runs = state().runs.filter((run) => run.taskId === task.id
      && ACTIVE_RUN_STATES.includes(run.state));
    if (runs.length === 0) throw new Error('该任务没有正在执行的一轮');
    for (const run of runs) await stopRun(run);
    task.updatedAt = Date.now();
    await store.save();
    return {
      task: summarizeTask(task, state().runs),
      stopped: runs.length,
      runs: runs.map(summarizeRun),
    };
  }

  async function stopSubtask(task, subtask) {
    const run = activeRunForSubtask(task.id, subtask.id);
    if (!run) throw new Error('该子任务没有正在执行的一轮');
    await stopRun(run);
    task.updatedAt = Date.now();
    await store.save();
    return {
      task: summarizeTask(task, state().runs),
      subtask,
      run: summarizeRun(run),
    };
  }

  async function dequeueRunPrompt(run) {
    try {
      const snapshot = await ctx.sessionController.state({ sessionId: run.sessionId }, AbortSignal.timeout(READ_TIMEOUT_MS));
      const queued = Array.isArray(snapshot.queue) ? snapshot.queue : [];
      const item = queued.find((entry) => contentText(entry.content).includes(run.id));
      if (item) {
        await ctx.sessionController.updateQueue({
          sessionId: run.sessionId,
          itemId: item.id,
          action: { kind: 'remove' },
        });
      }
    } catch {
      // The prompt may already be running; the cancel path still applies.
    }
  }

  async function pollRuns() {
    const active = state().runs.filter((run) => ACTIVE_RUN_STATES.includes(run.state));
    if (active.length === 0) return;
    let changed = false;
    for (const run of active) {
      try {
        const snapshot = await ctx.sessionController.state({ sessionId: run.sessionId }, AbortSignal.timeout(READ_TIMEOUT_MS));
        run.pollFailures = 0;
        const pending = Array.isArray(snapshot.pendingInput) ? snapshot.pendingInput : [];
        const queue = Array.isArray(snapshot.queue) ? snapshot.queue : [];
        if (pending.length > 0) {
          if (run.state !== 'waiting') {
            run.state = 'waiting';
            changed = true;
          }
          run.sawRunning = true;
          continue;
        }
        if (snapshot.running) {
          if (run.state !== 'running') {
            run.state = 'running';
            changed = true;
          }
          run.sawRunning = true;
          continue;
        }
        if (queue.length > 0) {
          // Our prompt may still be queued behind another turn; never declare
          // the run finished while the session still holds pending input.
          continue;
        }
        if (run.state === 'running' || run.state === 'waiting' || run.sawRunning) {
          run.state = 'completed';
          run.endedAt = Date.now();
          changed = true;
          continue;
        }
        // A short task can begin and finish between two polls. Once the
        // prompt has had time to be admitted, an idle session means done.
        if (run.state === 'starting' && run.promptedAt && Date.now() - run.promptedAt > 10_000) {
          run.state = 'completed';
          run.endedAt = Date.now();
          changed = true;
        }
      } catch (error) {
        run.pollFailures = (run.pollFailures || 0) + 1;
        const message = String(error && error.message ? error.message : error);
        if (/not[-_ ]?found|no such|missing/i.test(message)
          || run.pollFailures >= 5
          || (run.state === 'starting' && Date.now() - run.startedAt > 90_000)) {
          run.state = 'failed';
          run.error = message;
          run.endedAt = Date.now();
          changed = true;
        }
      }
    }
    if (changed) await store.save();
  }

  async function tickTriggers() {
    const now = Date.now();
    let changed = false;
    for (const trigger of state().triggers) {
      if (!isTriggerDue(trigger, now)) continue;
      const task = findTask(trigger.taskId);
      if (!task) {
        trigger.status = 'ended';
        changed = true;
        continue;
      }
      if (activeRunFor(state().runs, task.id)) {
        trigger.lastSkippedAt = now;
        if (trigger.rule?.kind !== 'once') {
          trigger.nextAt = nextAfterFire(trigger.rule, now);
          if (trigger.nextAt === null) trigger.status = 'ended';
        }
        changed = true;
        continue;
      }
      trigger.lastFiredAt = now;
      const once = trigger.rule?.kind === 'once';
      if (!once) {
        trigger.nextAt = nextAfterFire(trigger.rule, now);
        if (trigger.nextAt === null) trigger.status = 'ended';
      }
      changed = true;
      await store.save();
      try {
        await startTask(task, 'schedule');
        if (once) {
          trigger.status = 'ended';
          trigger.nextAt = null;
          await store.save();
        }
      } catch (error) {
        trigger.lastSkippedAt = now;
        if (once) trigger.nextAt = now + 60_000;
        await store.save();
        ctx.logger?.warn?.(`[dsh-task-board] scheduled run failed: ${String(error)}`);
      }
    }
    if (changed) await store.save();
  }

  function reconcileTriggers() {
    const now = Date.now();
    let changed = false;
    for (const trigger of state().triggers) {
      if (trigger.status !== 'active') continue;
      if (!Number.isFinite(trigger.nextAt)) {
        trigger.nextAt = computeNext(trigger.rule, now);
        if (trigger.nextAt === null) trigger.status = 'ended';
        changed = true;
        continue;
      }
      if (trigger.nextAt < now - MISSED_GRACE_MS) {
        trigger.lastSkippedAt = now;
        if (trigger.rule?.kind !== 'once') {
          trigger.nextAt = nextAfterFire(trigger.rule, now);
          if (trigger.nextAt === null) trigger.status = 'ended';
        }
        changed = true;
      }
    }
    if (changed) store.save();
  }

  async function reconcileRuns() {
    const active = state().runs.filter((run) => ACTIVE_RUN_STATES.includes(run.state));
    let changed = false;
    for (const run of active) {
      if (run.state === 'starting' && !run.promptedAt) {
        run.state = 'failed';
        run.error = '宿主重启前提示尚未下发';
        run.endedAt = Date.now();
        changed = true;
        continue;
      }
      try {
        const snapshot = await ctx.sessionController.state({ sessionId: run.sessionId }, AbortSignal.timeout(READ_TIMEOUT_MS));
        const pending = Array.isArray(snapshot.pendingInput) ? snapshot.pendingInput : [];
        const queue = Array.isArray(snapshot.queue) ? snapshot.queue : [];
        if (!snapshot.running && pending.length === 0 && queue.length === 0) {
          run.state = 'failed';
          run.error = '宿主重启或执行中断，请重新运行';
          run.endedAt = Date.now();
          changed = true;
        }
      } catch {
        run.state = 'failed';
        run.error = '宿主重启后无法读取该会话';
        run.endedAt = Date.now();
        changed = true;
      }
    }
    if (changed) await store.save();
  }

  let loadFailure = null;
  let retryReady = null;

  async function initialize() {
    await migrateLegacyStateFile(store.file);
    const seedWorkdir = await pickSeedWorkdir();
    await store.load(seedWorkdir);
    const seeded = state().projects.find((project) => project.id === 'prj_default');
    if (seeded && state().tasks.length === 0 && seeded.workdir === defaultWorkdir && seedWorkdir !== defaultWorkdir) {
      seeded.workdir = seedWorkdir;
      await store.save();
    }
    reconcileTriggers();
    try {
      await reconcileRuns();
    } catch {
      /* A session read failure must not make the whole board unusable. */
    }
  }

  function beginInitialize() {
    loadFailure = null;
    return initialize()
      .then(() => {
        if (store.warning.startsWith('看板状态读取失败：')) store.warning = '';
      })
      .catch((error) => {
        loadFailure = error;
        store.warning = `看板状态读取失败：${String(error && error.message ? error.message : error)}`;
      });
  }

  let ready = beginInitialize();

  ctx.effect(() => {
    const tick = setInterval(() => {
      if (loadFailure) return;
      ready.then(() => tickTriggers()).catch(() => {});
    }, TICK_MS);
    const poll = setInterval(() => {
      if (loadFailure) return;
      ready.then(() => pollRuns()).catch(() => {});
    }, POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, 'task-board timers');

  async function dispatch(body) {
    await ready;
    if (loadFailure) {
      if (!retryReady) {
        retryReady = beginInitialize().finally(() => {
          retryReady = null;
        });
      }
      await retryReady;
      if (loadFailure) {
        throw new Error(`看板状态暂时不可读：${String(loadFailure.message || loadFailure)}`);
      }
      ready = Promise.resolve();
    }
    const action = String(body.action || '');
    const current = state();

    if (action === 'bootstrap') return bootstrapValue();

    if (action === 'sessions') {
      const list = await ctx.sessionController.list({}, AbortSignal.timeout(READ_TIMEOUT_MS));
      const items = (list.items || [])
        .filter((item) => typeof item.cwd === 'string' && item.cwd.length > 0)
        .slice(0, 200);
      const titleMap = new Map();
      const sessionQuery = ctx.get('sessionQuery');
      if (sessionQuery && typeof sessionQuery.readTitleSnapshots === 'function') {
        try {
          for (let offset = 0; offset < items.length; offset += 50) {
            const chunk = items.slice(offset, offset + 50);
            const snapshots = await sessionQuery.readTitleSnapshots(chunk.map((item) => item.sessionId));
            for (const row of snapshots || []) {
              if (row?.status === 'fulfilled' && row.value?.title?.title) {
                titleMap.set(row.sessionId, row.value.title.title);
              }
            }
          }
        } catch {
          /* Titles are best effort; the picker still works without them. */
        }
      }
      return {
        items: items.map((item) => {
          const projected = item.projections?.values?.title;
          return {
            id: item.sessionId,
            cwd: item.cwd || '',
            updatedAt: item.updatedAt || 0,
            running: item.running === true,
            blank: item.blank === true,
            title: (typeof projected === 'string' && projected) || titleMap.get(item.sessionId) || '',
          };
        }),
      };
    }

    if (action === 'promptCatalog') {
      const project = body.projectId ? findProject(String(body.projectId)) : null;
      const catalog = { skills: [], commands: [] };
      let catalogSessionId = String(body.sessionId || '');
      if (!catalogSessionId) {
        try {
          const list = await ctx.sessionController.list({}, AbortSignal.timeout(READ_TIMEOUT_MS));
          const items = list.items || [];
          const matched = project
            ? items.find((item) => sessionInProject(item.cwd, project))
            : undefined;
          const chosen = matched || items[0];
          if (chosen) catalogSessionId = chosen.sessionId;
        } catch {
          /* Fall back to the global skill registry below. */
        }
      }

      const sessionCatalog = ctx.get('sessionSkillCatalog');
      if (sessionCatalog && catalogSessionId) {
        try {
          const value = await sessionCatalog.list(
            { sessionId: catalogSessionId },
            AbortSignal.timeout(READ_TIMEOUT_MS),
          );
          catalog.skills = (value.skills || []).map((item) => ({
            name: item.name,
            description: item.description || '',
            whenToUse: item.whenToUse || '',
            source: '',
          }));
        } catch {
          /* Session-scoped catalog is best effort; use the global registry as a fallback. */
        }
      }

      const seenSkills = new Set(catalog.skills.map((item) => item.name));
      const skillsService = ctx.get('skills');
      if (skillsService) {
        try {
          const summaries = await skillsService.list({
            cwd: project && project.workdir ? project.workdir : undefined,
            signal: AbortSignal.timeout(READ_TIMEOUT_MS),
          });
          for (const item of (summaries || [])) {
            if (item.invocation?.userInvocable === false) continue;
            if (seenSkills.has(item.name)) continue;
            seenSkills.add(item.name);
            catalog.skills.push({
              name: item.name,
              description: item.description || '',
              whenToUse: item.whenToUse || '',
              source: item.source || '',
            });
          }
        } catch {
          /* Skill discovery is best effort; commands remain available. */
        }
      }

      const commandsService = ctx.get('commands');
      if (commandsService) {
        let agent;
        if (catalogSessionId) {
          try {
            const resolved = await ctx.sessionController.resolveAgent(catalogSessionId);
            if (resolved && resolved.agent) agent = resolved.agent;
          } catch {
            /* A cold or busy session should not break the description input. */
          }
        }
        if (!agent) {
          const agentsService = ctx.get('agents');
          const live = agentsService && typeof agentsService.list === 'function'
            ? agentsService.list()
            : [];
          agent = live[0];
        }
        if (agent) {
          try {
            const descriptors = await commandsService.list(agent);
            catalog.commands = (descriptors || []).map((item) => ({
              name: item.name,
              description: item.description || '',
              hint: item.input?.hint || '',
            }));
          } catch {
            /* Agent-scoped commands may be unavailable; keep the skill list. */
          }
        }
      }
      return catalog;
    }

    if (action === 'project.create') {
      const name = String(body.name || '').trim();
      if (!name) throw new Error('请填写项目名称');
      const workdir = await ensureProjectWorkdir(body.workdir || defaultWorkdir);
      if (!workdir.ok) throw new Error(workdir.error);
      const key = normalizeKey(body.key || name);
      if (current.projects.some((project) => project.key === key)) {
        throw new Error(`项目 Key ${key} 已存在`);
      }
      const project = makeProject({ name, key, workdir: workdir.workdir });
      current.projects.push(project);
      await store.save();
      return project;
    }

    if (action === 'project.update') {
      const project = findProject(String(body.id || ''));
      if (!project) throw new Error('项目不存在');
      if (typeof body.name === 'string' && body.name.trim()) project.name = body.name.trim();
      if (typeof body.key === 'string') {
        const key = normalizeKey(body.key);
        if (current.projects.some((item) => item.id !== project.id && item.key === key)) {
          throw new Error(`项目 Key ${key} 已存在`);
        }
        project.key = key;
      }
      if (typeof body.workdir === 'string') {
        const workdir = await ensureProjectWorkdir(body.workdir);
        if (!workdir.ok) throw new Error(workdir.error);
        project.workdir = workdir.workdir;
      }
      if (typeof body.agentPreset === 'string') {
        project.agentPreset = body.agentPreset.trim() || undefined;
      }
      await store.save();
      return project;
    }

    if (action === 'project.delete') {
      const project = findProject(String(body.id || ''));
      if (!project) throw new Error('项目不存在');
      const tasks = current.tasks.filter((task) => task.projectId === project.id);
      if (tasks.length > 0 && body.force !== true) {
        throw new Error(`项目下还有 ${tasks.length} 个任务，确认删除请带 force`);
      }
      if (tasks.some((task) => activeRunFor(current.runs, task.id))) {
        throw new Error('项目下还有正在运行的任务，先停止再删除');
      }
      const taskIds = new Set(tasks.map((task) => task.id));
      current.projects = current.projects.filter((item) => item.id !== project.id);
      current.tasks = current.tasks.filter((task) => !taskIds.has(task.id));
      current.runs = current.runs.filter((run) => !taskIds.has(run.taskId));
      current.triggers = current.triggers.filter((trigger) => !taskIds.has(trigger.taskId));
      await store.save();
      return { deleted: true };
    }

    if (action === 'task.create') {
      const project = findProject(String(body.projectId || ''));
      if (!project) throw new Error('项目不存在');
      const title = String(body.title || '').trim();
      if (!title) throw new Error('请填写任务标题');
      if (typeof body.threadSessionId === 'string' && body.threadSessionId) {
        await validateSessionBinding(body.threadSessionId, undefined, project);
      }
      project.seq += 1;
      const task = makeTask({
        key: `${project.key}-${project.seq}`,
        projectId: project.id,
        title,
        description: body.description,
        acceptance: body.acceptance,
        labels: body.labels,
        threadSessionId: typeof body.threadSessionId === 'string' ? body.threadSessionId : undefined,
        sessionMode: body.sessionMode,
      });
      current.tasks.push(task);
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'task.update') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      if (typeof body.title === 'string' && body.title.trim()) task.title = body.title.trim();
      if (typeof body.description === 'string') task.description = body.description;
      if (Array.isArray(body.acceptance)) {
        task.acceptance = body.acceptance.map((item) => String(item).trim()).filter(Boolean);
      }
      if (Array.isArray(body.labels)) {
        task.labels = [...new Set(body.labels.map((item) => String(item).trim()).filter(Boolean))];
      }
      if (typeof body.sessionMode === 'string') {
        task.sessionMode = body.sessionMode === 'existing' ? 'existing' : 'new';
      }
      if (body.threadSessionId === null) task.threadSessionId = undefined;
      else if (typeof body.threadSessionId === 'string' && body.threadSessionId) {
        await validateSessionBinding(body.threadSessionId, task.id, findProject(task.projectId));
        task.threadSessionId = body.threadSessionId;
      }
      if (typeof body.reviewNote === 'string') task.reviewNote = body.reviewNote;
      if (typeof body.mergeRef === 'string') task.mergeRef = body.mergeRef;
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'task.move') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      const status = String(body.status || '');
      if (!['todo', 'doing', 'review', 'accepted', 'merged'].includes(status)) {
        throw new Error('未知的任务状态');
      }
      if ((status === 'review' || status === 'accepted' || status === 'merged')
        && activeRunFor(current.runs, task.id)) {
        throw new Error('该任务还有一轮在运行，先停止或等待它结束');
      }
      if (status === 'accepted') {
        if (!current.settings.splitTerminal) throw new Error('当前终态未拆分，验收动作直接进入验收合入');
        if (task.status !== 'review') throw new Error('只有待验收的任务可以先验收');
      }
      if (status === 'merged' && task.status !== 'review' && task.status !== 'accepted') {
        throw new Error('只有待验收或已验收的任务可以进入验收合入');
      }
      const moved = moveTask(current.tasks, task.id, status, body.beforeId || undefined);
      if (!moved) throw new Error('无法移动任务');
      if (status === 'accepted') moved.acceptedAt = moved.acceptedAt || Date.now();
      if (status === 'merged') {
        moved.acceptedAt = moved.acceptedAt || Date.now();
        moved.mergedAt = moved.mergedAt || Date.now();
      }
      if (status === 'accepted' || status === 'merged') pauseTriggerForTask(moved.id);
      if (typeof body.mergeRef === 'string') moved.mergeRef = body.mergeRef;
      await store.save();
      return summarizeTask(moved, current.runs);
    }

    if (action === 'task.moveProject') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      const project = findProject(String(body.projectId || ''));
      if (!project) throw new Error('目标项目不存在');
      if (project.id === task.projectId) return summarizeTask(task, current.runs);
      if (activeRunFor(current.runs, task.id)) throw new Error('任务还在运行，先停止再移动项目');
      project.seq += 1;
      task.projectId = project.id;
      task.key = `${project.key}-${project.seq}`;
      task.threadSessionId = undefined;
      task.sessionMode = 'new';
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'task.delete') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      if (activeRunFor(current.runs, task.id)) throw new Error('任务正在运行，先停止再删除');
      current.tasks = current.tasks.filter((item) => item.id !== task.id);
      current.runs = current.runs.filter((run) => run.taskId !== task.id);
      current.triggers = current.triggers.filter((trigger) => trigger.taskId !== task.id);
      await store.save();
      return { deleted: true };
    }

    if (action === 'task.start') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      return startTask(task, 'manual', typeof body.sessionId === 'string' ? body.sessionId : undefined);
    }

    if (action === 'task.stop') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      return stopTask(task);
    }

    if (action === 'task.submitReview') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      if (activeRunFor(current.runs, task.id)) throw new Error('运行尚未结束，不能提交验收');
      task.status = 'review';
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'task.accept') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      if (activeRunFor(current.runs, task.id)) throw new Error('运行尚未结束，不能验收');
      if (task.status !== 'review' && task.status !== 'accepted') {
        throw new Error('只有待验收的任务可以验收');
      }
      const now = Date.now();
      task.acceptedAt = now;
      if (current.settings.splitTerminal) {
        task.status = 'accepted';
      } else {
        task.status = 'merged';
        task.mergedAt = now;
      }
      if (typeof body.mergeRef === 'string') task.mergeRef = body.mergeRef;
      pauseTriggerForTask(task.id);
      task.updatedAt = now;
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'task.merge') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      if (!current.settings.splitTerminal) throw new Error('当前终态未拆分，验收即合入');
      if (task.status !== 'accepted') throw new Error('任务还没有验收通过');
      task.status = 'merged';
      task.acceptedAt = task.acceptedAt || Date.now();
      task.mergedAt = Date.now();
      if (typeof body.mergeRef === 'string') task.mergeRef = body.mergeRef;
      pauseTriggerForTask(task.id);
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'task.reopen') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      if (activeRunFor(current.runs, task.id)) throw new Error('运行尚未结束，不能重开');
      task.status = body.to === 'todo' ? 'todo' : 'doing';
      task.acceptedAt = undefined;
      task.mergedAt = undefined;
      if (typeof body.note === 'string') task.reviewNote = body.note;
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'task.setSession') {
      const task = findTask(String(body.id || ''));
      if (!task) throw new Error('任务不存在');
      if (body.sessionId === null || body.sessionId === '') {
        task.threadSessionId = undefined;
        task.sessionMode = 'new';
      } else {
        const sessionId = String(body.sessionId);
        await validateSessionBinding(sessionId, task.id, findProject(task.projectId));
        task.threadSessionId = sessionId;
        task.sessionMode = 'existing';
      }
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'subtask.create') {
      const task = findTask(String(body.taskId || ''));
      if (!task) throw new Error('任务不存在');
      const title = String(body.title || '').trim();
      if (!title) throw new Error('请填写子任务标题');
      if (body.projectId && !findProject(String(body.projectId))) throw new Error('子任务项目不存在');
      const order = (task.subtasks || []).reduce((max, item) => Math.max(max, item.order || 0), 0) + 1000;
      const subtask = makeSubtask({
        title,
        description: body.description,
        order,
        projectId: body.projectId ? String(body.projectId) : undefined,
      });
      task.subtasks = task.subtasks || [];
      task.subtasks.push(subtask);
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'subtask.update') {
      const task = findTask(String(body.taskId || ''));
      if (!task) throw new Error('任务不存在');
      const subtask = findSubtask(task, String(body.subtaskId || ''));
      if (!subtask) throw new Error('子任务不存在');
      if (typeof body.title === 'string' && body.title.trim()) subtask.title = body.title.trim();
      if (typeof body.description === 'string') subtask.description = body.description;
      if (typeof body.includeParentContext === 'boolean') {
        subtask.includeParentContext = body.includeParentContext;
      }
      if (typeof body.includeSiblingContext === 'boolean') {
        subtask.includeSiblingContext = body.includeSiblingContext;
      }
      if (body.projectId === null || body.projectId === '') {
        subtask.projectId = undefined;
      } else if (typeof body.projectId === 'string' && body.projectId) {
        if (!findProject(body.projectId)) throw new Error('子任务项目不存在');
        if (activeRunForSubtask(task.id, subtask.id)) throw new Error('子任务正在运行，先停止再切换项目');
        subtask.projectId = body.projectId;
      }
      if (typeof body.status === 'string') {
        if (!['todo', 'doing', 'done'].includes(body.status)) throw new Error('未知的子任务状态');
        subtask.status = body.status;
      }
      if (Number.isFinite(body.order)) subtask.order = body.order;
      subtask.updatedAt = Date.now();
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'subtask.delete') {
      const task = findTask(String(body.taskId || ''));
      if (!task) throw new Error('任务不存在');
      const subtask = findSubtask(task, String(body.subtaskId || ''));
      if (!subtask) throw new Error('子任务不存在');
      if (activeRunForSubtask(task.id, subtask.id)) throw new Error('子任务正在运行，先停止再删除');
      task.subtasks = (task.subtasks || []).filter((item) => item.id !== subtask.id);
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'subtask.linkSession') {
      const task = findTask(String(body.taskId || ''));
      if (!task) throw new Error('任务不存在');
      const subtask = findSubtask(task, String(body.subtaskId || ''));
      if (!subtask) throw new Error('子任务不存在');
      const sessionId = String(body.sessionId || '');
      if (!sessionId) throw new Error('请选择要关联的会话');
      if (subtask.sessionIds[0] === sessionId) return summarizeTask(task, current.runs);
      if (subtask.sessionIds[0]) {
        throw new Error('该子任务已经绑定了一个会话，请先解除关联再更换');
      }
      const project = findProject(subtask.projectId || task.projectId);
      await validateSessionExists(sessionId);
      if (project) await validateSessionProject(sessionId, project);
      subtask.sessionIds = [sessionId];
      subtask.updatedAt = Date.now();
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'subtask.unlinkSession') {
      const task = findTask(String(body.taskId || ''));
      if (!task) throw new Error('任务不存在');
      const subtask = findSubtask(task, String(body.subtaskId || ''));
      if (!subtask) throw new Error('子任务不存在');
      const sessionId = String(body.sessionId || '');
      const active = activeRunForSubtask(task.id, subtask.id);
      if (active && active.sessionId === sessionId) {
        throw new Error('该子任务正在这条会话里运行，先停止再解除关联');
      }
      subtask.sessionIds = subtask.sessionIds.filter((id) => id !== sessionId);
      subtask.updatedAt = Date.now();
      task.updatedAt = Date.now();
      await store.save();
      return summarizeTask(task, current.runs);
    }

    if (action === 'subtask.run') {
      const task = findTask(String(body.taskId || ''));
      if (!task) throw new Error('任务不存在');
      const subtask = findSubtask(task, String(body.subtaskId || ''));
      if (!subtask) throw new Error('子任务不存在');
      const project = findProject(subtask.projectId || task.projectId);
      if (!project) throw new Error('任务所属项目不存在');
      if (['review', 'accepted', 'merged'].includes(task.status)) {
        throw new Error('任务已经在验收流程中，请先退回再运行');
      }
      if (activeRunForSubtask(task.id, subtask.id)) throw new Error('该子任务已有正在执行的一轮');

      let sessionId = String(body.sessionId || '');
      const boundSessionId = subtask.sessionIds[0] || '';
      if (boundSessionId) {
        if (body.createNew) throw new Error('该子任务已经绑定会话，请先解除关联再新建');
        if (sessionId && sessionId !== boundSessionId) {
          throw new Error('该子任务已经绑定会话，请先解除关联再更换');
        }
        sessionId = boundSessionId;
      } else if (!body.createNew && !sessionId) {
        sessionId = '';
      }
      if (!sessionId) {
        const created = await ctx.sessionController.create({
          cwd: project.workdir || undefined,
          agentPreset: project.agentPreset || undefined,
        });
        sessionId = created.sessionId;
      } else {
        await validateSessionExists(sessionId);
        await validateSessionProject(sessionId, project);
      }
      if (!boundSessionId) {
        subtask.sessionIds = [sessionId];
        subtask.updatedAt = Date.now();
        await store.save();
      }
      return startSubtaskRun(task, subtask, project, sessionId);
    }

    if (action === 'subtask.stop') {
      const task = findTask(String(body.taskId || ''));
      if (!task) throw new Error('任务不存在');
      const subtask = findSubtask(task, String(body.subtaskId || ''));
      if (!subtask) throw new Error('子任务不存在');
      return stopSubtask(task, subtask);
    }

    if (action === 'trigger.save') {
      const task = findTask(String(body.taskId || ''));
      if (!task) throw new Error('任务不存在');
      if (task.status === 'merged' || task.status === 'accepted') {
        throw new Error('任务已经验收，不能设置自动运行');
      }
      const validated = validateRule(body.rule);
      if (!validated.ok) throw new Error(validated.error);
      let trigger = triggerForTask(task.id);
      if (trigger) {
        trigger.rule = validated.rule;
        trigger.status = 'active';
        trigger.nextAt = computeNext(validated.rule, Date.now());
        trigger.lastSkippedAt = undefined;
      } else {
        trigger = makeTrigger({ taskId: task.id, rule: validated.rule });
        current.triggers.push(trigger);
      }
      await store.save();
      return trigger;
    }

    if (action === 'trigger.pause' || action === 'trigger.resume' || action === 'trigger.delete') {
      const trigger = findTrigger(String(body.id || ''));
      if (!trigger) throw new Error('触发规则不存在');
      if (action === 'trigger.delete') {
        current.triggers = current.triggers.filter((item) => item.id !== trigger.id);
        await store.save();
        return { deleted: true };
      }
      if (action === 'trigger.pause') {
        trigger.status = 'paused';
      } else {
        const next = computeNext(trigger.rule, Date.now());
        if (next === null || (trigger.rule?.kind === 'once' && next <= Date.now() - 60_000)) {
          trigger.status = 'ended';
          trigger.nextAt = null;
          await store.save();
          throw new Error('这条规则已经没有下一次触发时间，请重新设置');
        }
        trigger.status = 'active';
        trigger.nextAt = next;
      }
      await store.save();
      return trigger;
    }

    if (action === 'trigger.runNow') {
      const trigger = findTrigger(String(body.id || ''));
      if (!trigger) throw new Error('触发规则不存在');
      const task = findTask(trigger.taskId);
      if (!task) throw new Error('任务不存在');
      return startTask(task, 'schedule');
    }

    if (action === 'settings.update') {
      if (typeof body.splitTerminal === 'boolean') {
        current.settings.splitTerminal = body.splitTerminal;
        if (!body.splitTerminal) {
          for (const task of current.tasks) {
            if (task.status === 'accepted') {
              task.status = 'merged';
              task.acceptedAt = task.acceptedAt || Date.now();
              task.mergedAt = task.mergedAt || Date.now();
            }
          }
        }
      }
      await store.save();
      return current.settings;
    }

    throw new Error(`unknown action '${action}'`);
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/api-task-board',
    handler: async (req, res) => {
      try {
        const body = await readJsonBody(req);
        const value = await dispatch(body);
        sendJson(res, 200, { ok: true, value, at: Date.now() });
      } catch (error) {
        sendJson(res, 400, {
          ok: false,
          error: String(error && error.message ? error.message : error),
        });
      }
    },
  }), 'webserver /api-task-board');
}
