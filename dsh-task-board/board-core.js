// Pure board logic shared by the Host half and its unit tests. No Cordis or
// filesystem imports live here so the rules stay testable in isolation.

export const STATUSES = ['todo', 'doing', 'review', 'accepted', 'merged'];
export const SUBTASK_STATUSES = ['todo', 'doing', 'done'];
export const ACTIVE_RUN_STATES = ['starting', 'running', 'waiting'];
export const RUN_STATES = ['starting', 'running', 'waiting', 'completed', 'failed', 'stopped'];

export const STATUS_LABELS = {
  todo: '待办',
  doing: '进行中',
  review: '已完成（待验收）',
  accepted: '已验收',
  merged: '验收合入',
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function createId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyState(defaultWorkdir = '') {
  return {
    version: 1,
    settings: { splitTerminal: false },
    projects: [],
    tasks: [],
    runs: [],
    triggers: [],
    seeded: false,
    defaultWorkdir,
  };
}

export function makeProject(input = {}) {
  const key = normalizeKey(input.key || 'TASK');
  return {
    id: input.id || createId('prj'),
    key,
    name: String(input.name || '未命名项目').trim() || '未命名项目',
    workdir: String(input.workdir || '').trim(),
    agentPreset: typeof input.agentPreset === 'string' && input.agentPreset.trim()
      ? input.agentPreset.trim()
      : undefined,
    seq: Number.isInteger(input.seq) && input.seq >= 0 ? input.seq : 0,
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : Date.now(),
  };
}

export function normalizeKey(value) {
  const cleaned = String(value || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12);
  return cleaned || 'TASK';
}

export function makeTask(input = {}) {
  const now = Date.now();
  const subtasks = asArray(input.subtasks)
    .filter((item) => item && typeof item === 'object')
    .map((item) => makeSubtask(item));
  return {
    id: input.id || createId('tsk'),
    key: String(input.key || ''),
    projectId: String(input.projectId || ''),
    title: String(input.title || '未命名任务').trim() || '未命名任务',
    description: String(input.description || ''),
    acceptance: Array.isArray(input.acceptance)
      ? input.acceptance.map((item) => String(item).trim()).filter(Boolean).slice(0, 50)
      : [],
    labels: Array.isArray(input.labels)
      ? [...new Set(input.labels.map((item) => String(item).trim()).filter(Boolean))].slice(0, 12)
      : [],
    status: STATUSES.includes(input.status) ? input.status : 'todo',
    rank: Number.isFinite(input.rank) ? input.rank : now,
    threadSessionId: typeof input.threadSessionId === 'string' && input.threadSessionId
      ? input.threadSessionId
      : undefined,
    sessionMode: input.sessionMode === 'existing' ? 'existing' : 'new',
    subtasks,
    reviewNote: typeof input.reviewNote === 'string' ? input.reviewNote : '',
    mergeRef: typeof input.mergeRef === 'string' ? input.mergeRef : '',
    acceptedAt: Number.isFinite(input.acceptedAt) ? input.acceptedAt : undefined,
    mergedAt: Number.isFinite(input.mergedAt) ? input.mergedAt : undefined,
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now,
    updatedAt: Number.isFinite(input.updatedAt) ? input.updatedAt : now,
  };
}

export function makeSubtask(input = {}) {
  const now = Date.now();
  return {
    id: input.id || createId('sub'),
    title: String(input.title || '未命名子任务').trim() || '未命名子任务',
    description: typeof input.description === 'string' ? input.description : '',
    status: SUBTASK_STATUSES.includes(input.status) ? input.status : 'todo',
    order: Number.isFinite(input.order) ? input.order : now,
    projectId: typeof input.projectId === 'string' && input.projectId ? input.projectId : undefined,
    includeParentContext: input.includeParentContext === true,
    includeSiblingContext: input.includeSiblingContext === true,
    sessionIds: [...new Set(asArray(input.sessionIds)
      .map((id) => String(id || '').trim())
      .filter(Boolean))].slice(0, 1),
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now,
    updatedAt: Number.isFinite(input.updatedAt) ? input.updatedAt : now,
  };
}

export function makeRun(input = {}) {
  return {
    id: input.id || createId('run'),
    taskId: String(input.taskId || ''),
    sessionId: String(input.sessionId || ''),
    trigger: input.trigger === 'schedule' ? 'schedule' : 'manual',
    state: RUN_STATES.includes(input.state) ? input.state : 'starting',
    startedAt: Number.isFinite(input.startedAt) ? input.startedAt : Date.now(),
    promptedAt: Number.isFinite(input.promptedAt) ? input.promptedAt : undefined,
    endedAt: Number.isFinite(input.endedAt) ? input.endedAt : undefined,
    sawRunning: input.sawRunning === true,
    subtaskId: typeof input.subtaskId === 'string' && input.subtaskId ? input.subtaskId : undefined,
    subtaskTitle: typeof input.subtaskTitle === 'string' && input.subtaskTitle
      ? input.subtaskTitle
      : undefined,
    error: typeof input.error === 'string' ? input.error : undefined,
  };
}

export function makeTrigger(input = {}) {
  const rule = input.rule || { kind: 'daily', time: '09:00' };
  return {
    id: input.id || createId('trg'),
    taskId: String(input.taskId || ''),
    rule,
    status: ['active', 'paused', 'ended'].includes(input.status) ? input.status : 'active',
    nextAt: Number.isFinite(input.nextAt) ? input.nextAt : computeNext(rule, Date.now()),
    lastFiredAt: Number.isFinite(input.lastFiredAt) ? input.lastFiredAt : undefined,
    lastSkippedAt: Number.isFinite(input.lastSkippedAt) ? input.lastSkippedAt : undefined,
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : Date.now(),
  };
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

export function normalizeState(raw, options = {}) {
  const defaultWorkdir = typeof options.defaultWorkdir === 'string' ? options.defaultWorkdir : '';
  const source = raw && typeof raw === 'object' ? raw : {};
  const state = emptyState(defaultWorkdir);
  state.settings.splitTerminal = source.settings?.splitTerminal === true;
  state.seeded = source.seeded === true;

  state.projects = asArray(source.projects)
    .filter((item) => item && typeof item === 'object')
    .map((item) => makeProject(item));

  if (state.projects.length === 0 && defaultWorkdir && source.seeded !== true) {
    state.projects.push(makeProject({
      id: 'prj_default',
      key: 'DSH',
      name: '默认项目',
      workdir: defaultWorkdir,
    }));
    state.seeded = true;
  }

  const projectIds = new Set(state.projects.map((project) => project.id));
  state.tasks = asArray(source.tasks)
    .filter((item) => item && typeof item === 'object' && projectIds.has(String(item.projectId)))
    .map((item) => makeTask(item));
  for (const task of state.tasks) {
    for (const subtask of task.subtasks) {
      if (subtask.projectId && !projectIds.has(subtask.projectId)) subtask.projectId = undefined;
    }
  }

  if (state.settings.splitTerminal === false) {
    for (const task of state.tasks) {
      if (task.status === 'accepted') {
        task.status = 'merged';
        task.mergedAt = task.mergedAt || Date.now();
      }
    }
  }

  const taskIds = new Set(state.tasks.map((task) => task.id));
  state.runs = asArray(source.runs)
    .filter((item) => item && typeof item === 'object' && taskIds.has(String(item.taskId)))
    .map((item) => makeRun(item))
    .slice(-400);

  state.triggers = asArray(source.triggers)
    .filter((item) => item && typeof item === 'object' && taskIds.has(String(item.taskId)))
    .map((item) => makeTrigger(item));

  return state;
}

export function orderedTasks(tasks, projectId, status) {
  return tasks
    .filter((task) => task.projectId === projectId && task.status === status)
    .sort((left, right) => (left.rank - right.rank) || (left.createdAt - right.createdAt));
}

// Move a task into a status, optionally before a sibling. Ranks are re-spaced
// so the persisted order stays stable without fractional bookkeeping.
export function moveTask(tasks, id, status, beforeId) {
  const moving = tasks.find((task) => task.id === id);
  if (!moving) return null;
  if (!STATUSES.includes(status)) return null;

  moving.status = status;
  moving.updatedAt = Date.now();

  if (status !== 'merged' && status !== 'accepted') {
    moving.mergedAt = undefined;
    moving.acceptedAt = undefined;
  }

  const siblings = tasks
    .filter((task) => task.projectId === moving.projectId && task.status === status && task.id !== id)
    .sort((left, right) => (left.rank - right.rank) || (left.createdAt - right.createdAt));

  let index = siblings.findIndex((task) => task.id === beforeId);
  if (index < 0) index = siblings.length;
  siblings.splice(index, 0, moving);
  siblings.forEach((task, position) => {
    task.rank = (position + 1) * 1000;
  });
  return moving;
}

export function activeRunFor(runs, taskId) {
  let found;
  for (const run of runs) {
    if (run.taskId !== taskId) continue;
    if (!ACTIVE_RUN_STATES.includes(run.state)) continue;
    if (!found || run.startedAt > found.startedAt) found = run;
  }
  return found;
}

export function latestRunFor(runs, taskId) {
  let found;
  for (const run of runs) {
    if (run.taskId !== taskId) continue;
    if (!found || run.startedAt > found.startedAt) found = run;
  }
  return found;
}

export function validateRule(input) {
  if (!input || typeof input !== 'object') return { ok: false, error: '规则为空' };
  const kind = input.kind;
  if (kind === 'once') {
    const at = typeof input.at === 'number' ? input.at : Date.parse(String(input.at || ''));
    if (!Number.isFinite(at)) return { ok: false, error: '请选择有效的执行时间' };
    if (at < Date.now() - 60_000) return { ok: false, error: '执行时间已经过去' };
    return { ok: true, rule: { kind: 'once', at: new Date(at).toISOString() } };
  }
  if (kind === 'daily') {
    const match = TIME_RE.exec(String(input.time || ''));
    if (!match) return { ok: false, error: '时间格式应为 HH:MM' };
    return { ok: true, rule: { kind: 'daily', time: `${match[1]}:${match[2]}` } };
  }
  if (kind === 'weekly') {
    const match = TIME_RE.exec(String(input.time || ''));
    if (!match) return { ok: false, error: '时间格式应为 HH:MM' };
    const weekdays = asArray(input.weekdays)
      .map((day) => Number(day))
      .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
    if (weekdays.length === 0) return { ok: false, error: '至少选择一个星期' };
    return {
      ok: true,
      rule: {
        kind: 'weekly',
        time: `${match[1]}:${match[2]}`,
        weekdays: [...new Set(weekdays)].sort((left, right) => left - right),
      },
    };
  }
  if (kind === 'every') {
    const minutes = Number(input.minutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10_080) {
      return { ok: false, error: '间隔需在 1 分钟到 7 天之间' };
    }
    return { ok: true, rule: { kind: 'every', minutes: Math.round(minutes) } };
  }
  return { ok: false, error: '不支持的触发方式' };
}

function minutesOf(time) {
  const match = TIME_RE.exec(String(time || ''));
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function atLocal(baseMs, hour, minute, dayOffset = 0) {
  const date = new Date(baseMs);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
}

export function computeNext(rule, fromMs = Date.now()) {
  const from = Number.isFinite(fromMs) ? fromMs : Date.now();
  if (!rule || typeof rule !== 'object') return null;
  if (rule.kind === 'once') {
    const at = Date.parse(String(rule.at || ''));
    return Number.isFinite(at) ? at : null;
  }
  if (rule.kind === 'every') {
    const minutes = Number(rule.minutes);
    if (!Number.isFinite(minutes) || minutes < 1) return null;
    return from + Math.round(minutes) * 60_000;
  }
  if (rule.kind === 'daily' || rule.kind === 'weekly') {
    const total = minutesOf(rule.time);
    if (total === null) return null;
    const hour = Math.floor(total / 60);
    const minute = total % 60;
    if (rule.kind === 'daily') {
      const today = atLocal(from, hour, minute);
      return today > from ? today : atLocal(from, hour, minute, 1);
    }
    const weekdays = new Set(asArray(rule.weekdays).map((day) => Number(day)));
    if (weekdays.size === 0) return null;
    for (let offset = 0; offset <= 7; offset += 1) {
      const candidate = atLocal(from, hour, minute, offset);
      const day = new Date(candidate).getDay();
      if (candidate > from && weekdays.has(day)) return candidate;
    }
    return null;
  }
  return null;
}

// After a trigger fires, compute its next occurrence. A one-shot task ends.
export function nextAfterFire(rule, nowMs = Date.now()) {
  if (!rule || rule.kind === 'once') return null;
  return computeNext(rule, nowMs);
}

export function isTriggerDue(trigger, nowMs = Date.now()) {
  return trigger
    && trigger.status === 'active'
    && Number.isFinite(trigger.nextAt)
    && trigger.nextAt <= nowMs;
}

export function describeRule(rule) {
  if (!rule || typeof rule !== 'object') return '未设置';
  if (rule.kind === 'once') {
    const at = Date.parse(String(rule.at || ''));
    return Number.isFinite(at) ? `一次 · ${new Date(at).toLocaleString()}` : '一次';
  }
  if (rule.kind === 'daily') return `每天 ${rule.time}`;
  if (rule.kind === 'weekly') {
    const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return `${asArray(rule.weekdays).map((day) => names[day] || '').filter(Boolean).join('、')} ${rule.time}`;
  }
  if (rule.kind === 'every') return `每 ${rule.minutes} 分钟`;
  return '未设置';
}

function excerpt(value, maximum = 200) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > maximum ? `${text.slice(0, maximum)}…` : text;
}

export function taskPrompt(task, project, subtask, options = {}) {
  const taskDescription = options.taskDescription !== undefined
    ? options.taskDescription
    : task.description;
  const includeParentContext = !subtask || subtask.includeParentContext === true;
  const lines = [
    `【任务看板】${task.key} ${task.title}`,
    `项目：${project?.name || '未命名项目'}${project?.workdir ? `（工作目录：${project.workdir}）` : ''}`,
  ];
  if (includeParentContext && task.labels?.length) lines.push(`标签：${task.labels.join('、')}`);
  if (includeParentContext && taskDescription && taskDescription.trim()) {
    lines.push('', '任务描述：', taskDescription.trim());
  }
  if (includeParentContext && task.acceptance?.length) {
    lines.push('', '验收标准：');
    for (const item of task.acceptance) lines.push(`- ${item}`);
  }
  if (task.subtasks?.length && (!subtask || subtask.includeSiblingContext === true)) {
    lines.push('', '子任务：');
    let describedSiblings = 0;
    for (const item of task.subtasks) {
      const mark = item.status === 'done' ? '✓' : item.status === 'doing' ? '▶' : '·';
      const current = Boolean(subtask && item.id === subtask.id);
      let line = `- ${mark} ${item.title}${current ? '（当前）' : ''}`;
      if (!current
        && subtask
        && subtask.includeSiblingContext === true
        && item.description
        && item.description.trim()
        && describedSiblings < 8) {
        line += `：${excerpt(item.description)}`;
        describedSiblings += 1;
      }
      lines.push(line);
    }
  }
  if (subtask) {
    lines.push('', '当前子任务：', subtask.title);
    const subtaskDescription = options.subtaskDescription !== undefined
      ? options.subtaskDescription
      : subtask.description;
    if (subtaskDescription?.trim()) lines.push(subtaskDescription.trim());
  }
  if (includeParentContext && task.reviewNote && task.reviewNote.trim()) {
    lines.push('', '上一轮验收意见：', task.reviewNote.trim());
  }
  lines.push(
    '',
    '执行要求：',
    '1. 在当前项目工作目录内完成任务，遵守项目内的说明与约束。',
    '2. 完成后简要总结改动、验证方式和遗留问题，等待人工验收。',
    '3. 不要自行合并代码或宣布验收通过；验收由人在任务看板完成。',
  );
  return lines.join('\n');
}

export function capRuns(runs, limit = 400) {
  if (runs.length <= limit) return runs;
  return runs.slice(-limit);
}
