// Client half of dsh-task-board: a Jira-style project board in the main
// panel, with a sidebar entry, drag & drop columns, a task drawer, session
// binding, acceptance flow and a schedule editor.
window.__ModuleLoader__.load({
  id: 'dsh-task-board',
  factory(require) {
    const React = require('react');
    const { useState, useEffect, useMemo, useCallback, useRef } = React;
    const h = React.createElement;

    const API = '/api-task-board';
    const PANEL_ID = 'task-board';
    const PROJECT_KEY = 'dsh-task-board.project.v1';
    const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const RUN_LABELS = {
      starting: '启动中',
      running: '运行中',
      waiting: '等待授权',
      completed: '本轮结束',
      stopped: '已停止',
      failed: '失败',
    };
    const ACTIVE_RUN_STATES = ['starting', 'running', 'waiting'];
    const SUBTASK_LABELS = { todo: '待办', doing: '进行中', done: '已完成' };

    function loadLocal(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    }

    function saveLocal(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* ignore */
      }
    }

    async function post(action, payload = {}) {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        throw new Error(data.error || `请求失败（HTTP ${response.status}）`);
      }
      return data.value;
    }

    const promptCatalogCache = new Map();

    async function loadPromptCatalog(projectId, sessionId) {
      const key = `catalog-v2::${projectId || ''}::${sessionId || ''}`;
      if (promptCatalogCache.has(key)) return promptCatalogCache.get(key);
      const loading = post('promptCatalog', {
        projectId: projectId || undefined,
        sessionId: sessionId || undefined,
      }).then((value) => ({
        skills: Array.isArray(value?.skills) ? value.skills : [],
        commands: Array.isArray(value?.commands) ? value.commands : [],
      })).catch((error) => {
        promptCatalogCache.delete(key);
        throw error;
      });
      promptCatalogCache.set(key, loading);
      return loading;
    }

    function pad(value) {
      return String(value).padStart(2, '0');
    }

    function fmtDateTime(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return '—';
      const date = new Date(ms);
      const now = new Date();
      const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
      if (date.toDateString() === now.toDateString()) return `今天 ${time}`;
      const dateText = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      if (date.getFullYear() === now.getFullYear()) return `${dateText} ${time}`;
      return `${date.getFullYear()}-${dateText} ${time}`;
    }

    function fmtNext(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return '—';
      const delta = ms - Date.now();
      if (delta <= 0) return '即将触发';
      if (delta < 3600_000) return `${Math.max(1, Math.round(delta / 60_000))} 分钟后`;
      if (delta < 86_400_000) return `${Math.round(delta / 3600_000)} 小时后`;
      return fmtDateTime(ms);
    }

    function fmtDuration(start, end) {
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
      const seconds = Math.round((end - start) / 1000);
      if (seconds < 60) return `${seconds} 秒`;
      return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
    }

    function basename(value) {
      const text = typeof value === 'string' ? value : '';
      return text.split('/').filter(Boolean).pop() || text;
    }

    function shortId(id) {
      const text = String(id || '');
      return text.length > 12 ? `${text.slice(0, 8)}…${text.slice(-3)}` : text;
    }

    function sessionName(item) {
      const title = item && typeof item.title === 'string' ? item.title.trim() : '';
      return title || basename(item && item.cwd) || '未命名会话';
    }

    function sessionsForProject(sessions, project) {
      const workdir = project && typeof project.workdir === 'string'
        ? project.workdir.replace(/[\\/]+$/, '')
        : '';
      if (!workdir) return sessions;
      return sessions.filter((item) => {
        const cwd = String(item.cwd || '').replace(/[\\/]+$/, '');
        return cwd === workdir || cwd.startsWith(`${workdir}/`) || cwd.startsWith(`${workdir}\\`);
      });
    }

    function describeRule(rule) {
      if (!rule || typeof rule !== 'object') return '未设置';
      if (rule.kind === 'once') {
        const at = Date.parse(String(rule.at || ''));
        return Number.isFinite(at) ? `一次 · ${fmtDateTime(at)}` : '一次';
      }
      if (rule.kind === 'daily') return `每天 ${rule.time}`;
      if (rule.kind === 'weekly') {
        const days = Array.isArray(rule.weekdays)
          ? rule.weekdays.map((day) => WEEKDAYS[day] || '').filter(Boolean).join('、')
          : '';
        return `${days || '每周'} ${rule.time}`;
      }
      if (rule.kind === 'every') return `每 ${rule.minutes} 分钟`;
      return '未设置';
    }

    function toLocalInput(ms) {
      const date = new Date(Number.isFinite(ms) ? ms : Date.now() + 3600_000);
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    function columnsFor(settings) {
      const columns = [
        { id: 'todo', label: '待办', hint: '未开始' },
        { id: 'doing', label: '进行中', hint: '执行中 / 等待开始' },
        { id: 'review', label: '已完成（待验收）', hint: '本轮结束，等待人工验收' },
      ];
      if (settings?.splitTerminal) {
        columns.push({ id: 'accepted', label: '已验收', hint: '验收通过，等待合入' });
      }
      columns.push({ id: 'merged', label: '验收合入', hint: '终态' });
      return columns;
    }

    function useBoard() {
      const [data, setData] = useState(null);
      const [error, setError] = useState(null);
      const [loading, setLoading] = useState(true);
      const alive = useRef(true);

      const refresh = useCallback(async (quiet) => {
        try {
          const value = await post('bootstrap');
          if (!alive.current) return;
          setData(value);
          setError(null);
        } catch (cause) {
          if (alive.current && !quiet) setError(String(cause && cause.message ? cause.message : cause));
        } finally {
          if (alive.current) setLoading(false);
        }
      }, []);

      useEffect(() => {
        alive.current = true;
        refresh(false);
        const timer = setInterval(() => {
          if (!document.hidden) refresh(true);
        }, 2500);
        return () => {
          alive.current = false;
          clearInterval(timer);
        };
      }, [refresh]);

      return { data, error, loading, refresh };
    }

    function useSessions(active) {
      const [items, setItems] = useState([]);
      useEffect(() => {
        if (!active) return undefined;
        let alive = true;
        post('sessions').then((value) => {
          if (alive) setItems(Array.isArray(value.items) ? value.items.slice(0, 200) : []);
        }).catch(() => {});
        return () => {
          alive = false;
        };
      }, [active]);
      return items;
    }

    // ---------- small visuals ----------

    function BoardIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('rect', { x: 3, y: 4, width: 5, height: 16, rx: 1.4 }),
        h('rect', { x: 10, y: 4, width: 5, height: 10, rx: 1.4 }),
        h('rect', { x: 17, y: 4, width: 4, height: 13, rx: 1.4 }));
    }

    function PlusIcon({ size = 14 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M12 5v14M5 12h14' }));
    }

    function PlayIcon({ size = 12 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true,
      }, h('path', { d: 'M8 5.5v13l11-6.5-11-6.5Z' }));
    }

    function StopIcon({ size = 12 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true,
      }, h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }));
    }

    function GearIcon({ size = 15 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('circle', { cx: 12, cy: 12, r: 3 }),
        h('path', { d: 'M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.7a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.7h4l.4-2.7a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z' }));
    }

    function CloseIcon({ size = 15 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true,
      }, h('path', { d: 'm6 6 12 12M18 6 6 18' }));
    }

    function ClockIcon({ size = 12 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true,
      }, h('circle', { cx: 12, cy: 12, r: 8.5 }), h('path', { d: 'M12 7.5V12l3 2' }));
    }

    function ChatIcon({ size = 12 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      }, h('path', { d: 'M20 12a7.5 7.5 0 0 1-10.9 6.7L4 20l1.4-4.6A7.5 7.5 0 1 1 20 12Z' }));
    }

    function StatusDot({ status }) {
      return h('span', { className: `tb-dot tb-dot-${status}` });
    }

    function ColumnGlyph({ status, size = 13 }) {
      const props = {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      };
      if (status === 'doing') return h('svg', props, h('path', { d: 'M9 6.5v11l8-5.5-8-5.5Z' }));
      if (status === 'review') {
        return h('svg', props,
          h('path', { d: 'M2.8 12s3.4-5.5 9.2-5.5S21.2 12 21.2 12s-3.4 5.5-9.2 5.5S2.8 12 2.8 12Z' }),
          h('circle', { cx: 12, cy: 12, r: 2.6 }));
      }
      if (status === 'accepted') return h('svg', props, h('path', { d: 'm5 12.5 4.4 4.4L19 6.8' }));
      if (status === 'merged') {
        return h('svg', props,
          h('path', { d: 'm3.5 12.5 3.8 3.8L15 8.3' }),
          h('path', { d: 'm11 15.5 1.6 1.6L21 8.3' }));
      }
      return h('svg', props, h('circle', { cx: 12, cy: 12, r: 7.2 }));
    }

    function RunBadge({ run }) {
      if (!run) return null;
      const cls = run.state === 'failed' ? 'tb-badge tb-badge-danger'
        : run.state === 'waiting' ? 'tb-badge tb-badge-warn'
          : run.state === 'running' || run.state === 'starting' ? 'tb-badge tb-badge-live'
            : run.state === 'completed' ? 'tb-badge tb-badge-ok'
              : 'tb-badge';
      return h('span', { className: cls, title: run.error || '' },
        (run.state === 'running' || run.state === 'starting') ? h('span', { className: 'tb-pulse' }) : null,
        RUN_LABELS[run.state] || run.state);
    }

    function TriggerBadge({ trigger }) {
      if (!trigger) return null;
      const paused = trigger.status === 'paused';
      const ended = trigger.status === 'ended';
      return h('span', {
        className: `tb-badge ${paused ? 'tb-badge-warn' : ended ? '' : 'tb-badge-quiet'}`,
        title: `${describeRule(trigger.rule)}${paused ? '（已暂停）' : ended ? '（已结束）' : ''}`,
      }, h(ClockIcon, { size: 10 }), paused ? '已暂停' : ended ? '已结束' : fmtNext(trigger.nextAt));
    }

    function Modal({ title, subtitle, onClose, children, width }) {
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [onClose]);
      return h('div', { className: 'tb-modal-backdrop', onMouseDown: (event) => { if (event.target === event.currentTarget) onClose(); } },
        h('div', { className: 'tb-modal', style: width ? { width } : undefined, role: 'dialog', 'aria-modal': 'true' },
          h('div', { className: 'tb-modal-head' },
            h('div', null,
              h('h2', { className: 'tb-modal-title' }, title),
              subtitle ? h('div', { className: 'tb-modal-sub' }, subtitle) : null),
            h('button', { className: 'tb-icon-btn', onClick: onClose, 'aria-label': '关闭' }, h(CloseIcon))),
          h('div', { className: 'tb-modal-body' }, children)));
    }

    function Field({ label, hint, children }) {
      return h('label', { className: 'tb-field' },
        h('span', { className: 'tb-field-label' }, label),
        children,
        hint ? h('span', { className: 'tb-field-hint' }, hint) : null);
    }

    function SessionPicker({
      sessions, value, onChange, placeholder = '选择会话…',
      includeAuto = false, autoLabel = '自动新建线程会话', disabled = false,
    }) {
      const [open, setOpen] = useState(false);
      const [query, setQuery] = useState('');
      const selected = sessions.find((item) => item.id === value);
      const tokens = query.trim().toLowerCase().split(/[\s,，]+/).filter(Boolean);
      const filtered = sessions.filter((item) => {
        const haystack = `${item.title || ''} ${item.cwd || ''} ${item.id || ''}`.toLowerCase();
        return tokens.every((token) => haystack.includes(token));
      }).slice(0, 40);

      const autoItem = includeAuto
        ? h('button', {
          type: 'button',
          className: `tb-picker-item${value ? '' : ' tb-picker-item-on'}`,
          onClick: () => {
            onChange('');
            setOpen(false);
            setQuery('');
          },
        },
          h('span', { className: 'tb-picker-item-title' }, autoLabel),
          h('span', { className: 'tb-picker-item-meta' }, '按项目工作目录创建'))
        : null;

      const items = filtered.map((item) => h('button', {
        type: 'button',
        key: item.id,
        className: `tb-picker-item${item.id === value ? ' tb-picker-item-on' : ''}`,
        onClick: () => {
          onChange(item.id);
          setOpen(false);
          setQuery('');
        },
      },
        h('span', { className: 'tb-picker-item-title' }, sessionName(item)),
        h('span', { className: 'tb-picker-item-meta' },
          `${shortId(item.id)}${item.cwd ? ` · ${basename(item.cwd)}` : ''}${item.running ? ' · 运行中' : ''}`)));

      const empty = filtered.length === 0
        ? h('div', { className: 'tb-picker-empty' }, '没有匹配的会话')
        : null;

      const panel = open && !disabled
        ? h('div', { className: 'tb-picker-panel' },
          h('input', {
            className: 'tb-input tb-picker-search',
            autoFocus: true,
            value: query,
            placeholder: '输入关键字筛选：标题 / 目录 / 会话 ID',
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Escape') setOpen(false);
            },
          }),
          h('div', { className: 'tb-picker-list' }, autoItem, items, empty))
        : null;

      return h('div', { className: 'tb-picker' },
        h('button', {
          type: 'button',
          className: `tb-picker-trigger${open ? ' tb-picker-open' : ''}${disabled ? ' tb-picker-disabled' : ''}`,
          disabled,
          onClick: () => {
            if (!disabled) setOpen((current) => !current);
          },
        },
          h('span', { className: 'tb-picker-value' },
            value
              ? (selected ? sessionName(selected) : shortId(value))
              : (includeAuto ? autoLabel : placeholder)),
          disabled
            ? h('span', { className: 'tb-picker-lock' }, '已绑定')
            : h('span', { className: 'tb-picker-caret' }, open ? '▴' : '▾')),
        panel);
    }

    function SlashMentionTextarea({
      value, onChange, rows = 3, placeholder, projectId, sessionId, onBlur, allowSkills = true,
    }) {
      const ref = useRef(null);
      const [menu, setMenu] = useState(null);
      const [catalog, setCatalog] = useState(null);
      const [catalogError, setCatalogError] = useState('');
      const [activeIndex, setActiveIndex] = useState(0);

      const beforeCaret = menu ? value.slice(0, menu.start) : '';
      const atFirstLine = menu ? beforeCaret.trim().length === 0 : false;
      const query = menu ? menu.query.toLowerCase() : '';
      const skills = (allowSkills ? (catalog?.skills || []) : []).filter((item) => {
        if (!query) return true;
        return item.name.toLowerCase().includes(query)
          || String(item.description || '').toLowerCase().includes(query);
      }).slice(0, 8);
      const commands = atFirstLine
        ? (catalog?.commands || []).filter((item) => {
          if (!query) return true;
          return item.name.toLowerCase().includes(query)
            || String(item.description || '').toLowerCase().includes(query);
        }).slice(0, 8)
        : [];
      const items = [
        ...skills.map((item) => ({ ...item, kind: 'skill' })),
        ...commands.map((item) => ({ ...item, kind: 'command' })),
      ];

      useEffect(() => {
        if (!menu || catalog) return undefined;
        let alive = true;
        setCatalogError('');
        loadPromptCatalog(projectId, sessionId)
          .then((value) => {
            if (alive) setCatalog(value);
          })
          .catch((error) => {
            if (alive) setCatalogError(String(error && error.message ? error.message : error));
          });
        return () => {
          alive = false;
        };
      }, [menu, catalog, projectId, sessionId]);

      useEffect(() => {
        setCatalog(null);
        setMenu(null);
      }, [projectId, sessionId]);

      const detect = (nextValue, caret) => {
        const before = nextValue.slice(0, caret);
        const match = /(^|\s)\/([a-z0-9-]*)$/i.exec(before);
        if (!match) {
          setMenu(null);
          return;
        }
        setMenu({
          start: caret - match[2].length - 1,
          query: match[2],
        });
        setActiveIndex(0);
      };

      const applyItem = (item) => {
        if (!menu || !item) return;
        const before = value.slice(0, menu.start);
        const after = value.slice(menu.start + menu.query.length + 1);
        const next = `${before}/${item.name} ${after}`;
        onChange(next);
        setMenu(null);
        const caret = before.length + item.name.length + 2;
        requestAnimationFrame(() => {
          if (!ref.current) return;
          ref.current.focus();
          ref.current.setSelectionRange(caret, caret);
        });
      };

      const onKeyDown = (event) => {
        if (!menu) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setMenu(null);
          return;
        }
        if (items.length === 0) return;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setActiveIndex((current) => (current + 1) % items.length);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setActiveIndex((current) => (current - 1 + items.length) % items.length);
          return;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault();
          applyItem(items[Math.min(activeIndex, items.length - 1)]);
        }
      };

      const skillStart = skills.length > 0;
      const commandStart = commands.length > 0;

      return h('div', { className: 'tb-slash-editor' },
        h('textarea', {
          ref,
          className: 'tb-textarea',
          rows,
          value,
          placeholder,
          onChange: (event) => {
            const next = event.target.value;
            const caret = event.target.selectionStart ?? next.length;
            onChange(next);
            detect(next, caret);
          },
          onKeyDown,
          onBlur: (event) => {
            setMenu(null);
            onBlur?.(event);
          },
        }),
        menu
          ? h('div', { className: 'tb-slash-menu', onMouseDown: (event) => event.preventDefault() },
            catalogError
              ? h('div', { className: 'tb-slash-empty' }, `无法加载技能/命令：${catalogError}`)
              : !catalog
                ? h('div', { className: 'tb-slash-empty' }, '加载技能和命令…')
                : h(React.Fragment, null,
                  skillStart
                    ? h('div', { className: 'tb-slash-group' }, '技能')
                    : null,
                  skills.map((item) => {
                    const index = items.findIndex((entry) => entry.kind === 'skill' && entry.name === item.name);
                    return h('button', {
                      key: `skill:${item.name}`,
                      type: 'button',
                      className: `tb-slash-item${index === activeIndex ? ' tb-slash-item-on' : ''}`,
                      onMouseEnter: () => setActiveIndex(index),
                      onClick: () => applyItem({ ...item, kind: 'skill' }),
                    },
                      h('span', { className: 'tb-slash-name' }, `/${item.name}`),
                      h('span', { className: 'tb-slash-desc' }, item.description || item.whenToUse || ''));
                  }),
                  commandStart
                    ? h('div', { className: 'tb-slash-group' }, '命令（仅描述第一行会执行）')
                    : null,
                  commands.map((item) => {
                    const index = items.findIndex((entry) => entry.kind === 'command' && entry.name === item.name);
                    return h('button', {
                      key: `command:${item.name}`,
                      type: 'button',
                      className: `tb-slash-item${index === activeIndex ? ' tb-slash-item-on' : ''}`,
                      onMouseEnter: () => setActiveIndex(index),
                      onClick: () => applyItem({ ...item, kind: 'command' }),
                    },
                      h('span', { className: 'tb-slash-name' }, `/${item.name}`),
                      h('span', { className: 'tb-slash-desc' }, item.description || item.hint || ''));
                  }),
                  items.length === 0
                    ? h('div', { className: 'tb-slash-empty' }, '没有匹配的技能或命令')
                    : null))
          : null);
    }

    function Toast({ message }) {
      if (!message) return null;
      return h('div', { className: 'tb-toast', role: 'status', 'aria-live': 'polite' }, message);
    }

    // ---------- card / column ----------

    function TaskCard({ task, trigger, dragging, dropBefore, onOpen, onStart, onStop, onDragStart, onDragEnd, onDragOverCard }) {
      const run = task.activeRun || task.latestRun;
      const canStart = !task.activeRun && (task.status === 'todo' || task.status === 'doing');
      const suppressClick = useRef(false);

      return h('article', {
        className: `tb-card tb-card-${task.status}${task.activeRun ? ' tb-card-live' : ''}${dragging ? ' tb-card-dragging' : ''}${dropBefore ? ' tb-card-drop' : ''}`,
        draggable: true,
        tabIndex: 0,
        'aria-label': `${task.key} ${task.title}`,
        onClick: () => { if (!suppressClick.current) onOpen(task.id); },
        onKeyDown: (event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onOpen(task.id);
          }
        },
        onDragStart: (event) => {
          suppressClick.current = true;
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', task.id);
          onDragStart(task.id);
        },
        onDragEnd: () => {
          setTimeout(() => { suppressClick.current = false; }, 150);
          onDragEnd();
        },
        onDragOver: (event) => {
          event.preventDefault();
          event.stopPropagation();
          onDragOverCard(task.id);
        },
      },
        h('div', { className: 'tb-card-top' },
          h('span', { className: 'tb-key' }, task.key),
          task.labels?.length ? h('span', { className: 'tb-labels' },
            task.labels.slice(0, 3).map((label) => h('span', { className: 'tb-label', key: label }, label))) : null),
        h('div', { className: 'tb-card-title' }, task.title),
        task.subtasks?.length
          ? h('div', { className: 'tb-card-progress' },
            h('span', { className: 'tb-card-progress-label' },
              `子任务 ${task.subtasks.filter((item) => item.status === 'done').length}/${task.subtasks.length}`),
            h('span', { className: 'tb-mini-track' },
              h('span', {
                className: 'tb-mini-fill',
                style: {
                  width: `${Math.round((task.subtasks.filter((item) => item.status === 'done').length / task.subtasks.length) * 100)}%`,
                },
              })))
          : null,
        task.subtasks?.length
          ? h('div', { className: 'tb-card-subtasks' },
            task.subtasks
              .slice()
              .sort((left, right) => (left.order || 0) - (right.order || 0))
              .slice(0, 4)
              .map((subtask) => h('div', {
                className: `tb-card-subtask tb-card-subtask-${subtask.status}`,
                key: subtask.id,
                title: subtask.title,
              },
                h('span', { className: 'tb-card-subtask-dot' }),
                h('span', { className: 'tb-card-subtask-title' }, subtask.title),
                h('span', { className: 'tb-card-subtask-meta' },
                  (subtask.sessionIds || []).length ? `${subtask.sessionIds.length} 会话` : ''))),
            task.subtasks.length > 4
              ? h('div', { className: 'tb-card-subtask-more' }, `还有 ${task.subtasks.length - 4} 个子任务，展开查看`)
              : null)
          : null,
        h('div', { className: 'tb-card-meta' },
          h(RunBadge, { run }),
          task.activeRunCount > 1
            ? h('span', { className: 'tb-badge tb-badge-live' }, `${task.activeRunCount} 个运行中`)
            : null,
          h(TriggerBadge, { trigger }),
          task.threadSessionId
            ? h('span', { className: 'tb-badge tb-badge-quiet', title: task.threadSessionId }, h(ChatIcon, { size: 10 }), '会话')
            : null),
        h('div', { className: 'tb-card-foot' },
          task.acceptance?.length
            ? h('span', { className: 'tb-foot-note' }, `验收 ${task.acceptance.length} 项`)
            : h('span', { className: 'tb-foot-note' }, `更新 ${fmtDateTime(task.updatedAt)}`),
          h('span', { className: 'tb-card-actions' },
            task.activeRun
              ? h('button', {
                className: 'tb-mini tb-mini-stop',
                onClick: (event) => { event.stopPropagation(); onStop(task.id); },
                title: '停止当前运行',
              }, h(StopIcon), '停止')
              : canStart
                ? h('button', {
                  className: 'tb-mini tb-mini-play',
                  onClick: (event) => { event.stopPropagation(); onStart(task.id); },
                  title: '开始运行',
                }, h(PlayIcon), '运行')
                : null,
            h('button', {
              className: 'tb-mini',
              onClick: (event) => { event.stopPropagation(); onOpen(task.id); },
              title: '展开任务',
            }, '展开'))));
    }

    function BoardColumn({
      column, tasks, settings, triggers, dragId, dropTarget,
      onOpen, onStart, onStop, onAdd, onDragStart, onDragEnd, onDropAt, setDropTarget,
    }) {
      const columnTasks = tasks
        .filter((task) => {
          const status = (!settings?.splitTerminal && task.status === 'accepted') ? 'merged' : task.status;
          return status === column.id;
        })
        .sort((left, right) => (left.rank - right.rank) || (left.createdAt - right.createdAt));

      const isOver = dropTarget?.status === column.id;
      return h('section', { className: `tb-col tb-col-${column.id}${column.id === 'review' && columnTasks.length > 0 ? ' tb-col-attention' : ''}${isOver ? ' tb-col-over' : ''}` },
        h('header', { className: 'tb-col-head' },
          h('span', { className: 'tb-col-icon' }, h(ColumnGlyph, { status: column.id })),
          h('span', { className: 'tb-col-title' }, column.label),
          h('span', { className: 'tb-col-count' }, columnTasks.length),
          column.id === 'todo' || column.id === 'doing'
            ? h('button', { className: 'tb-icon-btn tb-col-add', onClick: () => onAdd(column.id), title: '新建任务', 'aria-label': '新建任务' }, h(PlusIcon))
            : null),
        h('div', { className: 'tb-col-hint' }, column.hint),
        h('div', {
          className: 'tb-col-body',
          onDragOver: (event) => {
            if (!dragId) return;
            event.preventDefault();
            setDropTarget({ status: column.id, beforeId: null });
          },
          onDrop: (event) => {
            event.preventDefault();
            if (!dragId) return;
            onDropAt(dragId, column.id, dropTarget?.status === column.id ? dropTarget.beforeId : null);
          },
        },
          columnTasks.length === 0
            ? h('div', { className: 'tb-col-empty' }, dragId ? '放到这里' : '暂无任务')
            : columnTasks.map((task) => h(TaskCard, {
              key: task.id,
              task,
              trigger: triggers.find((trigger) => trigger.taskId === task.id),
              dragging: dragId === task.id,
              dropBefore: dropTarget?.status === column.id && dropTarget?.beforeId === task.id,
              onOpen,
              onStart,
              onStop,
              onDragStart,
              onDragEnd,
              onDragOverCard: (id) => {
                setDropTarget({ status: column.id, beforeId: id });
              },
            }))),
        h('div', {
          className: 'tb-col-drop',
          onDragOver: (event) => {
            if (!dragId) return;
            event.preventDefault();
            setDropTarget({ status: column.id, beforeId: null });
          },
          onDrop: (event) => {
            event.preventDefault();
            if (!dragId) return;
            onDropAt(dragId, column.id, null);
          },
        }));
    }

    // ---------- subtasks ----------

    function SubtaskRow({
      task, subtask, sessions, projects, taskProject,
      activeRun, onMutate, onToast, onOpenSession,
    }) {
      const [title, setTitle] = useState(subtask.title);
      const [description, setDescription] = useState(subtask.description || '');
      const [confirmDelete, setConfirmDelete] = useState(false);
      const [linkId, setLinkId] = useState('');
      const [runSessionId, setRunSessionId] = useState('');
      const [busy, setBusy] = useState('');
      const linkedSessionId = (subtask.sessionIds || [])[0] || '';
      const effectiveProject = (subtask.projectId && (projects || []).find((item) => item.id === subtask.projectId))
        || taskProject
        || null;
      const projectSessions = sessionsForProject(sessions, effectiveProject);
      const available = projectSessions.filter((item) => item.id !== linkedSessionId);
      const linkedInProject = !linkedSessionId || projectSessions.some((item) => item.id === linkedSessionId);

      useEffect(() => {
        setTitle(subtask.title);
        setDescription(subtask.description || '');
      }, [subtask.id, subtask.title, subtask.description]);

      useEffect(() => {
        setRunSessionId(linkedSessionId);
      }, [subtask.id, linkedSessionId]);

      const changeProject = async (event) => {
        const value = event.target.value;
        const result = await onMutate('subtask.update', {
          taskId: task.id,
          subtaskId: subtask.id,
          projectId: value || null,
        });
        if (result.ok) {
          setRunSessionId('');
          setLinkId('');
        }
      };

      const cycleStatus = async () => {
        const next = subtask.status === 'todo' ? 'doing' : subtask.status === 'doing' ? 'done' : 'todo';
        await onMutate('subtask.update', { taskId: task.id, subtaskId: subtask.id, status: next });
      };

      const saveTitle = async () => {
        const next = title.trim();
        if (!next) {
          setTitle(subtask.title);
          return;
        }
        if (next !== subtask.title) {
          await onMutate('subtask.update', { taskId: task.id, subtaskId: subtask.id, title: next });
        }
      };

      const saveDescription = async () => {
        if (description === (subtask.description || '')) return;
        await onMutate('subtask.update', {
          taskId: task.id,
          subtaskId: subtask.id,
          description,
        });
      };

      const persistDraft = async () => {
        const patch = {};
        if (title.trim() && title.trim() !== subtask.title) patch.title = title.trim();
        if (description !== (subtask.description || '')) patch.description = description;
        if (Object.keys(patch).length === 0) return true;
        const result = await onMutate('subtask.update', {
          taskId: task.id,
          subtaskId: subtask.id,
          ...patch,
        });
        return result.ok;
      };

      const remove = async () => {
        if (!confirmDelete) {
          setConfirmDelete(true);
          return;
        }
        const result = await onMutate('subtask.delete', { taskId: task.id, subtaskId: subtask.id });
        if (result.ok) onToast?.('子任务已删除');
      };

      const link = async () => {
        if (!linkId) return;
        setBusy('link');
        const result = await onMutate('subtask.linkSession', {
          taskId: task.id,
          subtaskId: subtask.id,
          sessionId: linkId,
        });
        setBusy('');
        if (result.ok) {
          setLinkId('');
          onToast?.('已关联会话');
        }
      };

      const unlink = async (sessionId) => {
        await onMutate('subtask.unlinkSession', {
          taskId: task.id,
          subtaskId: subtask.id,
          sessionId,
        });
      };

      const runIn = async (sessionId) => {
        const saved = await persistDraft();
        if (!saved) return;
        setBusy(sessionId ? `run:${sessionId}` : 'run:new');
        const result = await onMutate('subtask.run', {
          taskId: task.id,
          subtaskId: subtask.id,
          sessionId: sessionId || undefined,
          createNew: !sessionId,
        });
        setBusy('');
        if (result.ok) {
          setRunSessionId(sessionId || '');
          onToast?.(sessionId ? '子任务已在会话中启动' : '子任务已在新会话中启动');
        }
      };

      const stop = async () => {
        setBusy('stop');
        const result = await onMutate('subtask.stop', {
          taskId: task.id,
          subtaskId: subtask.id,
        });
        setBusy('');
        if (result.ok) onToast?.('子任务运行已停止');
      };

      return h('div', { className: `tb-subtask tb-subtask-${subtask.status}` },
        h('div', { className: 'tb-subtask-main' },
          h('button', {
            className: `tb-subtask-status tb-subtask-status-${subtask.status}`,
            onClick: cycleStatus,
            title: `状态：${SUBTASK_LABELS[subtask.status]}（点击切换）`,
            'aria-label': `切换子任务状态，当前${SUBTASK_LABELS[subtask.status]}`,
          }, subtask.status === 'done' ? '✓' : subtask.status === 'doing' ? '▶' : ''),
          h('input', {
            className: `tb-subtask-title${subtask.status === 'done' ? ' tb-subtask-title-done' : ''}`,
            value: title,
            onChange: (event) => setTitle(event.target.value),
            onBlur: saveTitle,
            onKeyDown: (event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            },
          }),
          h('span', { className: 'tb-subtask-tag' }, SUBTASK_LABELS[subtask.status]),
          h(RunBadge, { run: activeRun }),
          activeRun
            ? h('button', { className: 'tb-mini tb-mini-stop', onClick: stop, disabled: busy === 'stop' }, h(StopIcon), '停止')
            : null,
          h('button', {
            className: 'tb-subtask-delete',
            onClick: remove,
            title: '删除子任务',
            'aria-label': '删除子任务',
          }, confirmDelete ? '确认删除' : '×')),
        h('div', { className: 'tb-subtask-runrow' },
          h('select', {
            className: 'tb-select tb-subtask-project',
            value: subtask.projectId || '',
            onChange: changeProject,
            title: '子任务执行项目',
            'aria-label': '子任务执行项目',
          },
            h('option', { value: '' }, '跟随任务项目'),
            (projects || []).map((item) => h('option', { key: item.id, value: item.id }, item.name))),
          h(SessionPicker, {
            sessions: projectSessions,
            value: runSessionId,
            onChange: setRunSessionId,
            includeAuto: true,
            autoLabel: linkedSessionId ? '新建会话（替换当前关联）' : '新建会话（默认）',
            disabled: !!linkedSessionId,
          }),
          h('button', {
            className: 'tb-mini tb-mini-play',
            onClick: () => runIn(runSessionId),
            disabled: !!activeRun || busy.startsWith('run:') || !linkedInProject,
            title: linkedInProject ? '运行子任务' : '已绑定的会话不在当前项目目录，请先解除关联',
          }, h(PlayIcon), '运行')),
        h('div', { className: 'tb-subtask-desc' },
          h(SlashMentionTextarea, {
            rows: 2,
            value: description,
            onChange: setDescription,
            onBlur: saveDescription,
            placeholder: '子任务描述（可选）；上下文是否携带父任务/其他子任务可在下方勾选；输入 / 可插入技能或命令',
            projectId: effectiveProject ? effectiveProject.id : undefined,
            sessionId: runSessionId || (activeRun && activeRun.sessionId) || (subtask.sessionIds || [])[0],
          })),
        h('div', { className: 'tb-subtask-context-list' },
          h('label', { className: 'tb-subtask-context' },
            h('input', {
              type: 'checkbox',
              checked: subtask.includeParentContext === true,
              onChange: (event) => onMutate('subtask.update', {
                taskId: task.id,
                subtaskId: subtask.id,
                includeParentContext: event.target.checked,
              }),
            }),
            h('span', null, '运行时携带父任务描述与验收标准')),
          h('label', { className: 'tb-subtask-context' },
            h('input', {
              type: 'checkbox',
              checked: subtask.includeSiblingContext === true,
              onChange: (event) => onMutate('subtask.update', {
                taskId: task.id,
                subtaskId: subtask.id,
                includeSiblingContext: event.target.checked,
              }),
            }),
            h('span', null, '运行时携带其他子任务（标题与描述）')),
          h('em', { className: 'tb-subtask-context-note' }, '任务标题和项目始终携带')),
        h('div', { className: 'tb-subtask-sessions' },
          (subtask.sessionIds || []).length === 0
            ? h('span', { className: 'tb-subtask-empty' }, '尚未关联会话；直接运行会新建并关联')
            : subtask.sessionIds.map((sessionId) => {
              const session = sessions.find((item) => item.id === sessionId);
              const running = activeRun && activeRun.sessionId === sessionId;
              const inProject = projectSessions.some((item) => item.id === sessionId);
              return h('span', {
                className: `tb-session-chip${inProject ? '' : ' tb-session-chip-out'}`,
                key: sessionId,
                title: inProject ? sessionId : `${sessionId}（不在当前项目目录下）`,
              },
                h('button', {
                  className: 'tb-session-chip-name',
                  onClick: () => onOpenSession(sessionId),
                }, session ? sessionName(session) : shortId(sessionId)),
                h('button', {
                  className: 'tb-session-chip-action',
                  onClick: () => (inProject
                    ? (running ? stop() : runIn(sessionId))
                    : onToast?.('这条会话不在当前子任务的项目目录下')),
                  title: !inProject ? '不在当前项目目录下' : running ? '停止这一轮' : '在这条会话里运行子任务',
                  'aria-label': running ? '停止这一轮' : '运行子任务',
                  disabled: !inProject || busy === `run:${sessionId}`,
                }, running ? h(StopIcon, { size: 10 }) : h(PlayIcon, { size: 10 })),
                h('button', {
                  className: 'tb-session-chip-remove',
                  onClick: () => unlink(sessionId),
                  title: '解除关联',
                  'aria-label': '解除会话关联',
                }, '×'));
            }),
          linkedSessionId
            ? h('span', { className: 'tb-subtask-empty' }, '已绑定会话；解除关联后可重新选择')
            : h('span', { className: 'tb-subtask-link' },
              available.length
                ? h(SessionPicker, {
                  sessions: available,
                  value: linkId,
                  onChange: setLinkId,
                  placeholder: '仅关联已有会话（不运行）…',
                })
                : h('span', { className: 'tb-subtask-empty' }, '当前项目没有可关联的会话'),
              available.length
                ? h('button', { className: 'tb-mini', onClick: link, disabled: !linkId || busy === 'link' }, '关联')
                : null)));
    }

    function SubtaskSection({
      task, sessions, runs, projects, taskProject,
      onMutate, onToast, onOpenSession,
    }) {
      const [newTitle, setNewTitle] = useState('');
      const subtasks = task.subtasks || [];
      const done = subtasks.filter((item) => item.status === 'done').length;
      const progress = subtasks.length === 0 ? 0 : Math.round((done / subtasks.length) * 100);
      const activeRuns = runs.filter((run) => run.taskId === task.id
        && run.subtaskId
        && ACTIVE_RUN_STATES.includes(run.state));

      const add = async () => {
        const title = newTitle.trim();
        if (!title) return;
        const result = await onMutate('subtask.create', { taskId: task.id, title });
        if (result.ok) {
          setNewTitle('');
          onToast?.('子任务已添加');
        }
      };

      return h('section', { className: 'tb-section tb-subtask-section' },
        h('div', { className: 'tb-subtask-head' },
          h('h3', { className: 'tb-section-title' }, '子任务'),
          subtasks.length
            ? h('span', { className: 'tb-subtask-progress-text' }, `${done}/${subtasks.length} 完成`)
            : h('span', { className: 'tb-subtask-progress-text' }, '可拆分并行执行')),
        subtasks.length
          ? h('div', { className: 'tb-progress-track' }, h('span', { className: 'tb-progress-fill', style: { width: `${progress}%` } }))
          : h('div', { className: 'tb-inline-note' }, '把任务拆成子任务；每个子任务可以关联一条或多条会话，并在指定会话里运行。'),
        h('div', { className: 'tb-subtask-list' },
          subtasks.map((subtask) => h(SubtaskRow, {
            key: subtask.id,
            task,
            subtask,
            sessions,
            projects,
            taskProject,
            activeRun: activeRuns.find((run) => run.subtaskId === subtask.id),
            onMutate,
            onToast,
            onOpenSession,
          }))),
        h('div', { className: 'tb-subtask-add' },
          h('input', {
            className: 'tb-input',
            value: newTitle,
            placeholder: '拆出一个子任务…',
            onChange: (event) => setNewTitle(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') add();
            },
          }),
          h('button', { className: 'tb-btn tb-btn-primary', onClick: add, disabled: !newTitle.trim() }, h(PlusIcon), '添加')));
    }

    // ---------- task drawer ----------

    function TaskDrawer({
      task, project, projects, settings, trigger, runs,
      onClose, onMutate, onToast, onOpenSession, onDeleted, onProjectChanged,
    }) {
      const sessions = useSessions(true);
      const [title, setTitle] = useState(task.title);
      const [description, setDescription] = useState(task.description || '');
      const [acceptance, setAcceptance] = useState((task.acceptance || []).join('\n'));
      const [labels, setLabels] = useState((task.labels || []).join(', '));
      const [note, setNote] = useState(task.reviewNote || '');
      const [mergeRef, setMergeRef] = useState(task.mergeRef || '');
      const [sessionChoice, setSessionChoice] = useState(task.threadSessionId || '');
      const [confirmDelete, setConfirmDelete] = useState(false);
      const [saving, setSaving] = useState(false);
      const [busy, setBusy] = useState('');
      const projectSessions = sessionsForProject(sessions, project);
      const currentSession = projectSessions.find((item) => item.id === task.threadSessionId);
      const pickerSessions = task.threadSessionId && !currentSession
        ? [{ id: task.threadSessionId, cwd: '', title: '当前线程会话' }, ...projectSessions]
        : projectSessions;

      const [ruleKind, setRuleKind] = useState(trigger?.rule?.kind || 'daily');
      const [time, setTime] = useState(trigger?.rule?.time || '09:00');
      const [weekdays, setWeekdays] = useState(Array.isArray(trigger?.rule?.weekdays) ? trigger.rule.weekdays : [1, 2, 3, 4, 5]);
      const [minutes, setMinutes] = useState(trigger?.rule?.minutes || 30);
      const [onceAt, setOnceAt] = useState(toLocalInput(trigger?.rule?.kind === 'once' ? Date.parse(trigger.rule.at) : Date.now() + 3600_000));

      useEffect(() => {
        setTitle(task.title);
        setDescription(task.description || '');
        setAcceptance((task.acceptance || []).join('\n'));
        setLabels((task.labels || []).join(', '));
        setNote(task.reviewNote || '');
        setMergeRef(task.mergeRef || '');
        setSessionChoice(task.threadSessionId || '');
        setConfirmDelete(false);
      }, [task.id]);

      useEffect(() => {
        setSessionChoice(task.threadSessionId || '');
      }, [task.id, task.projectId, task.threadSessionId]);

      useEffect(() => {
        if (!trigger) {
          setRuleKind('daily');
          setTime('09:00');
          return;
        }
        setRuleKind(trigger.rule?.kind || 'daily');
        setTime(trigger.rule?.time || '09:00');
        if (Array.isArray(trigger.rule?.weekdays)) setWeekdays(trigger.rule.weekdays);
        if (Number.isFinite(trigger.rule?.minutes)) setMinutes(trigger.rule.minutes);
        if (trigger.rule?.kind === 'once') setOnceAt(toLocalInput(Date.parse(trigger.rule.at)));
      }, [trigger?.id, trigger?.rule?.kind, trigger?.rule?.time, trigger?.rule?.minutes, trigger?.rule?.at, JSON.stringify(trigger?.rule?.weekdays)]);

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [onClose]);

      const draft = () => ({
        id: task.id,
        title,
        description,
        acceptance: acceptance.split('\n').map((line) => line.trim()).filter(Boolean),
        labels: labels.split(/[,，\s]+/).map((label) => label.trim()).filter(Boolean),
        reviewNote: note,
        mergeRef,
      });

      const persistDraft = async () => {
        if (!title.trim()) {
          onToast?.('任务标题不能为空');
          return { ok: false };
        }
        return onMutate('task.update', draft());
      };

      const save = async () => {
        setSaving(true);
        const result = await persistDraft();
        setSaving(false);
        if (result.ok) onToast?.('已保存');
      };

      const applySession = async () => {
        const result = await onMutate('task.setSession', {
          id: task.id,
          sessionId: sessionChoice || null,
        });
        if (result.ok) onToast?.('执行会话已更新');
      };

      const moveProject = async (projectId) => {
        if (!projectId || projectId === project.id) return;
        const target = (projects || []).find((item) => item.id === projectId);
        const result = await onMutate('task.moveProject', { id: task.id, projectId });
        if (result.ok) {
          onProjectChanged?.(projectId);
          onToast?.(`已移动到项目「${target ? target.name : projectId}」`);
        }
      };

      const start = async () => {
        setBusy('start');
        const saved = await persistDraft();
        if (!saved.ok) {
          setBusy('');
          return;
        }
        if (sessionChoice && sessionChoice !== task.threadSessionId) {
          const bound = await onMutate('task.setSession', { id: task.id, sessionId: sessionChoice });
          if (!bound.ok) {
            setBusy('');
            return;
          }
        }
        const result = await onMutate('task.start', { id: task.id });
        setBusy('');
        if (result.ok) onToast?.('已开始运行');
      };

      const stop = async () => {
        setBusy('stop');
        const result = await onMutate('task.stop', { id: task.id });
        setBusy('');
        if (result.ok) onToast?.('已停止当前运行');
      };

      const submitReview = async () => {
        const saved = await persistDraft();
        if (!saved.ok) return;
        const result = await onMutate('task.submitReview', { id: task.id });
        if (result.ok) onToast?.('已提交验收');
      };

      const accept = async () => {
        const saved = await persistDraft();
        if (!saved.ok) return;
        const result = await onMutate('task.accept', { id: task.id, mergeRef });
        if (result.ok) onToast?.(settings?.splitTerminal ? '已验收通过' : '已验收合入');
      };

      const merge = async () => {
        const saved = await persistDraft();
        if (!saved.ok) return;
        const result = await onMutate('task.merge', { id: task.id, mergeRef });
        if (result.ok) onToast?.('已标记合入');
      };

      const reopen = async (andRun) => {
        const saved = await persistDraft();
        if (!saved.ok) return;
        const result = await onMutate('task.reopen', { id: task.id, note });
        if (!result.ok) return;
        onToast?.('已退回');
        if (andRun) {
          const started = await onMutate('task.start', { id: task.id });
          if (started.ok) onToast?.('已退回并发回 Agent');
        }
      };

      const remove = async () => {
        if (!confirmDelete) {
          setConfirmDelete(true);
          return;
        }
        const result = await onMutate('task.delete', { id: task.id });
        if (result.ok) {
          onToast?.('任务已删除');
          onDeleted();
        }
      };

      const saveTrigger = async () => {
        let rule;
        if (ruleKind === 'once') {
          if (!onceAt) return;
          rule = { kind: 'once', at: new Date(onceAt).toISOString() };
        } else if (ruleKind === 'weekly') {
          rule = { kind: 'weekly', time, weekdays };
        } else if (ruleKind === 'every') {
          rule = { kind: 'every', minutes: Number(minutes) };
        } else {
          rule = { kind: 'daily', time };
        }
        const result = await onMutate('trigger.save', { taskId: task.id, rule });
        if (result.ok) onToast?.('自动运行已保存');
      };

      const toggleTrigger = async (action) => {
        if (!trigger) return;
        const result = await onMutate(action, { id: trigger.id });
        if (result.ok) onToast?.(action === 'trigger.pause' ? '已暂停自动运行' : action === 'trigger.resume' ? '已恢复自动运行' : '已开始一次运行');
      };

      const removeTrigger = async () => {
        if (!trigger) return;
        const result = await onMutate('trigger.delete', { id: trigger.id });
        if (result.ok) onToast?.('自动运行已删除');
      };

      const taskRuns = runs
        .filter((run) => run.taskId === task.id)
        .sort((left, right) => right.startedAt - left.startedAt)
        .slice(0, 8);

      const statusActions = [];
      if (task.activeRun) {
        statusActions.push(h('button', { key: 'stop', className: 'tb-btn tb-btn-danger', onClick: stop, disabled: busy === 'stop' }, h(StopIcon), '停止运行'));
        statusActions.push(h('button', { key: 'open', className: 'tb-btn', onClick: () => onOpenSession(task.activeRun.sessionId) }, task.activeRun.state === 'waiting' ? '打开会话（处理授权）' : '打开会话'));
      } else if (task.status === 'todo' || task.status === 'doing') {
        statusActions.push(h('button', { key: 'start', className: 'tb-btn tb-btn-primary', onClick: start, disabled: busy === 'start' }, h(PlayIcon), task.latestRun ? '再次运行' : '开始运行'));
      }
      if (task.status === 'doing' && task.latestRun && !task.activeRun && task.latestRun.state === 'completed') {
        statusActions.push(h('button', { key: 'review', className: 'tb-btn', onClick: submitReview }, '提交验收'));
      }
      if (task.status === 'review') {
        statusActions.push(h('button', { key: 'accept', className: 'tb-btn tb-btn-success', onClick: accept }, settings?.splitTerminal ? '验收通过' : '验收合入'));
        statusActions.push(h('button', { key: 'reopen', className: 'tb-btn', onClick: () => reopen(false) }, '退回'));
        statusActions.push(h('button', { key: 'reopen-run', className: 'tb-btn', onClick: () => reopen(true) }, '退回并运行'));
      }
      if (task.status === 'accepted') {
        statusActions.push(h('button', { key: 'merge', className: 'tb-btn tb-btn-success', onClick: merge }, '标记合入'));
      }
      if (task.status === 'merged') {
        statusActions.push(h('button', { key: 'reopen', className: 'tb-btn', onClick: () => reopen(false) }, '重开任务'));
      }

      return h('div', { className: 'tb-drawer-backdrop', onMouseDown: (event) => { if (event.target === event.currentTarget) onClose(); } },
        h('aside', { className: `tb-drawer tb-drawer-${task.status}`, role: 'dialog', 'aria-modal': 'true' },
          h('div', { className: 'tb-drawer-head' },
            h('div', { className: 'tb-drawer-heading' },
              h('span', { className: 'tb-key tb-key-lg' }, task.key),
              h('span', { className: `tb-status-pill tb-status-pill-${task.status}` },
                h(StatusDot, { status: task.status }),
                task.status === 'review' ? '待验收' : task.status === 'merged' ? '验收合入' : task.status === 'accepted' ? '已验收' : task.status === 'doing' ? '进行中' : '待办')),
            h('button', { className: 'tb-icon-btn', onClick: onClose, 'aria-label': '关闭' }, h(CloseIcon))),

          h('div', { className: 'tb-drawer-body' },
            h('input', {
              className: 'tb-title-input',
              value: title,
              autoFocus: true,
              onChange: (event) => setTitle(event.target.value),
              placeholder: '任务标题',
            }),
            h('div', { className: 'tb-inline-note' },
              `${project.name} · ${project.key}${project.workdir ? ` · ${project.workdir}` : ''}`),

            h('div', { className: 'tb-action-row' }, statusActions),
            h('div', { className: 'tb-inline-note' }, '运行、提交验收或退回前，会自动保存这里的修改。'),

            task.activeRun
              ? task.activeRun.state === 'waiting'
                ? h('div', { className: 'tb-note tb-note-warn' },
                  h('span', { className: 'tb-pulse' }),
                  `等待授权或回答：打开 ${shortId(task.activeRun.sessionId)} 处理；处理完这一轮会继续。`)
                : h('div', { className: 'tb-note tb-note-live' },
                  h('span', { className: 'tb-pulse' }),
                  `正在 ${shortId(task.activeRun.sessionId)} 中运行；可停止当前轮，停止不会删除会话。`)
              : task.latestRun && task.latestRun.state === 'completed'
                ? h('div', { className: 'tb-note' }, '本轮已结束，确认交付物后可提交验收。')
                : null,

            h('section', { className: 'tb-section' },
              h('h3', { className: 'tb-section-title' }, '任务信息'),
              h(Field, { label: '项目', hint: '移动项目会重置任务编号和线程会话' },
                h('select', {
                  className: 'tb-select',
                  value: project.id,
                  onChange: (event) => moveProject(event.target.value),
                }, (projects || []).map((item) => h('option', { key: item.id, value: item.id }, `${item.name}（${item.key}）`)))),
              h(Field, { label: '状态' },
                h('select', {
                  className: 'tb-select',
                  value: task.status,
                  onChange: (event) => onMutate('task.move', { id: task.id, status: event.target.value }),
                },
                  h('option', { value: 'todo' }, '待办'),
                  h('option', { value: 'doing' }, '进行中'),
                  h('option', { value: 'review' }, '已完成（待验收）'),
                  settings?.splitTerminal ? h('option', { value: 'accepted' }, '已验收') : null,
                  h('option', { value: 'merged' }, '验收合入'))),
              h(Field, { label: '描述', hint: '输入 / 可插入技能或命令' },
                h(SlashMentionTextarea, {
                  rows: 5,
                  value: description,
                  onChange: setDescription,
                  placeholder: '补充上下文、约束、相关文件…',
                  projectId: project.id,
                  sessionId: task.threadSessionId,
                })),
              h(Field, { label: '验收标准', hint: '一行一项' },
                h('textarea', { className: 'tb-textarea', rows: 3, value: acceptance, onChange: (event) => setAcceptance(event.target.value), placeholder: '例如：接口返回 200\n例如：补充单元测试' })),
              h(Field, { label: '标签', hint: '用逗号分隔' },
                h('input', { className: 'tb-input', value: labels, onChange: (event) => setLabels(event.target.value), placeholder: '后端, 登录' })),
              h('div', { className: 'tb-save-row' },
                h('button', { className: 'tb-btn tb-btn-primary', onClick: save, disabled: saving || !title.trim() }, saving ? '保存中…' : '保存任务'))),

            h(SubtaskSection, {
              task,
              sessions,
              runs,
              projects,
              taskProject: project,
              onMutate,
              onToast,
              onOpenSession,
            }),

            h('section', { className: 'tb-section' },
              h('h3', { className: 'tb-section-title' }, '执行会话'),
              h('div', { className: 'tb-inline-note' },
                task.threadSessionId
                  ? `当前线程会话：${sessionName(currentSession)} · ${shortId(task.threadSessionId)}`
                  : '尚未绑定会话；首次运行会按项目工作目录新建一条线程会话。'),
              h('div', { className: 'tb-inline tb-session-row' },
                h(SessionPicker, {
                  sessions: pickerSessions,
                  value: sessionChoice,
                  onChange: setSessionChoice,
                  includeAuto: true,
                  autoLabel: '自动新建线程会话',
                }),
                h('button', { className: 'tb-btn', onClick: applySession }, '应用会话'),
                task.threadSessionId
                  ? h('button', { className: 'tb-btn', onClick: () => onOpenSession(task.threadSessionId) }, '打开会话')
                  : null)),

            h('section', { className: 'tb-section' },
              h('h3', { className: 'tb-section-title' }, '自动运行'),
              trigger
                ? h('div', { className: 'tb-trigger-line' },
                  h('span', { className: `tb-badge ${trigger.status === 'active' ? 'tb-badge-ok' : 'tb-badge-warn'}` }, trigger.status === 'active' ? '已启用' : trigger.status === 'paused' ? '已暂停' : '已结束'),
                  h('span', { className: 'tb-trigger-text' }, describeRule(trigger.rule)),
                  h('span', { className: 'tb-trigger-next' }, trigger.status === 'active' ? `下次 ${fmtNext(trigger.nextAt)}` : ''))
                : h('div', { className: 'tb-inline-note' }, '尚未设置。可以设成一次、每天、每周或固定间隔，触发时在当前线程会话里开始一轮。'),
              h('div', { className: 'tb-schedule-grid' },
                h(Field, { label: '方式' },
                  h('select', { className: 'tb-select', value: ruleKind, onChange: (event) => setRuleKind(event.target.value) },
                    h('option', { value: 'daily' }, '每天'),
                    h('option', { value: 'weekly' }, '每周'),
                    h('option', { value: 'every' }, '固定间隔'),
                    h('option', { value: 'once' }, '一次'))),
                ruleKind === 'once'
                  ? h(Field, { label: '时间' }, h('input', { type: 'datetime-local', className: 'tb-input', value: onceAt, onChange: (event) => setOnceAt(event.target.value) }))
                  : ruleKind === 'every'
                    ? h(Field, { label: '间隔（分钟）' }, h('input', { type: 'number', min: 1, max: 10080, className: 'tb-input', value: minutes, onChange: (event) => setMinutes(event.target.value) }))
                    : h(Field, { label: '时间' }, h('input', { type: 'time', className: 'tb-input', value: time, onChange: (event) => setTime(event.target.value) }))),
              ruleKind === 'weekly'
                ? h('div', { className: 'tb-weekdays' }, WEEKDAYS.map((name, index) => h('button', {
                  key: name,
                  className: `tb-chip${weekdays.includes(index) ? ' tb-chip-on' : ''}`,
                  'aria-pressed': weekdays.includes(index),
                  onClick: () => setWeekdays((current) => current.includes(index) ? current.filter((day) => day !== index) : [...current, index].sort()),
                }, name)))
                : null,
              h('div', { className: 'tb-action-row' },
                h('button', { className: 'tb-btn tb-btn-primary', onClick: saveTrigger }, trigger ? '更新规则' : '设置自动运行'),
                trigger && trigger.status === 'active'
                  ? h('button', { className: 'tb-btn', onClick: () => toggleTrigger('trigger.pause') }, '暂停自动运行')
                  : null,
                trigger && trigger.status === 'paused'
                  ? h('button', { className: 'tb-btn', onClick: () => toggleTrigger('trigger.resume') }, '恢复自动运行')
                  : null,
                trigger
                  ? h('button', { className: 'tb-btn', onClick: () => toggleTrigger('trigger.runNow'), disabled: !!task.activeRun }, '立即运行一次')
                  : null,
                trigger
                  ? h('button', { className: 'tb-btn tb-btn-quiet', onClick: removeTrigger }, '删除规则')
                  : null)),

            h('section', { className: 'tb-section' },
              h('h3', { className: 'tb-section-title' }, '验收与合入'),
              h(Field, { label: '合入证据', hint: 'MR / commit / 产物路径，可选' },
                h('input', { className: 'tb-input', value: mergeRef, onChange: (event) => setMergeRef(event.target.value), placeholder: '例如：!123 或 abcdef0' })),
              h(Field, { label: '验收意见 / 退回说明' },
                h('textarea', { className: 'tb-textarea', rows: 3, value: note, onChange: (event) => setNote(event.target.value), placeholder: '退回时写清需要修改什么；可点“退回并运行”把意见发回同一线程。' })),
              h('div', { className: 'tb-inline-note' }, '暂停只停止后续触发，不影响当前正在运行的一轮。')),

            h('section', { className: 'tb-section' },
              h('h3', { className: 'tb-section-title' }, '运行历史'),
              taskRuns.length === 0
                ? h('div', { className: 'tb-inline-note' }, '还没有运行记录。')
                : h('div', { className: 'tb-run-list' }, taskRuns.map((run) => h('div', { className: 'tb-run-row', key: run.id },
                  h(RunBadge, { run }),
                  run.subtaskTitle ? h('span', { className: 'tb-run-subtask', title: run.subtaskTitle }, run.subtaskTitle) : null,
                  h('button', { className: 'tb-link', onClick: () => onOpenSession(run.sessionId), title: run.sessionId },
                    sessionName(sessions.find((item) => item.id === run.sessionId)) || shortId(run.sessionId)),
                  h('span', { className: 'tb-run-time' }, fmtDateTime(run.startedAt)),
                  run.endedAt ? h('span', { className: 'tb-run-dur' }, fmtDuration(run.startedAt, run.endedAt)) : h('span', { className: 'tb-run-dur' }, '进行中'),
                  run.error ? h('span', { className: 'tb-run-error', title: run.error }, '错误') : null)))),

            h('section', { className: 'tb-section tb-danger-zone' },
              h('h3', { className: 'tb-section-title' }, '危险操作'),
              h('button', { className: 'tb-btn tb-btn-danger', onClick: remove, disabled: !!task.activeRun },
                confirmDelete ? '再次点击确认删除' : '删除任务')),
          )));
    }

    // ---------- modals ----------

    function NewTaskModal({ project, projects, initialStatus, onClose, onCreate }) {
      const sessions = useSessions(true);
      const [projectId, setProjectId] = useState(project?.id || '');
      const [title, setTitle] = useState('');
      const [description, setDescription] = useState('');
      const [acceptance, setAcceptance] = useState('');
      const [labels, setLabels] = useState('');
      const [threadSessionId, setThreadSessionId] = useState('');
      const [busy, setBusy] = useState(false);
      const selectedProject = (projects || []).find((item) => item.id === projectId) || project;
      const projectSessions = sessionsForProject(sessions, selectedProject);

      const submit = async () => {
        if (!title.trim()) return;
        setBusy(true);
        const ok = await onCreate({
          projectId: selectedProject.id,
          title,
          description,
          acceptance: acceptance.split('\n').map((line) => line.trim()).filter(Boolean),
          labels: labels.split(/[,，\s]+/).map((label) => label.trim()).filter(Boolean),
          threadSessionId: threadSessionId || undefined,
          sessionMode: threadSessionId ? 'existing' : 'new',
        }, initialStatus || 'todo');
        setBusy(false);
        if (ok) onClose();
      };

      return h(Modal, { title: '新建任务', subtitle: selectedProject ? `${selectedProject.name} · ${selectedProject.key}` : '', onClose },
        h(Field, { label: '项目' },
          h('select', {
            className: 'tb-select',
            value: projectId,
            onChange: (event) => {
              setProjectId(event.target.value);
              setThreadSessionId('');
            },
          }, (projects || [project]).filter(Boolean).map((item) => h('option', { key: item.id, value: item.id }, `${item.name}（${item.key}）`)))),
        h(Field, { label: '标题' },
          h('input', { className: 'tb-input', value: title, autoFocus: true, onChange: (event) => setTitle(event.target.value), placeholder: '一句话说明要做什么' })),
        h(Field, { label: '描述', hint: '输入 / 可插入技能或命令' },
          h(SlashMentionTextarea, {
            rows: 4,
            value: description,
            onChange: setDescription,
            placeholder: '可选：背景、范围、相关文件',
            projectId: selectedProject?.id,
            sessionId: threadSessionId,
          })),
        h(Field, { label: '验收标准', hint: '一行一项' },
          h('textarea', { className: 'tb-textarea', rows: 3, value: acceptance, onChange: (event) => setAcceptance(event.target.value), placeholder: '可验证的完成条件' })),
        h(Field, { label: '标签' },
          h('input', { className: 'tb-input', value: labels, onChange: (event) => setLabels(event.target.value), placeholder: '可选，用逗号分隔' })),
        h(Field, { label: '执行会话' },
          h(SessionPicker, {
            sessions: projectSessions,
            value: threadSessionId,
            onChange: setThreadSessionId,
            includeAuto: true,
            autoLabel: '首次运行时自动新建',
          })),
        h('div', { className: 'tb-modal-actions' },
          h('button', { className: 'tb-btn', onClick: onClose }, '取消'),
          h('button', { className: 'tb-btn tb-btn-primary', onClick: submit, disabled: busy || !title.trim() }, busy ? '创建中…' : '创建任务')));
    }

    function ProjectModal({ onClose, onCreate }) {
      const [name, setName] = useState('');
      const [key, setKey] = useState('');
      const [workdir, setWorkdir] = useState('');
      const [agentPreset, setAgentPreset] = useState('');
      const [busy, setBusy] = useState(false);

      const submit = async () => {
        if (!name.trim() || !workdir.trim()) return;
        setBusy(true);
        const ok = await onCreate({ name, key: key || name, workdir, agentPreset });
        setBusy(false);
        if (ok) onClose();
      };

      return h(Modal, { title: '新建项目', subtitle: '项目决定任务编号前缀和新建会话的工作目录', onClose },
        h(Field, { label: '项目名称' },
          h('input', { className: 'tb-input', value: name, autoFocus: true, onChange: (event) => setName(event.target.value), placeholder: '例如：dbackup2' })),
        h(Field, { label: '项目 Key', hint: '任务编号前缀，例如 DSH-12' },
          h('input', { className: 'tb-input', value: key, onChange: (event) => setKey(event.target.value.toUpperCase()), placeholder: 'DSH' })),
        h(Field, { label: '工作目录', hint: '必须是已存在的绝对路径' },
          h('input', { className: 'tb-input', value: workdir, onChange: (event) => setWorkdir(event.target.value), placeholder: '/home/me/project' })),
        h(Field, { label: 'Agent 预设', hint: '可选；留空使用默认预设' },
          h('input', { className: 'tb-input', value: agentPreset, onChange: (event) => setAgentPreset(event.target.value), placeholder: '例如：standard' })),
        h('div', { className: 'tb-modal-actions' },
          h('button', { className: 'tb-btn', onClick: onClose }, '取消'),
          h('button', { className: 'tb-btn tb-btn-primary', onClick: submit, disabled: busy || !name.trim() || !workdir.trim() }, busy ? '创建中…' : '创建项目')));
    }

    function SettingsModal({ settings, project, onClose, onSaveSettings, onUpdateProject, onDeleteProject }) {
      const [splitTerminal, setSplitTerminal] = useState(!!settings?.splitTerminal);
      const [name, setName] = useState(project?.name || '');
      const [key, setKey] = useState(project?.key || '');
      const [workdir, setWorkdir] = useState(project?.workdir || '');
      const [agentPreset, setAgentPreset] = useState(project?.agentPreset || '');
      const [confirmDelete, setConfirmDelete] = useState(false);

      const saveProject = async () => {
        if (!project) return;
        await onUpdateProject({ id: project.id, name, key, workdir, agentPreset });
      };
      const removeProject = async () => {
        if (!project) return;
        if (!confirmDelete) {
          setConfirmDelete(true);
          return;
        }
        const ok = await onDeleteProject(project.id);
        if (ok) onClose();
      };

      return h(Modal, { title: '看板设置', subtitle: '个人本地看板；所有数据保存在当前 DSH Profile 下', onClose },
        h('section', { className: 'tb-section' },
          h('h3', { className: 'tb-section-title' }, '终态列'),
          h('label', { className: 'tb-switch' },
            h('input', { type: 'checkbox', checked: splitTerminal, onChange: (event) => {
              setSplitTerminal(event.target.checked);
              onSaveSettings({ splitTerminal: event.target.checked });
            } }),
            h('span', null, '拆分为「已验收」和「已合入」两列'),
            h('em', null, '关闭时验收动作直接进入「验收合入」'))),

        project ? h('section', { className: 'tb-section' },
          h('h3', { className: 'tb-section-title' }, '当前项目'),
          h(Field, { label: '项目名称' }, h('input', { className: 'tb-input', value: name, onChange: (event) => setName(event.target.value) })),
          h('div', { className: 'tb-two-col' },
            h(Field, { label: 'Key' }, h('input', { className: 'tb-input', value: key, onChange: (event) => setKey(event.target.value.toUpperCase()) })),
            h(Field, { label: 'Agent 预设' }, h('input', { className: 'tb-input', value: agentPreset, onChange: (event) => setAgentPreset(event.target.value), placeholder: '默认' }))),
          h(Field, { label: '工作目录', hint: '新建会话的 cwd' }, h('input', { className: 'tb-input', value: workdir, onChange: (event) => setWorkdir(event.target.value) })),
          h('div', { className: 'tb-action-row' },
            h('button', { className: 'tb-btn tb-btn-primary', onClick: saveProject }, '保存项目'),
            h('button', { className: 'tb-btn tb-btn-danger', onClick: removeProject }, confirmDelete ? '再次点击确认删除项目' : '删除项目')))
          : null,

        h('div', { className: 'tb-modal-actions' },
          h('button', { className: 'tb-btn', onClick: onClose }, '关闭')));
    }

    // ---------- page ----------

    function TaskBoardPage(props) {
      const { data, error, loading, refresh } = useBoard();
      const [projectId, setProjectId] = useState(() => loadLocal(PROJECT_KEY, ''));
      const [drawerId, setDrawerId] = useState(null);
      const [modal, setModal] = useState(null);
      const [dragId, setDragId] = useState(null);
      const [dropTarget, setDropTarget] = useState(null);
      const [toastMsg, setToastMsg] = useState(null);
      const toastTimer = useRef(null);

      const toast = useCallback((message) => {
        setToastMsg(message);
        clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToastMsg(null), 3200);
      }, []);
      useEffect(() => () => clearTimeout(toastTimer.current), []);

      useEffect(() => {
        if (!data?.projects?.length) return;
        if (!data.projects.some((project) => project.id === projectId)) {
          const next = data.projects[0].id;
          setProjectId(next);
          saveLocal(PROJECT_KEY, next);
        }
      }, [data, projectId]);

      const mutate = useCallback(async (action, payload) => {
        try {
          const value = await post(action, payload);
          await refresh(true);
          return { ok: true, value };
        } catch (cause) {
          const message = String(cause && cause.message ? cause.message : cause);
          toast(message);
          return { ok: false, error: message };
        }
      }, [refresh, toast]);

      const openSession = useCallback((sessionId) => {
        try {
          const workspace = props.ctx && typeof props.ctx.get === 'function' ? props.ctx.get('uiWorkspace') : null;
          if (workspace && typeof workspace.openSession === 'function') workspace.openSession(sessionId);
          else toast('当前客户端无法打开会话');
        } catch {
          toast('打开会话失败');
        }
      }, [props.ctx, toast]);

      const project = data?.projects?.find((item) => item.id === projectId) || data?.projects?.[0];
      const tasks = useMemo(() => (data?.tasks || []).filter((task) => task.projectId === project?.id), [data, project?.id]);
      const columns = useMemo(() => columnsFor(data?.settings), [data?.settings]);
      const drawerTask = data?.tasks?.find((task) => task.id === drawerId);
      const drawerProject = drawerTask
        ? ((data?.projects || []).find((item) => item.id === drawerTask.projectId) || project)
        : project;
      const drawerTrigger = drawerTask ? (data?.triggers || []).find((trigger) => trigger.taskId === drawerTask.id) : null;

      const counts = useMemo(() => ({
        todo: tasks.filter((task) => task.status === 'todo').length,
        doing: tasks.filter((task) => task.status === 'doing').length,
        review: tasks.filter((task) => task.status === 'review').length,
        done: tasks.filter((task) => task.status === 'merged' || task.status === 'accepted').length,
      }), [tasks]);

      const waitingTasks = useMemo(
        () => tasks.filter((task) => task.activeRun?.state === 'waiting'),
        [tasks],
      );
      const reviewTasks = useMemo(
        () => tasks.filter((task) => task.status === 'review'),
        [tasks],
      );
      const attentionTask = reviewTasks[0] || waitingTasks[0];

      const startTask = useCallback(async (taskId) => {
        const result = await mutate('task.start', { id: taskId });
        if (result.ok) toast('已开始运行');
      }, [mutate, toast]);

      const stopTask = useCallback(async (taskId) => {
        const result = await mutate('task.stop', { id: taskId });
        if (result.ok) toast('已停止当前运行');
      }, [mutate, toast]);

      const openTask = useCallback((taskId) => setDrawerId(taskId), []);

      const handleDrop = useCallback(async (taskId, status, beforeId) => {
        setDragId(null);
        setDropTarget(null);
        if (beforeId === taskId) return;
        const result = await mutate('task.move', { id: taskId, status, beforeId: beforeId || undefined });
        if (result.ok) refresh(true);
      }, [mutate, refresh]);

      const createTask = useCallback(async (payload, status) => {
        const result = await mutate('task.create', payload);
        if (result.ok) {
          if (status && status !== 'todo') {
            await mutate('task.move', { id: result.value.id, status });
          }
          if (result.value.projectId && result.value.projectId !== projectId) {
            setProjectId(result.value.projectId);
            saveLocal(PROJECT_KEY, result.value.projectId);
          }
          setDrawerId(result.value.id);
          toast('任务已创建');
        }
        return result.ok;
      }, [mutate, toast, projectId]);

      const createProject = useCallback(async (payload) => {
        const result = await mutate('project.create', payload);
        if (result.ok) {
          setProjectId(result.value.id);
          saveLocal(PROJECT_KEY, result.value.id);
          toast('项目已创建');
        }
        return result.ok;
      }, [mutate, toast]);

      const saveSettings = useCallback(async (patch) => {
        const result = await mutate('settings.update', patch);
        if (!result.ok) toast(result.error);
      }, [mutate, toast]);

      if (loading && !data) {
        return h('div', { className: 'tb-page tb-center' }, h('div', { className: 'tb-loading' }, '加载任务看板…'));
      }

      if (error && !data) {
        return h('div', { className: 'tb-page tb-center' },
          h('div', { className: 'tb-error-box' },
            h('div', null, '任务看板加载失败'),
            h('div', { className: 'tb-error-detail' }, error),
            h('button', { className: 'tb-btn', onClick: () => refresh(false) }, '重试')));
      }

      const noProjects = !data?.projects?.length;

      return h('div', { className: 'tb-page' },
        h('header', { className: 'tb-head' },
          h('div', { className: 'tb-heading' },
            h('div', { className: 'tb-logo' }, h(BoardIcon, { size: 20 })),
            h('div', { className: 'tb-heading-text' },
              h('h1', { className: 'tb-title' }, '任务看板'),
              h('div', { className: 'tb-subtitle' }, '项目、会话、定时与验收，在一块板上推进'))),
          h('div', { className: 'tb-head-actions' },
            data?.projects?.length
              ? h('select', {
                className: 'tb-select tb-project-select',
                value: project?.id || '',
                onChange: (event) => {
                  setProjectId(event.target.value);
                  saveLocal(PROJECT_KEY, event.target.value);
                },
              }, data.projects.map((item) => h('option', { key: item.id, value: item.id }, `${item.name}（${item.key}）`)))
              : null,
            h('button', { className: 'tb-btn tb-btn-ghost', onClick: () => setModal({ kind: 'project' }) }, h(PlusIcon), '项目'),
            h('button', {
              className: 'tb-btn tb-btn-primary tb-btn-cta',
              disabled: !project,
              onClick: () => setModal({ kind: 'task' }),
            }, h(PlusIcon), '新建任务'),
            h('button', { className: 'tb-icon-btn', onClick: () => setModal({ kind: 'settings' }), title: '设置', 'aria-label': '设置' }, h(GearIcon))),
        ),

        data?.stateWarning
          ? h('div', { className: 'tb-warning' }, data.stateWarning)
          : null,

        project && project.id === 'prj_default' && tasks.length === 0
          ? h('div', { className: 'tb-first-run' },
            h('span', null, `默认项目来自最近会话的工作目录：${project.workdir || '未设置'}。请确认它是不是你要执行任务的项目。`),
            h('button', { className: 'tb-btn', onClick: () => setModal({ kind: 'settings' }) }, '修改项目目录'))
          : null,

        project ? h('div', { className: 'tb-summary' },
          h('div', { className: 'tb-project-card' },
            h('div', { className: 'tb-project-avatar' }, project.key.slice(0, 2)),
            h('div', { className: 'tb-project-meta' },
              h('div', { className: 'tb-project-name' }, project.name),
              h('code', { className: 'tb-project-dir', title: project.workdir }, project.workdir || '未设置工作目录')),
            h('button', {
              className: 'tb-icon-btn tb-project-settings',
              onClick: () => setModal({ kind: 'settings' }),
              title: '项目设置',
              'aria-label': '项目设置',
            }, h(GearIcon))),
          h('div', { className: 'tb-stats' },
            [
              { status: 'todo', label: '待办', value: counts.todo },
              { status: 'doing', label: '进行中', value: counts.doing },
              { status: 'review', label: '待验收', value: counts.review },
              { status: 'merged', label: '已完结', value: counts.done },
            ].map((stat) => h('div', {
              className: `tb-stat-card tb-stat-card-${stat.status}${stat.value > 0 && (stat.status === 'review' || stat.status === 'doing') ? ' tb-stat-card-hot' : ''}`,
              key: stat.status,
            },
              h('span', { className: 'tb-stat-label' }, h(StatusDot, { status: stat.status }), stat.label),
              h('span', { className: 'tb-stat-value' }, stat.value)))))
          : null,

        attentionTask
          ? h('div', { className: 'tb-focus' },
            h('span', { className: 'tb-focus-dot' }),
            h('div', { className: 'tb-focus-copy' },
              h('b', null, '需要你处理'),
              h('span', null, [
                reviewTasks.length ? `${reviewTasks.length} 个任务待验收` : '',
                waitingTasks.length ? `${waitingTasks.length} 个运行等待授权` : '',
              ].filter(Boolean).join(' · '))),
            h('button', { className: 'tb-focus-btn', onClick: () => setDrawerId(attentionTask.id) }, '打开处理'))
          : null,

        h('div', { className: 'tb-scroll' },
          noProjects
            ? h('div', { className: 'tb-empty-board' },
              h('h2', null, '先创建一个项目'),
              h('p', null, '项目决定任务编号前缀，以及新建会话时使用的工作目录。'),
              h('button', { className: 'tb-btn tb-btn-primary', onClick: () => setModal({ kind: 'project' }) }, h(PlusIcon), '新建项目'))
            : h('div', { className: 'tb-board' },
              columns.map((column) => h(BoardColumn, {
                key: column.id,
                column,
                tasks,
                settings: data?.settings,
                triggers: data?.triggers || [],
                dragId,
                dropTarget,
                onOpen: openTask,
                onStart: startTask,
                onStop: stopTask,
                onAdd: () => setModal({
                  kind: 'task',
                  status: column.id === 'doing' ? 'doing' : 'todo',
                }),
                onDragStart: setDragId,
                onDragEnd: () => { setDragId(null); setDropTarget(null); },
                onDropAt: handleDrop,
                setDropTarget,
              })))),

        drawerTask && project
          ? h(TaskDrawer, {
            task: drawerTask,
            project: drawerProject,
            projects: data.projects || [],
            settings: data.settings,
            trigger: drawerTrigger,
            runs: data.runs || [],
            onClose: () => setDrawerId(null),
            onMutate: mutate,
            onToast: toast,
            onOpenSession: openSession,
            onDeleted: () => setDrawerId(null),
            onProjectChanged: (id) => {
              setProjectId(id);
              saveLocal(PROJECT_KEY, id);
            },
          })
          : null,

        modal?.kind === 'task' && project
          ? h(NewTaskModal, {
            project,
            projects: data.projects || [],
            initialStatus: modal.status || 'todo',
            onClose: () => setModal(null),
            onCreate: createTask,
          })
          : null,

        modal?.kind === 'project'
          ? h(ProjectModal, {
            onClose: () => setModal(null),
            onCreate: createProject,
          })
          : null,

        modal?.kind === 'settings'
          ? h(SettingsModal, {
            settings: data?.settings,
            project,
            onClose: () => setModal(null),
            onSaveSettings: saveSettings,
            onUpdateProject: async (payload) => {
              const result = await mutate('project.update', payload);
              if (result.ok) toast('项目已保存');
              return result.ok;
            },
            onDeleteProject: async (id) => {
              const result = await mutate('project.delete', { id, force: true });
              if (result.ok) {
                const remaining = (data?.projects || []).filter((item) => item.id !== id);
                if (remaining.length) {
                  setProjectId(remaining[0].id);
                  saveLocal(PROJECT_KEY, remaining[0].id);
                }
                toast('项目已删除');
              }
              return result.ok;
            },
          })
          : null,

        h(Toast, { message: toastMsg }));
    }

    // ---------- styles ----------

    const cssText = `
      .tb-page { box-sizing: border-box; display: flex; flex-direction: column; height: 100%; min-height: 0; width: 100%; overflow: hidden; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: 13px; }
      .tb-page *, .tb-page *::before, .tb-page *::after { box-sizing: border-box; }
      .tb-center { align-items: center; justify-content: center; }
      .tb-loading { color: var(--dsw-alias-label-secondary); }
      .tb-head { display: flex; align-items: center; gap: 16px; padding: 16px 22px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); flex-wrap: wrap; }
      .tb-heading { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .tb-brand { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-primary); }
      .tb-title { margin: 0; font-size: 18px; line-height: 24px; font-weight: 700; letter-spacing: .01em; }
      .tb-subtitle { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .tb-head-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

      .tb-project-bar { display: flex; align-items: center; gap: 10px; padding: 9px 22px; border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); flex-wrap: wrap; }
      .tb-project-name { font-weight: 650; font-size: 13px; }
      .tb-project-dir { font-size: 11px; color: var(--dsw-alias-label-secondary); max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-count { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .tb-stats { display: flex; gap: 12px; margin-left: auto; flex-wrap: wrap; }
      .tb-stat { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .tb-stat b { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }

      .tb-scroll { flex: 1; min-height: 0; overflow: auto; padding: 14px 22px 34px; }
      .tb-board { display: flex; gap: 12px; align-items: flex-start; min-height: 100%; }
      .tb-col { flex: 0 0 268px; width: 268px; max-height: calc(100vh - 190px); display: flex; flex-direction: column; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; overflow: hidden; transition: border-color .15s ease, box-shadow .15s ease; }
      .tb-col-over { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); }
      .tb-col-head { display: flex; align-items: center; gap: 7px; padding: 10px 12px 4px; }
      .tb-col-title { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 650; }
      .tb-col-count { font-size: 11px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); border-radius: 999px; padding: 0 6px; font-variant-numeric: tabular-nums; }
      .tb-col-add { margin-left: auto; width: 22px; height: 22px; }
      .tb-col-hint { padding: 0 12px 8px; font-size: 10.5px; color: var(--dsw-alias-label-secondary); opacity: .8; }
      .tb-col-body { padding: 0 8px 8px; display: flex; flex-direction: column; gap: 8px; overflow-y: auto; min-height: 70px; }
      .tb-col-empty { border: 1px dashed var(--dsw-alias-border-l2); border-radius: 10px; padding: 18px 8px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .tb-col-drop { height: 18px; }
      .tb-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex: 0 0 auto; }
      .tb-dot-todo { background: var(--dsw-alias-state-idle-primary); }
      .tb-dot-doing { background: var(--dsw-alias-brand-primary); }
      .tb-dot-review { background: var(--dsw-alias-state-warn-primary); }
      .tb-dot-accepted { background: var(--dsw-alias-state-success-primary); }
      .tb-dot-merged { background: var(--dsw-alias-state-success-primary); }

      .tb-card { position: relative; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); border-left: 3px solid var(--tb-accent, var(--dsw-alias-border-l2)); border-radius: 10px; padding: 9px 10px 8px; cursor: pointer; transition: border-color .14s ease, box-shadow .14s ease, transform .14s ease; }
      .tb-card:hover { border-color: var(--dsw-alias-border-l2); box-shadow: 0 2px 9px color-mix(in srgb, #000 10%, transparent); }
      .tb-card-todo { --tb-accent: var(--dsw-alias-state-idle-primary); }
      .tb-card-doing { --tb-accent: var(--dsw-alias-brand-primary); }
      .tb-card-review { --tb-accent: var(--dsw-alias-state-warn-primary); }
      .tb-card-accepted, .tb-card-merged { --tb-accent: var(--dsw-alias-state-success-primary); }
      .tb-card-dragging { opacity: .42; }
      .tb-card-drop { box-shadow: inset 0 2px 0 var(--dsw-alias-brand-primary); }
      .tb-card-top { display: flex; align-items: center; gap: 6px; margin-bottom: 3px; }
      .tb-key { font-size: 10px; font-weight: 700; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; letter-spacing: .02em; }
      .tb-key-lg { font-size: 11px; }
      .tb-labels { display: flex; gap: 3px; overflow: hidden; }
      .tb-label { font-size: 9.5px; padding: 0 5px; border-radius: 999px; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color: var(--dsw-alias-brand-primary); white-space: nowrap; }
      .tb-card-title { font-size: 12.5px; line-height: 17px; font-weight: 550; overflow-wrap: anywhere; }
      .tb-card-meta { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 6px; }
      .tb-card-foot { display: flex; align-items: center; gap: 4px; margin-top: 7px; padding-top: 6px; border-top: 1px dashed var(--dsw-alias-border-l1); }
      .tb-foot-note { font-size: 10px; color: var(--dsw-alias-label-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-card-actions { margin-left: auto; display: flex; gap: 4px; }
      .tb-mini { font: inherit; font-size: 10.5px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 6px; padding: 2px 6px; white-space: nowrap; }
      .tb-mini:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); }
      .tb-mini-play { color: var(--dsw-alias-brand-primary); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); }
      .tb-mini-stop { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent); }

      .tb-badge { display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; line-height: 15px; padding: 0 5px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1); white-space: nowrap; }
      .tb-badge-live { color: var(--dsw-alias-brand-primary); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); }
      .tb-badge-ok { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, transparent); }
      .tb-badge-warn { color: var(--dsw-alias-state-warn-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); }
      .tb-badge-danger { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
      .tb-badge-quiet { background: transparent; }
      .tb-pulse { width: 5px; height: 5px; border-radius: 50%; background: currentColor; animation: tb-pulse 1.2s ease-in-out infinite; flex: 0 0 auto; }
      @keyframes tb-pulse { 0%,100% { opacity: .35; transform: scale(.8); } 50% { opacity: 1; transform: scale(1.25); } }

      .tb-btn { font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 4px 10px; white-space: nowrap; transition: background-color .15s ease, border-color .15s ease, color .15s ease; }
      .tb-btn:hover:enabled { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); border-color: var(--dsw-alias-border-l2); }
      .tb-btn:disabled { opacity: .45; cursor: default; }
      .tb-btn-primary { background: var(--dsw-alias-brand-primary); border-color: transparent; color: var(--dsw-alias-label-primary-foreground, #fff); }
      .tb-btn-primary:hover:enabled { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 86%, #000); }
      .tb-btn-success { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, transparent); }
      .tb-btn-danger { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 38%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent); }
      .tb-btn-quiet { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary); }
      .tb-icon-btn { font: inherit; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 7px; border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); }
      .tb-icon-btn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
      .tb-icon-btn:disabled { opacity: .4; cursor: default; }
      .tb-link { font: inherit; cursor: pointer; border: 0; background: transparent; color: var(--dsw-alias-brand-primary); padding: 0; font-size: 10.5px; text-decoration: none; max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-link:hover { text-decoration: underline; }

      .tb-input, .tb-select, .tb-textarea { font: inherit; font-size: 12px; width: 100%; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; padding: 5px 8px; }
      .tb-input:focus, .tb-select:focus, .tb-textarea:focus { outline: 1px solid var(--dsw-alias-brand-primary); border-color: transparent; }
      .tb-textarea { resize: vertical; min-height: 54px; line-height: 18px; }
      .tb-select { cursor: pointer; }
      .tb-grow { flex: 1 1 auto; min-width: 0; }
      .tb-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
      .tb-field-label { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
      .tb-field-hint { font-size: 10px; color: var(--dsw-alias-label-secondary); opacity: .8; }
      .tb-two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .tb-inline { display: flex; gap: 6px; align-items: center; margin-top: 6px; flex-wrap: wrap; }
      .tb-session-row { align-items: flex-start; }
      .tb-inline-note { font-size: 11px; color: var(--dsw-alias-label-secondary); line-height: 17px; }

      .tb-picker { flex: 1 1 auto; min-width: 0; }
      .tb-picker-trigger { width: 100%; min-height: 33px; display: flex; align-items: center; gap: 6px; font: inherit; font-size: 12px; cursor: pointer; text-align: left; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; padding: 4px 9px; }
      .tb-picker-trigger:hover { border-color: color-mix(in srgb, var(--tb-indigo) 40%, var(--dsw-alias-border-l2)); }
      .tb-picker-open { border-color: var(--tb-indigo); }
      .tb-picker-value { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-picker-caret { font-size: 9px; color: var(--dsw-alias-label-secondary); }
      .tb-picker-disabled { cursor: default; border-color: color-mix(in srgb, var(--tb-indigo) 28%, var(--dsw-alias-border-l2)); background: color-mix(in srgb, var(--tb-indigo) 6%, var(--dsw-alias-bg-layer-2)); }
      .tb-picker-lock { flex: 0 0 auto; font-size: 9px; font-weight: 650; color: var(--tb-indigo); background: color-mix(in srgb, var(--tb-indigo) 10%, transparent); border-radius: 999px; padding: 1px 5px; }
      .tb-picker-panel { margin-top: 6px; padding: 7px; border: 1px solid color-mix(in srgb, var(--tb-indigo) 26%, var(--dsw-alias-border-l1)); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); box-shadow: 0 10px 24px -18px color-mix(in srgb, #000 40%, transparent); }
      .tb-picker-search { margin-bottom: 6px; min-height: 30px; }
      .tb-picker-list { max-height: 200px; overflow-y: auto; display: flex; flex-direction: column; gap: 1px; }
      .tb-picker-item { width: 100%; text-align: left; font: inherit; cursor: pointer; background: transparent; border: 0; border-radius: 7px; padding: 5px 7px; display: flex; flex-direction: column; gap: 1px; }
      .tb-picker-item:hover { background: var(--dsw-alias-bg-layer-2); }
      .tb-picker-item-on { background: color-mix(in srgb, var(--tb-indigo) 10%, transparent); }
      .tb-picker-item-title { font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-picker-item-meta { font-size: 9.5px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-picker-empty { padding: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary); }

      .tb-slash-editor { position: relative; }
      .tb-slash-menu { margin-top: 6px; padding: 6px; border: 1px solid color-mix(in srgb, var(--tb-indigo) 24%, var(--dsw-alias-border-l1)); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); box-shadow: 0 12px 26px -20px color-mix(in srgb, #000 45%, transparent); max-height: 260px; overflow-y: auto; }
      .tb-slash-group { padding: 4px 6px 3px; font-size: 9px; font-weight: 750; letter-spacing: .06em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
      .tb-slash-item { width: 100%; display: flex; flex-direction: column; gap: 1px; text-align: left; font: inherit; cursor: pointer; border: 0; background: transparent; border-radius: 7px; padding: 5px 7px; }
      .tb-slash-item:hover, .tb-slash-item-on { background: color-mix(in srgb, var(--tb-indigo) 10%, transparent); }
      .tb-slash-name { font-size: 11.5px; font-weight: 650; color: color-mix(in srgb, var(--tb-indigo) 78%, var(--dsw-alias-label-primary)); }
      .tb-slash-desc { font-size: 9.5px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-slash-empty { padding: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .tb-subtask-desc { margin-top: 6px; padding-left: 26px; }
      .tb-subtask-context-list { display: flex; flex-direction: column; gap: 4px; margin-top: 5px; padding-left: 26px; }
      .tb-subtask-context { display: flex; align-items: center; gap: 6px; font-size: 10px; color: var(--dsw-alias-label-secondary); }
      .tb-subtask-context input { width: 13px; height: 13px; accent-color: var(--tb-indigo); }
      .tb-subtask-context-note { font-style: normal; font-size: 9.5px; opacity: .75; }

      .tb-drawer-backdrop { position: fixed; inset: 0; z-index: 60; background: color-mix(in srgb, #000 30%, transparent); display: flex; justify-content: flex-end; }
      .tb-drawer { width: min(540px, 94vw); height: 100%; background: var(--dsw-alias-bg-base); border-left: 1px solid var(--dsw-alias-border-l2); box-shadow: -8px 0 30px color-mix(in srgb, #000 18%, transparent); display: flex; flex-direction: column; min-height: 0; }
      .tb-drawer-head { display: flex; align-items: center; gap: 10px; padding: 14px 18px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .tb-drawer-heading { display: flex; align-items: center; gap: 7px; min-width: 0; }
      .tb-drawer-status { font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .tb-drawer-head .tb-icon-btn { margin-left: auto; }
      .tb-drawer-body { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 18px 40px; }
      .tb-title-input { font: inherit; font-size: 18px; font-weight: 700; line-height: 24px; width: 100%; border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-primary); border-radius: 6px; padding: 3px 5px; }
      .tb-title-input:hover { border-color: var(--dsw-alias-border-l1); }
      .tb-title-input:focus { outline: none; border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-1); }
      .tb-action-row { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
      .tb-section { border-top: 1px solid var(--dsw-alias-border-l1); margin-top: 14px; padding-top: 12px; }
      .tb-section-title { margin: 0 0 8px; font-size: 12px; font-weight: 650; color: var(--dsw-alias-label-primary); }
      .tb-save-row { display: flex; justify-content: flex-end; }
      .tb-note { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 6px 9px; margin: 6px 0; }
      .tb-note-live { color: var(--dsw-alias-brand-primary); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent); }
      .tb-note-warn { color: var(--dsw-alias-state-warn-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 32%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent); }
      .tb-trigger-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
      .tb-trigger-text { font-size: 12px; font-weight: 550; }
      .tb-trigger-next { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
      .tb-schedule-grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 10px; }
      .tb-weekdays { display: flex; gap: 5px; flex-wrap: wrap; margin-bottom: 8px; }
      .tb-chip { font: inherit; font-size: 11px; cursor: pointer; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 999px; padding: 2px 8px; }
      .tb-chip-on { color: var(--dsw-alias-label-primary-foreground, #fff); background: var(--dsw-alias-brand-primary); border-color: transparent; }
      .tb-run-list { display: flex; flex-direction: column; gap: 4px; }
      .tb-run-row { display: flex; align-items: center; gap: 7px; font-size: 11px; padding: 3px 0; border-bottom: 1px dashed var(--dsw-alias-border-l1); }
      .tb-run-time { color: var(--dsw-alias-label-secondary); margin-left: auto; white-space: nowrap; }
      .tb-run-subtask { max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }
      .tb-run-dur { color: var(--dsw-alias-label-secondary); opacity: .8; white-space: nowrap; }
      .tb-run-error { color: var(--dsw-alias-state-error-primary); }
      .tb-danger-zone { margin-top: 22px; }

      .tb-modal-backdrop { position: fixed; inset: 0; z-index: 70; background: color-mix(in srgb, #000 34%, transparent); display: flex; align-items: center; justify-content: center; padding: 20px; }
      .tb-modal { width: min(580px, 100%); max-height: 88vh; overflow: auto; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; box-shadow: 0 20px 60px color-mix(in srgb, #000 28%, transparent); }
      .tb-modal-head { display: flex; align-items: flex-start; gap: 10px; padding: 16px 18px 6px; }
      .tb-modal-title { margin: 0; font-size: 15px; font-weight: 700; }
      .tb-modal-sub { margin-top: 2px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .tb-modal-head .tb-icon-btn { margin-left: auto; }
      .tb-modal-body { padding: 8px 18px 18px; }
      .tb-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
      .tb-switch { display: flex; align-items: center; gap: 8px; font-size: 12px; flex-wrap: wrap; }
      .tb-switch input { width: 14px; height: 14px; accent-color: var(--dsw-alias-brand-primary); }
      .tb-switch em { color: var(--dsw-alias-label-secondary); font-size: 10.5px; font-style: normal; }

      .tb-toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 90; background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; padding: 7px 14px; font-size: 12px; box-shadow: 0 8px 24px color-mix(in srgb, #000 20%, transparent); }
      .tb-warning { padding: 7px 22px; font-size: 11.5px; color: var(--dsw-alias-state-warn-primary); border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent); }
      .tb-first-run { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 7px 22px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
      .tb-first-run span { min-width: 0; flex: 1 1 320px; line-height: 17px; }
      .tb-empty-board { max-width: 460px; margin: 12vh auto 0; text-align: center; color: var(--dsw-alias-label-secondary); }
      .tb-empty-board h2 { margin: 0 0 6px; font-size: 18px; color: var(--dsw-alias-label-primary); }
      .tb-empty-board p { margin: 0 0 14px; font-size: 12.5px; line-height: 19px; }
      .tb-error-box { max-width: 460px; margin: 12vh auto 0; text-align: center; color: var(--dsw-alias-label-primary); }
      .tb-error-detail { margin: 8px 0 14px; font-size: 11.5px; color: var(--dsw-alias-state-error-primary); word-break: break-word; }
      .tb-loading { font-size: 12px; }

      /* ---- visual system: one accent per stage, one clear action per surface ---- */
      .tb-page {
        --tb-indigo: #4f46e5;
        --tb-blue: #3b82f6;
        --tb-amber: #f59e0b;
        --tb-emerald: #10b981;
        --tb-teal: #14b8a6;
        --tb-violet: #8b5cf6;
        --tb-slate: #64748b;
        --tb-rose: #f43f5e;
        --tb-accent: var(--tb-indigo);
        background:
          radial-gradient(900px 420px at 6% -12%, color-mix(in srgb, var(--tb-indigo) 10%, transparent), transparent 62%),
          radial-gradient(760px 380px at 100% -8%, color-mix(in srgb, var(--tb-emerald) 8%, transparent), transparent 60%),
          var(--dsw-alias-bg-base);
      }
      .tb-head { position: relative; align-items: center; gap: 14px; padding: 16px 24px 14px; background: color-mix(in srgb, var(--dsw-alias-bg-base) 78%, transparent); backdrop-filter: blur(10px); }
      .tb-head::after { content: ""; position: absolute; left: 24px; right: 24px; bottom: -1px; height: 1px; background: linear-gradient(90deg, var(--tb-indigo), var(--tb-violet) 45%, transparent 80%); opacity: .55; }
      .tb-heading { flex-direction: row; align-items: center; gap: 11px; }
      .tb-heading-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
      .tb-logo { width: 38px; height: 38px; border-radius: 11px; display: flex; align-items: center; justify-content: center; color: #fff; background: linear-gradient(135deg, var(--tb-indigo), var(--tb-violet)); box-shadow: 0 9px 22px -9px color-mix(in srgb, var(--tb-indigo) 72%, transparent); }
      .tb-title { font-size: 20px; line-height: 25px; font-weight: 750; letter-spacing: -.025em; }
      .tb-subtitle { font-size: 11.5px; letter-spacing: .005em; }
      .tb-head-actions { gap: 8px; }
      .tb-select, .tb-input, .tb-textarea { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); border-radius: 9px; }
      .tb-select { height: 34px; padding: 0 9px; }
      .tb-project-select { max-width: 218px; font-weight: 600; }
      .tb-btn { height: 34px; padding: 0 12px; border-radius: 10px; font-weight: 600; box-shadow: 0 1px 1px color-mix(in srgb, #000 6%, transparent); }
      .tb-btn-primary { background: linear-gradient(135deg, var(--tb-indigo), var(--tb-violet)); border-color: transparent; color: #fff; box-shadow: 0 10px 22px -12px color-mix(in srgb, var(--tb-indigo) 85%, transparent); }
      .tb-btn-primary:hover:enabled { background: linear-gradient(135deg, var(--tb-indigo), var(--tb-violet)); filter: brightness(1.08); }
      .tb-btn-cta { height: 36px; padding: 0 15px; font-weight: 700; }
      .tb-btn-ghost { background: transparent; border-color: var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); box-shadow: none; }
      .tb-btn-ghost:hover:enabled { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }

      .tb-summary { display: flex; gap: 12px; align-items: stretch; padding: 14px 24px 12px; }
      .tb-project-card { flex: 0 1 330px; min-width: 250px; display: flex; align-items: center; gap: 12px; padding: 11px 12px 11px 13px; border-radius: 14px; background: linear-gradient(135deg, color-mix(in srgb, var(--tb-indigo) 9%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1) 72%); border: 1px solid color-mix(in srgb, var(--tb-indigo) 20%, var(--dsw-alias-border-l1)); box-shadow: 0 1px 2px color-mix(in srgb, #000 5%, transparent), 0 14px 30px -24px color-mix(in srgb, var(--tb-indigo) 55%, transparent); }
      .tb-project-avatar { width: 40px; height: 40px; flex: 0 0 auto; border-radius: 12px; display: flex; align-items: center; justify-content: center; color: #fff; font-size: 12px; font-weight: 800; letter-spacing: .05em; background: linear-gradient(135deg, var(--tb-indigo), var(--tb-violet)); box-shadow: 0 8px 18px -9px color-mix(in srgb, var(--tb-indigo) 75%, transparent); }
      .tb-project-meta { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .tb-project-name { font-size: 14px; line-height: 19px; font-weight: 700; letter-spacing: -.01em; }
      .tb-project-dir { display: block; max-width: 100%; font-size: 10.5px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-project-settings { margin-left: auto; flex: 0 0 auto; }
      .tb-stats { flex: 1; min-width: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
      .tb-stat-card { position: relative; overflow: hidden; padding: 9px 12px 8px; border-radius: 14px; border: 1px solid color-mix(in srgb, var(--tb-accent) 28%, var(--dsw-alias-border-l1)); background: linear-gradient(145deg, color-mix(in srgb, var(--tb-accent) 16%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1) 76%); box-shadow: 0 1px 2px color-mix(in srgb, #000 4%, transparent); }
      .tb-stat-card::after { content: ""; position: absolute; right: -20px; top: -24px; width: 68px; height: 68px; border-radius: 50%; background: color-mix(in srgb, var(--tb-accent) 14%, transparent); pointer-events: none; }
      .tb-stat-card-todo { --tb-accent: var(--tb-slate); }
      .tb-stat-card-doing { --tb-accent: var(--tb-blue); }
      .tb-stat-card-review { --tb-accent: var(--tb-amber); }
      .tb-stat-card-merged { --tb-accent: var(--tb-emerald); }
      .tb-stat-label { position: relative; z-index: 1; display: flex; align-items: center; gap: 6px; font-size: 10px; font-weight: 700; letter-spacing: .055em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
      .tb-stat-value { position: relative; z-index: 1; display: block; margin-top: 2px; font-size: 25px; line-height: 29px; font-weight: 780; color: color-mix(in srgb, var(--tb-accent) 78%, var(--dsw-alias-label-primary)); font-variant-numeric: tabular-nums; letter-spacing: -.025em; }
      .tb-stat-card-hot { border-color: color-mix(in srgb, var(--tb-accent) 42%, var(--dsw-alias-border-l1)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--tb-accent) 10%, transparent), 0 1px 2px color-mix(in srgb, #000 4%, transparent); }

      .tb-focus { display: flex; align-items: center; gap: 10px; margin: 0 24px 12px; padding: 9px 12px; border-radius: 12px; background: linear-gradient(90deg, color-mix(in srgb, var(--tb-amber) 15%, var(--dsw-alias-bg-layer-1)), color-mix(in srgb, var(--tb-rose) 7%, var(--dsw-alias-bg-layer-1))); border: 1px solid color-mix(in srgb, var(--tb-amber) 34%, var(--dsw-alias-border-l1)); border-left: 3px solid var(--tb-amber); box-shadow: 0 8px 20px -18px color-mix(in srgb, var(--tb-amber) 75%, transparent); }
      .tb-focus-dot { width: 8px; height: 8px; flex: 0 0 auto; border-radius: 50%; background: var(--tb-amber); box-shadow: 0 0 0 4px color-mix(in srgb, var(--tb-amber) 18%, transparent); animation: tb-pulse 1.8s ease-in-out infinite; }
      .tb-focus-copy { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; min-width: 0; }
      .tb-focus-copy b { font-size: 12px; font-weight: 750; color: var(--dsw-alias-label-primary); }
      .tb-focus-copy span { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .tb-focus-btn { margin-left: auto; font: inherit; cursor: pointer; border: 0; border-radius: 8px; padding: 4px 12px; font-size: 11.5px; font-weight: 650; color: #fff; background: linear-gradient(135deg, #f59e0b, #d97706); box-shadow: 0 6px 14px -8px color-mix(in srgb, var(--tb-amber) 80%, transparent); }
      .tb-focus-btn:hover { filter: brightness(1.06); }

      .tb-scroll { padding: 12px 24px 38px; background: radial-gradient(760px 260px at 10% 0%, color-mix(in srgb, var(--tb-indigo) 5%, transparent), transparent 70%); }
      .tb-board { gap: 14px; }
      .tb-col { flex: 0 0 286px; width: 286px; border-radius: 16px; border: 1px solid color-mix(in srgb, var(--tb-accent) 22%, var(--dsw-alias-border-l1)); background: linear-gradient(180deg, color-mix(in srgb, var(--tb-accent) 9%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1) 150px); box-shadow: 0 1px 2px color-mix(in srgb, #000 4%, transparent), 0 22px 46px -40px color-mix(in srgb, var(--tb-accent) 65%, transparent); max-height: calc(100vh - 255px); }
      .tb-col::before { content: ""; height: 4px; flex: 0 0 4px; background: linear-gradient(90deg, var(--tb-accent), color-mix(in srgb, var(--tb-accent) 18%, transparent)); }
      .tb-col-todo { --tb-accent: var(--tb-slate); }
      .tb-col-doing { --tb-accent: var(--tb-blue); }
      .tb-col-review { --tb-accent: var(--tb-amber); }
      .tb-col-accepted { --tb-accent: var(--tb-teal); }
      .tb-col-merged { --tb-accent: var(--tb-emerald); }
      .tb-col-over { border-color: var(--tb-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--tb-accent) 17%, transparent), 0 22px 46px -34px color-mix(in srgb, var(--tb-accent) 60%, transparent); }
      .tb-col-attention { border-color: color-mix(in srgb, var(--tb-amber) 40%, var(--dsw-alias-border-l1)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--tb-amber) 12%, transparent), 0 22px 46px -38px color-mix(in srgb, var(--tb-amber) 65%, transparent); }
      .tb-col-attention::before { background: linear-gradient(90deg, var(--tb-amber), var(--tb-rose)); }
      .tb-col-head { padding: 11px 12px 5px; gap: 8px; background: linear-gradient(90deg, color-mix(in srgb, var(--tb-accent) 8%, transparent), transparent 78%); }
      .tb-col-icon { width: 22px; height: 22px; flex: 0 0 auto; border-radius: 7px; display: flex; align-items: center; justify-content: center; color: var(--tb-accent); background: color-mix(in srgb, var(--tb-accent) 14%, transparent); }
      .tb-col-icon svg { display: block; }
      .tb-col-icon .tb-dot { width: 8px; height: 8px; box-shadow: 0 0 0 3px color-mix(in srgb, var(--tb-accent) 15%, transparent); }
      .tb-col-title { font-size: 12.5px; font-weight: 700; letter-spacing: -.005em; }
      .tb-col-count { min-width: 20px; text-align: center; padding: 1px 6px; color: color-mix(in srgb, var(--tb-accent) 76%, var(--dsw-alias-label-primary)); background: color-mix(in srgb, var(--tb-accent) 13%, transparent); font-weight: 700; }
      .tb-col-add { color: var(--tb-accent); }
      .tb-col-add:hover { background: color-mix(in srgb, var(--tb-accent) 12%, transparent); }
      .tb-col-hint { padding: 0 12px 9px 42px; font-size: 10px; letter-spacing: .01em; opacity: .72; }
      .tb-col-body { padding: 6px 8px 10px; gap: 9px; }
      .tb-col-empty { border: 1px dashed color-mix(in srgb, var(--tb-accent) 34%, var(--dsw-alias-border-l2)); background: color-mix(in srgb, var(--tb-accent) 4%, transparent); border-radius: 12px; padding: 22px 10px; font-size: 11px; }

      .tb-card { border-radius: 12px; padding: 11px 11px 9px 12px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); border-left: 4px solid var(--tb-accent); box-shadow: 0 1px 2px color-mix(in srgb, #000 5%, transparent); transition: transform .16s ease, border-color .16s ease, box-shadow .16s ease; }
      .tb-card:hover { transform: translateY(-2px); border-color: color-mix(in srgb, var(--tb-accent) 38%, var(--dsw-alias-border-l1)); box-shadow: 0 12px 26px -18px color-mix(in srgb, var(--tb-accent) 65%, #000); }
      .tb-card-todo { --tb-accent: var(--tb-slate); }
      .tb-card-doing { --tb-accent: var(--tb-blue); }
      .tb-card-review { --tb-accent: var(--tb-amber); }
      .tb-card-accepted { --tb-accent: var(--tb-teal); }
      .tb-card-merged { --tb-accent: var(--tb-emerald); }
      .tb-card-live { border-color: color-mix(in srgb, var(--tb-accent) 38%, var(--dsw-alias-border-l1)); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tb-accent) 16%, transparent), 0 14px 30px -22px color-mix(in srgb, var(--tb-accent) 75%, transparent); }
      .tb-card-dragging { opacity: .38; transform: rotate(1.2deg) scale(.99); }
      .tb-card-drop { box-shadow: inset 0 3px 0 var(--tb-accent), 0 10px 24px -18px color-mix(in srgb, var(--tb-accent) 55%, transparent); }
      .tb-key { color: color-mix(in srgb, var(--tb-accent) 74%, var(--dsw-alias-label-primary)); background: color-mix(in srgb, var(--tb-accent) 11%, transparent); border-radius: 5px; padding: 1px 5px; font-size: 9.5px; font-weight: 800; letter-spacing: .03em; }
      .tb-key-lg { font-size: 10.5px; }
      .tb-label { font-size: 9.5px; font-weight: 600; color: color-mix(in srgb, var(--tb-accent) 74%, var(--dsw-alias-label-primary)); background: color-mix(in srgb, var(--tb-accent) 10%, transparent); }
      .tb-card-title { font-size: 13px; line-height: 18px; font-weight: 600; letter-spacing: -.012em; }
      .tb-card-meta { gap: 5px; margin-top: 7px; }
      .tb-card-foot { margin-top: 8px; padding-top: 7px; border-top-color: color-mix(in srgb, var(--tb-accent) 14%, var(--dsw-alias-border-l1)); }
      .tb-foot-note { font-size: 9.5px; letter-spacing: .01em; }
      .tb-mini { border-radius: 7px; font-weight: 600; }
      .tb-mini-play { color: var(--tb-accent); border-color: color-mix(in srgb, var(--tb-accent) 32%, transparent); background: color-mix(in srgb, var(--tb-accent) 9%, transparent); }
      .tb-mini-play:hover { background: color-mix(in srgb, var(--tb-accent) 16%, transparent); }
      .tb-dot-todo { background: var(--tb-slate); }
      .tb-dot-doing { background: var(--tb-blue); }
      .tb-dot-review { background: var(--tb-amber); }
      .tb-dot-accepted { background: var(--tb-teal); }
      .tb-dot-merged { background: var(--tb-emerald); }

      .tb-badge { padding: 1px 7px; border: 1px solid transparent; font-weight: 600; letter-spacing: .005em; background: color-mix(in srgb, var(--dsw-alias-label-secondary) 8%, transparent); }
      .tb-badge-live { color: var(--tb-blue); background: color-mix(in srgb, var(--tb-blue) 13%, transparent); }
      .tb-badge-ok { color: var(--tb-emerald); background: color-mix(in srgb, var(--tb-emerald) 13%, transparent); }
      .tb-badge-warn { color: var(--tb-amber); background: color-mix(in srgb, var(--tb-amber) 14%, transparent); }
      .tb-badge-danger { color: var(--tb-rose); background: color-mix(in srgb, var(--tb-rose) 12%, transparent); }
      .tb-badge-quiet { background: color-mix(in srgb, var(--dsw-alias-label-secondary) 7%, transparent); }

      .tb-drawer-backdrop { background: color-mix(in srgb, #0b1220 44%, transparent); backdrop-filter: blur(3px); }
      .tb-drawer { width: min(570px, 94vw); position: relative; border-left: 1px solid color-mix(in srgb, var(--tb-accent) 24%, var(--dsw-alias-border-l2)); box-shadow: -30px 0 80px -34px color-mix(in srgb, #000 55%, transparent); }
      .tb-drawer-todo { --tb-accent: var(--tb-slate); }
      .tb-drawer-doing { --tb-accent: var(--tb-blue); }
      .tb-drawer-review { --tb-accent: var(--tb-amber); }
      .tb-drawer-accepted { --tb-accent: var(--tb-teal); }
      .tb-drawer-merged { --tb-accent: var(--tb-emerald); }
      .tb-drawer-head { position: relative; padding: 17px 20px 12px; background: linear-gradient(180deg, color-mix(in srgb, var(--tb-accent) 8%, var(--dsw-alias-bg-base)), var(--dsw-alias-bg-base) 85%); }
      .tb-drawer-head::before { content: ""; position: absolute; inset: 0 0 auto; height: 3px; background: linear-gradient(90deg, var(--tb-accent), color-mix(in srgb, var(--tb-accent) 15%, transparent)); }
      .tb-drawer-body { padding: 14px 20px 48px; }
      .tb-title-input { font-size: 21px; line-height: 28px; font-weight: 750; letter-spacing: -.025em; }
      .tb-status-pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 700; color: color-mix(in srgb, var(--tb-accent) 74%, var(--dsw-alias-label-primary)); background: color-mix(in srgb, var(--tb-accent) 12%, transparent); border: 1px solid color-mix(in srgb, var(--tb-accent) 22%, transparent); }
      .tb-drawer-heading .tb-dot { width: 6px; height: 6px; }
      .tb-action-row { gap: 8px; margin: 10px 0 4px; }
      .tb-section { margin-top: 14px; padding: 13px 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 14px; background: var(--dsw-alias-bg-layer-1); }
      .tb-section-title { margin-bottom: 10px; font-size: 10.5px; font-weight: 800; letter-spacing: .065em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
      .tb-field-label { font-size: 10.5px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
      .tb-input, .tb-select { min-height: 33px; }
      .tb-textarea { line-height: 19px; }
      .tb-note { border-radius: 10px; }
      .tb-trigger-line { padding: 8px 10px; border-radius: 10px; background: color-mix(in srgb, var(--tb-accent) 6%, transparent); border: 1px solid color-mix(in srgb, var(--tb-accent) 16%, transparent); }
      .tb-run-row { padding: 5px 0; }
      .tb-modal { border-radius: 18px; box-shadow: 0 30px 90px -26px color-mix(in srgb, #0b1220 70%, transparent); }
      .tb-modal-head { position: relative; padding: 18px 20px 8px; background: linear-gradient(180deg, color-mix(in srgb, var(--tb-indigo) 7%, transparent), transparent); }
      .tb-modal-title { font-size: 16px; font-weight: 750; letter-spacing: -.015em; }
      .tb-modal-body { padding: 8px 20px 20px; }
      .tb-empty-board { padding: 34px 28px; border: 1px dashed color-mix(in srgb, var(--tb-indigo) 28%, var(--dsw-alias-border-l2)); border-radius: 18px; background: var(--dsw-alias-bg-layer-1); }

      .tb-card-progress { display: flex; align-items: center; gap: 7px; margin-top: 7px; }
      .tb-card-progress-label { font-size: 9.5px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
      .tb-mini-track { flex: 1; height: 4px; border-radius: 999px; overflow: hidden; background: color-mix(in srgb, var(--tb-accent) 13%, transparent); }
      .tb-mini-fill { display: block; height: 100%; border-radius: inherit; background: var(--tb-accent); }
      .tb-card-subtasks { display: flex; flex-direction: column; gap: 3px; margin-top: 6px; padding-top: 6px; border-top: 1px dashed color-mix(in srgb, var(--tb-accent) 15%, var(--dsw-alias-border-l1)); }
      .tb-card-subtask { --tb-sub-accent: var(--tb-slate); display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 10.5px; line-height: 15px; }
      .tb-card-subtask-doing { --tb-sub-accent: var(--tb-blue); }
      .tb-card-subtask-done { --tb-sub-accent: var(--tb-emerald); }
      .tb-card-subtask-dot { width: 6px; height: 6px; flex: 0 0 auto; border-radius: 50%; background: var(--tb-sub-accent); }
      .tb-card-subtask-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); }
      .tb-card-subtask-done .tb-card-subtask-title { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
      .tb-card-subtask-meta { flex: 0 0 auto; font-size: 9px; color: var(--dsw-alias-label-secondary); }
      .tb-card-subtask-more { padding-left: 11px; font-size: 9.5px; color: var(--dsw-alias-label-secondary); }

      .tb-subtask-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
      .tb-subtask-head .tb-section-title { margin: 0; }
      .tb-subtask-progress-text { margin-left: auto; font-size: 10px; color: var(--dsw-alias-label-secondary); }
      .tb-progress-track { height: 5px; border-radius: 999px; overflow: hidden; margin-bottom: 9px; background: color-mix(in srgb, var(--tb-indigo) 11%, transparent); }
      .tb-progress-fill { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--tb-indigo), var(--tb-violet)); }
      .tb-subtask-list { display: flex; flex-direction: column; gap: 8px; }
      .tb-subtask { --tb-sub-accent: var(--tb-slate); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); border-radius: 10px; padding: 8px 9px; }
      .tb-subtask-doing { --tb-sub-accent: var(--tb-blue); border-color: color-mix(in srgb, var(--tb-blue) 28%, var(--dsw-alias-border-l1)); }
      .tb-subtask-done { --tb-sub-accent: var(--tb-emerald); opacity: .82; }
      .tb-subtask-main { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .tb-subtask-status { width: 20px; height: 20px; flex: 0 0 auto; cursor: pointer; border-radius: 50%; border: 1.5px solid var(--tb-sub-accent); background: color-mix(in srgb, var(--tb-sub-accent) 9%, transparent); color: var(--tb-sub-accent); display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 800; padding: 0; }
      .tb-subtask-status-done { background: var(--tb-sub-accent); border-color: transparent; color: #fff; }
      .tb-subtask-title { flex: 1; min-width: 0; font: inherit; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary); background: transparent; border: 1px solid transparent; border-radius: 6px; padding: 3px 5px; }
      .tb-subtask-title:hover { border-color: var(--dsw-alias-border-l1); }
      .tb-subtask-title:focus { outline: none; border-color: var(--tb-indigo); background: var(--dsw-alias-bg-layer-1); }
      .tb-subtask-title-done { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
      .tb-subtask-tag { flex: 0 0 auto; font-size: 9.5px; font-weight: 600; color: var(--tb-sub-accent); background: color-mix(in srgb, var(--tb-sub-accent) 10%, transparent); border-radius: 999px; padding: 1px 6px; }
      .tb-subtask-runrow { display: flex; align-items: flex-start; gap: 6px; margin-top: 6px; padding-left: 26px; }
      .tb-subtask-runrow .tb-picker { flex: 1; min-width: 0; }
      .tb-subtask-runrow .tb-mini { flex: 0 0 auto; }
      .tb-subtask-runrow .tb-subtask-project { flex: 0 0 96px; width: 96px; min-height: 29px; height: 29px; font-size: 10px; padding: 0 4px; }
      .tb-subtask-delete { flex: 0 0 auto; font: inherit; font-size: 10px; cursor: pointer; border: 0; background: transparent; color: var(--dsw-alias-label-secondary); padding: 2px 4px; border-radius: 5px; }
      .tb-subtask-delete:hover { color: var(--tb-rose); background: color-mix(in srgb, var(--tb-rose) 9%, transparent); }
      .tb-subtask-sessions { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 6px; padding-left: 26px; }
      .tb-subtask-empty { font-size: 10px; color: var(--dsw-alias-label-secondary); }
      .tb-session-chip { display: inline-flex; align-items: center; border: 1px solid color-mix(in srgb, var(--tb-indigo) 22%, var(--dsw-alias-border-l1)); border-radius: 999px; background: color-mix(in srgb, var(--tb-indigo) 7%, transparent); overflow: hidden; }
      .tb-session-chip-name { font: inherit; font-size: 10px; cursor: pointer; border: 0; background: transparent; color: var(--dsw-alias-label-primary); padding: 2px 6px; max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tb-session-chip-name:hover { color: var(--tb-indigo); }
      .tb-session-chip-action, .tb-session-chip-remove { font: inherit; font-size: 10px; cursor: pointer; border: 0; background: transparent; color: var(--dsw-alias-label-secondary); padding: 2px 4px; display: inline-flex; align-items: center; }
      .tb-session-chip-action:hover { color: var(--tb-emerald); }
      .tb-session-chip-remove:hover { color: var(--tb-rose); }
      .tb-session-chip-out { opacity: .58; border-style: dashed; }
      .tb-subtask-link { flex: 1 1 100%; display: inline-flex; align-items: flex-start; gap: 4px; margin-left: 0; }
      .tb-subtask-link .tb-picker { flex: 1; }
      .tb-subtask-select { height: 25px; min-height: 25px; max-width: 190px; font-size: 10px; padding: 0 5px; }
      .tb-subtask-add { display: flex; align-items: center; gap: 6px; margin-top: 9px; }
      .tb-subtask-add .tb-input { flex: 1; min-height: 30px; }
      .tb-subtask-add .tb-btn { height: 30px; }

      @media (max-width: 1100px) {
        .tb-summary { flex-wrap: wrap; }
        .tb-project-card { flex: 1 1 100%; }
        .tb-stats { flex: 1 1 100%; }
      }
      @media (max-width: 760px) {
        .tb-head { padding: 13px 16px 11px; }
        .tb-head::after { left: 16px; right: 16px; }
        .tb-summary { padding: 12px 16px 10px; }
        .tb-focus { margin: 0 16px 10px; }
        .tb-scroll { padding: 12px 16px 30px; }
        .tb-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .tb-col { flex-basis: 264px; width: 264px; max-height: calc(100vh - 300px); }
      }
    `;

    function StyleSheet() {
      return h('style', { 'data-dsh-task-board': '' }, cssText);
    }

    function Shell(props) {
      return h(React.Fragment, null, h(StyleSheet), h(TaskBoardPage, props));
    }

    return {
      inject: ['slots', 'uiWorkspace'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: PANEL_ID },
          (props) => h(Shell, { ...props, ctx }),
        ));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 42, label: () => '任务看板' },
          (props) => h(BoardIcon, { ...props, size: 16 }),
        ));
      },
    };
  },
});
