// Client half of dsh-session-manager: a sidebar plugin entry ("会话管理",
// in the 插件 group of the left navigation) that opens a full main panel
// managing every session of the workspace — batch archive, restore, and
// true hiding (archive-based, so hidden sessions leave the sidebar too).
window.__ModuleLoader__.load({
  id: 'dsh-session-manager',
  factory(require) {
    const React = require('react');
    const { useState, useEffect, useMemo, useCallback } = React;
    const h = React.createElement;

    const API = '/api-session-manager';
    const HIDDEN_KEY = 'dsh-session-manager.hidden.v1';
    const SORT_KEY = 'dsh-session-manager.sort.v1';
    const GROUP_KEY = 'dsh-session-manager.group.v1';
    const PANEL_ID = 'session-manager';

    // ---- helpers ----

    function loadLocal(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch { return fallback; }
    }

    function saveLocal(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
    }

    function loadHidden() {
      const list = loadLocal(HIDDEN_KEY, []);
      return Array.isArray(list) ? list.filter((v) => typeof v === 'string') : [];
    }

    const fmtDateTime = (ms) => {
      if (typeof ms !== 'number' || ms <= 0) return '—';
      const d = new Date(ms);
      const now = new Date();
      const sameDay = d.toDateString() === now.toDateString();
      const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      if (sameDay) return `今天 ${hm}`;
      const sameYear = d.getFullYear() === now.getFullYear();
      const md = `${d.getMonth() + 1}月${d.getDate()}日`;
      return sameYear ? `${md} ${hm}` : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    };

    function relTime(ms) {
      if (typeof ms !== 'number' || ms <= 0) return '';
      const delta = Date.now() - ms;
      if (delta < 60_000) return '刚刚';
      if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
      if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
      if (delta < 30 * 86_400_000) return `${Math.floor(delta / 86_400_000)} 天前`;
      return '';
    }

    function baseName(path) {
      return typeof path === 'string' && path.length > 0 ? path.split('/').filter(Boolean).pop() ?? path : '';
    }

    function projectOf(row) {
      return baseName(row.cwd) || row.workspace?.title || '（无项目）';
    }

    // Stable per-project accent color (picked from a fixed pleasant palette).
    const PROJ_COLORS = ['#3b82f6', '#8b5cf6', '#10b981', '#f59e0b', '#ec4899', '#06b6d4', '#f97316', '#6366f1'];
    function projColorOf(name) {
      let hash = 0;
      for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
      return PROJ_COLORS[hash % PROJ_COLORS.length];
    }

    // ---- data access ----

    function postApi(body) {
      return fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then((res) => res.json());
    }

    function useSessionList(tick) {
      const [state, setState] = useState({ loading: true, error: null, value: null });
      useEffect(() => {
        let alive = true;
        setState((prev) => ({ loading: true, error: null, value: prev.value }));
        postApi({ action: 'list' })
          .then((payload) => {
            if (!alive) return;
            if (payload && payload.ok) setState({ loading: false, error: null, value: payload.value });
            else setState({ loading: false, error: (payload && payload.error) || 'unknown error', value: null });
          })
          .catch((error) => {
            if (alive) setState({ loading: false, error: String(error && error.message ? error.message : error), value: null });
          });
        return () => { alive = false; };
      }, [tick]);
      return state;
    }

    // ---- styles (scoped, theme-aware) ----

    const cssText = `
      .dsm-page { box-sizing: border-box; display: flex; flex-direction: column; height: 100%; min-height: 0; width: 100%; overflow: hidden; color: var(--dsw-alias-label-primary); font-size: 13px; background: var(--dsw-alias-bg-base); }
      .dsm-scroll { flex: 1; min-height: 0; overflow-y: auto; scrollbar-gutter: stable; }
      .dsm-inner { padding: 20px clamp(16px, 3cqi, 36px) 48px; display: flex; flex-direction: column; gap: 14px; }

      .dsm-head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; padding-bottom: 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); position: relative; }
      .dsm-head::before { content: ""; position: absolute; left: 0; bottom: -1px; width: 120px; height: 2px; border-radius: 2px; background: linear-gradient(90deg, #3b82f6, #8b5cf6 60%, transparent); }
      .dsm-title { margin: 0; font-size: 20px; font-weight: 700; line-height: 28px; letter-spacing: .01em; }
      .dsm-subtitle { color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .dsm-head-actions { margin-left: auto; display: flex; gap: 8px; align-items: center; }

      .dsm-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
      @container dsm (width <= 720px) { .dsm-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      .dsm-stat { box-sizing: border-box; position: relative; overflow: hidden; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); border-radius: 12px; padding: 10px 14px; display: flex; flex-direction: column; gap: 2px; transition: border-color .15s ease, box-shadow .15s ease; }
      .dsm-stat::before { content: ""; position: absolute; inset: 0 auto 0 0; width: 3px; background: var(--dsm-accent, var(--dsw-alias-border-l2)); }
      .dsm-stat::after { content: ""; position: absolute; top: -30px; right: -30px; width: 60px; height: 60px; border-radius: 50%; background: color-mix(in srgb, var(--dsm-accent, transparent) 10%, transparent); pointer-events: none; }
      .dsm-stat:hover { border-color: color-mix(in srgb, var(--dsm-accent, var(--dsw-alias-border-l2)) 45%, transparent); }
      .dsm-stat b { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--dsm-accent, var(--dsw-alias-label-primary)); }
      .dsm-stat span { color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dsm-stat-blue { --dsm-accent: #3b82f6; }
      .dsm-stat-green { --dsm-accent: #10b981; }
      .dsm-stat-amber { --dsm-accent: #f59e0b; }
      .dsm-stat-violet { --dsm-accent: #8b5cf6; }

      .dsm-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .dsm-chips { display: flex; gap: 6px; flex-wrap: wrap; }
      .dsm-chip { font: inherit; cursor: pointer; white-space: nowrap; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 999px; padding: 3px 12px; font-size: 12px; display: inline-flex; align-items: baseline; gap: 5px; transition: background-color .15s ease, color .15s ease, border-color .15s ease; }
      .dsm-chip:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsm-chip-on, .dsm-chip-on:hover { background: var(--dsw-alias-button-primary-fill, #3b82f6); border-color: transparent; color: var(--dsw-alias-label-primary-foreground, #fff); }
      .dsm-chip-n { font-size: 10px; opacity: .7; font-variant-numeric: tabular-nums; }
      .dsm-search { font: inherit; flex: 0 1 220px; min-width: 130px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 4px 10px; font-size: 12px; }
      .dsm-search:focus { outline: 1px solid var(--dsw-alias-brand-primary, #3b82f6); }
      .dsm-search::placeholder { color: var(--dsw-alias-label-tertiary); }
      .dsm-select { font: inherit; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 4px 8px; font-size: 12px; cursor: pointer; }
      .dsm-toggle { font: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 8px; padding: 4px 10px; font-size: 12px; white-space: nowrap; }
      .dsm-toggle:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
      .dsm-toggle-on { color: var(--dsw-alias-brand-primary, #3b82f6); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 8%, transparent); }

      .dsm-btn { font: inherit; cursor: pointer; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 4px 12px; font-size: 12px; line-height: 18px; white-space: nowrap; transition: background-color .15s ease, border-color .15s ease, color .15s ease, box-shadow .15s ease; }
      .dsm-btn:hover:enabled { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l4, var(--dsw-alias-border-l2)); }
      .dsm-btn:disabled { opacity: .45; cursor: default; }
      .dsm-btn-primary { background: linear-gradient(135deg, #3b82f6, #6366f1); border-color: transparent; color: #fff; box-shadow: 0 1px 4px color-mix(in srgb, #3b82f6 35%, transparent); }
      .dsm-btn-primary:hover:enabled { filter: brightness(1.07); background: linear-gradient(135deg, #3b82f6, #6366f1); }
      .dsm-btn-success { color: #059669; border-color: color-mix(in srgb, #10b981 40%, transparent); background: color-mix(in srgb, #10b981 10%, transparent); }
      .dsm-btn-success:hover:enabled { background: color-mix(in srgb, #10b981 18%, transparent); border-color: color-mix(in srgb, #10b981 60%, transparent); color: #047857; }
      .dsm-btn-danger { color: #dc2626; border-color: color-mix(in srgb, #ef4444 40%, transparent); background: color-mix(in srgb, #ef4444 8%, transparent); }
      .dsm-btn-danger:hover:enabled { background: color-mix(in srgb, #ef4444 16%, transparent); border-color: color-mix(in srgb, #ef4444 60%, transparent); }

      .dsm-selection { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; border: 1px solid color-mix(in srgb, #6366f1 45%, transparent); background: linear-gradient(90deg, color-mix(in srgb, #3b82f6 10%, transparent), color-mix(in srgb, #8b5cf6 8%, var(--dsw-alias-bg-layer-1))); border-radius: 10px; padding: 6px 12px; box-shadow: 0 1px 6px color-mix(in srgb, #3b82f6 14%, transparent); }
      .dsm-selection b { font-variant-numeric: tabular-nums; color: #4f6ef7; }

      .dsm-table-wrap { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
      table.dsm-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .dsm-table thead th { position: sticky; top: 0; z-index: 1; text-align: left; font-weight: 650; font-size: 11px; letter-spacing: .03em; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); border-bottom: 1px solid var(--dsw-alias-border-l2); padding: 8px 12px; white-space: nowrap; }
      .dsm-table tbody td { border-bottom: 1px solid var(--dsw-alias-border-l1); padding: 8px 12px; vertical-align: middle; }
      .dsm-table tbody tr:last-child td { border-bottom: 0; }
      .dsm-table tbody tr { transition: background-color .12s ease, box-shadow .12s ease; }
      .dsm-table tbody tr:hover { background: var(--dsw-alias-interactive-bg-hover); box-shadow: inset 2px 0 0 #3b82f6; }
      .dsm-table tbody tr.dsm-row-selected { background: color-mix(in srgb, #3b82f6 10%, transparent); box-shadow: inset 2px 0 0 #3b82f6; }
      .dsm-table tbody tr.dsm-row-archived { opacity: .78; }
      .dsm-group-row td { background: color-mix(in srgb, #6366f1 6%, var(--dsw-alias-bg-layer-2)); padding: 5px 12px; }
      .dsm-group-name { display: inline-flex; align-items: baseline; gap: 8px; font-weight: 650; font-size: 12px; color: #4f6ef7; }
      .dsm-group-n { color: var(--dsw-alias-label-secondary); font-weight: 400; font-size: 11px; font-variant-numeric: tabular-nums; }
      .dsm-title-cell { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .dsm-run-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: #10b981; box-shadow: 0 0 0 3px color-mix(in srgb, #10b981 22%, transparent); animation: dsm-pulse 1.6s ease-in-out infinite; }
      @keyframes dsm-pulse { 0%, 100% { opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, #10b981 22%, transparent); } 50% { opacity: .55; box-shadow: 0 0 0 6px color-mix(in srgb, #10b981 8%, transparent); } }
      .dsm-run-dot-idle { background: var(--dsw-alias-border-l2); animation: none; }
      .dsm-session-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      .dsm-session-id { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; font-family: var(--ds-font-family-code, ui-monospace, Menlo, monospace); }
      .dsm-badge { flex: none; font-size: 10px; font-weight: 600; line-height: 1.6; border-radius: 999px; padding: 0 8px; white-space: nowrap; }
      .dsm-badge-archived { color: #64748b; border: 1px solid color-mix(in srgb, #64748b 40%, transparent); background: color-mix(in srgb, #64748b 10%, transparent); }
      .dsm-badge-hidden { color: #b45309; border: 1px solid color-mix(in srgb, #f59e0b 45%, transparent); background: color-mix(in srgb, #f59e0b 14%, transparent); }
      .dsm-badge-sub { color: #2563eb; border: 1px solid color-mix(in srgb, #3b82f6 40%, transparent); background: color-mix(in srgb, #3b82f6 10%, transparent); }
      .dsm-cwd { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .dsm-cwd-name { font-family: var(--ds-font-family-code, ui-monospace, Menlo, monospace); font-size: 11px; font-weight: 600; color: var(--dsm-proj-color, var(--dsw-alias-label-primary)); background: color-mix(in srgb, var(--dsm-proj-color, var(--dsw-alias-label-secondary)) 12%, transparent); border: 1px solid color-mix(in srgb, var(--dsm-proj-color, var(--dsw-alias-border-l2)) 30%, transparent); border-radius: 999px; padding: 1px 9px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 160px; }
      .dsm-ws { color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 120px; }
      .dsm-time { display: flex; flex-direction: column; gap: 1px; white-space: nowrap; }
      .dsm-time b { font-weight: 500; font-variant-numeric: tabular-nums; }
      .dsm-time span { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; }
      .dsm-row-actions { display: flex; gap: 4px; justify-content: flex-end; }
      .dsm-icon-btn { font: inherit; cursor: pointer; border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 6px; padding: 2px 7px; font-size: 12px; white-space: nowrap; }
      .dsm-icon-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsm-icon-btn-archive:hover { color: var(--dsw-alias-state-warn-primary, #f59e0b); }
      .dsm-icon-btn-restore:hover { color: var(--dsw-alias-state-success-primary, #22c55e); }

      .dsm-state { padding: 40px 0; text-align: center; color: var(--dsw-alias-label-secondary); }
      .dsm-state-error { color: var(--dsw-alias-state-error-primary, #e5484d); }
      .dsm-empty-icon { font-size: 28px; display: block; margin-bottom: 8px; opacity: .6; }
      .dsm-foot { color: var(--dsw-alias-label-tertiary); font-size: 11px; display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
      .dsm-spin { display: inline-block; width: 12px; height: 12px; border: 2px solid var(--dsw-alias-border-l2); border-top-color: var(--dsw-alias-brand-primary, #3b82f6); border-radius: 50%; animation: dsm-rotate .8s linear infinite; vertical-align: -2px; margin-right: 6px; }
      @keyframes dsm-rotate { to { transform: rotate(360deg); } }
      .dsm-cb { accent-color: var(--dsw-alias-brand-primary, #3b82f6); cursor: pointer; }
    `;

    // ---- components ----

    function StatusBadges({ row, hiddenSet }) {
      const badges = [];
      if (hiddenSet.has(row.id)) badges.push(h('span', { key: 'h', className: 'dsm-badge dsm-badge-hidden' }, '已隐藏'));
      else if (row.archived) badges.push(h('span', { key: 'a', className: 'dsm-badge dsm-badge-archived' }, '已归档'));
      if (row.origin === 'subagent') badges.push(h('span', { key: 's', className: 'dsm-badge dsm-badge-sub' }, '子代理'));
      return badges.length > 0 ? h('span', { style: { display: 'inline-flex', gap: 4 } }, badges) : null;
    }

    const SORTS = [
      ['updated', '最近活动'],
      ['created', '创建时间'],
      ['project', '项目'],
      ['workspace', '工作区'],
      ['title', '标题'],
    ];

    function SessionManagerView(props) {
      const [tick, setTick] = useState(0);
      const [filter, setFilter] = useState('all'); // all | active | archived | hidden
      const [query, setQuery] = useState('');
      const [sort, setSort] = useState(() => loadLocal(SORT_KEY, 'updated'));
      const [groupByProject, setGroupByProject] = useState(() => loadLocal(GROUP_KEY, false) === true);
      const [selected, setSelected] = useState(() => new Set());
      const [hiddenList, setHiddenList] = useState(loadHidden);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);

      const list = useSessionList(tick);
      const hiddenSet = useMemo(() => new Set(hiddenList), [hiddenList]);

      const rows = list.value && Array.isArray(list.value.items) ? list.value.items : [];
      const visibleRows = useMemo(() => rows.filter((row) => !hiddenSet.has(row.id)), [rows, hiddenSet]);

      const counts = useMemo(() => ({
        all: visibleRows.length,
        active: visibleRows.filter((r) => !r.archived).length,
        archived: visibleRows.filter((r) => r.archived).length,
        hidden: rows.length - visibleRows.length,
      }), [rows, visibleRows]);

      const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        let base = visibleRows;
        if (filter === 'active') base = base.filter((r) => !r.archived);
        else if (filter === 'archived') base = base.filter((r) => r.archived && !hiddenSet.has(r.id));
        else if (filter === 'hidden') base = rows.filter((r) => hiddenSet.has(r.id));
        if (q.length > 0) {
          base = base.filter((r) => r.title.toLowerCase().includes(q)
            || (r.cwd ?? '').toLowerCase().includes(q)
            || (r.workspace?.title ?? '').toLowerCase().includes(q)
            || r.id.toLowerCase().includes(q));
        }
        const sorters = {
          updated: (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
          created: (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0),
          project: (a, b) => projectOf(a).localeCompare(projectOf(b), 'zh-Hans-CN') || (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
          workspace: (a, b) => (a.workspace?.title ?? '').localeCompare(b.workspace?.title ?? '', 'zh-Hans-CN') || (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
          title: (a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'),
        };
        return [...base].sort(sorters[sort] ?? sorters.updated);
      }, [rows, visibleRows, filter, query, sort, hiddenSet]);

      const groups = useMemo(() => {
        if (!groupByProject) return null;
        const map = new Map();
        for (const row of filtered) {
          const key = projectOf(row);
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(row);
        }
        return [...map.entries()].map(([name, items]) => ({
          name,
          items,
          latest: Math.max(...items.map((r) => r.updatedAt ?? 0)),
        })).sort((a, b) => b.latest - a.latest);
      }, [filtered, groupByProject]);

      const flash = useCallback((text) => {
        setNotice({ text, at: Date.now() });
        window.setTimeout(() => {
          setNotice((prev) => (prev !== null && Date.now() - prev.at >= 3800 ? null : prev));
        }, 4000);
      }, []);

      const refresh = useCallback(() => setTick((t) => t + 1), []);

      const removeFromHidden = useCallback((ids) => {
        setHiddenList((prev) => {
          const drop = new Set(ids);
          const next = prev.filter((id) => !drop.has(id));
          saveLocal(HIDDEN_KEY, next);
          return next;
        });
      }, []);

      const runBatch = useCallback(async (action, ids, successText) => {
        if (ids.length === 0) return;
        setBusy(true);
        try {
          const payload = await postApi({ action, ids });
          if (payload && payload.ok) {
            const value = payload.value ?? {};
            const failed = Array.isArray(value.results) ? value.results.filter((r) => !r.ok) : [];
            if (failed.length > 0) flash(`${successText}：成功 ${value.okCount ?? '?'} 项，失败 ${value.failedCount ?? failed.length} 项（${failed[0].error ?? ''}）`);
            else flash(`${successText} ${ids.length} 项会话`);
          } else {
            flash(`操作失败：${(payload && payload.error) || 'unknown'}`);
          }
        } catch (error) {
          flash(`操作失败：${String(error && error.message ? error.message : error)}`);
        } finally {
          setBusy(false);
          setSelected(new Set());
          refresh();
        }
      }, [flash, refresh]);

      // True hiding: archive writes the workspace-global archive set, so the
      // session leaves the sidebar and every grouping surface as well; the
      // local list just remembers which entries were hidden from here.
      const hideIds = useCallback(async (ids) => {
        await runBatch('archive', ids, '已隐藏（外部也不可见）');
        setHiddenList((prev) => {
          const next = [...prev];
          for (const id of ids) if (!next.includes(id)) next.push(id);
          saveLocal(HIDDEN_KEY, next);
          return next;
        });
      }, [runBatch]);

      const restoreIds = useCallback(async (ids) => {
        await runBatch('unarchive', ids, '已恢复');
        removeFromHidden(ids);
      }, [runBatch, removeFromHidden]);

      const unhideAll = useCallback(async () => {
        await restoreIds(hiddenList);
        flash(`已恢复显示全部 ${hiddenList.length} 项隐藏会话`);
      }, [hiddenList, restoreIds, flash]);

      const openSession = useCallback((id) => {
        try {
          const workspace = typeof props?.ctx?.get === 'function' ? props.ctx.get('uiWorkspace') : null;
          const open = workspace && typeof workspace.openSession === 'function' ? workspace.openSession : null;
          if (open) open.call(workspace, id);
          else flash('当前客户端未提供 openSession 服务');
        } catch (error) {
          flash(`打开失败：${String(error && error.message ? error.message : error)}`);
        }
      }, [props, flash]);

      const toggleSelect = useCallback((id) => {
        setSelected((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id); else next.add(id);
          return next;
        });
      }, []);

      const allShownSelected = filtered.length > 0 && filtered.every((r) => selected.has(r.id));
      const toggleSelectAll = useCallback(() => {
        setSelected((prev) => {
          if (filtered.length > 0 && filtered.every((r) => prev.has(r.id))) {
            const next = new Set(prev);
            for (const r of filtered) next.delete(r.id);
            return next;
          }
          const next = new Set(prev);
          for (const r of filtered) next.add(r.id);
          return next;
        });
      }, [filtered]);

      const selectedIds = useMemo(() => [...selected], [selected]);

      const chip = (key, label) => h('button', {
        key,
        className: `dsm-chip${filter === key ? ' dsm-chip-on' : ''}`,
        onClick: () => setFilter(key),
      }, label, h('span', { className: 'dsm-chip-n' }, counts[key]));

      const stat = (label, value, color) => h('div', { key: label, className: `dsm-stat dsm-stat-${color}` },
        h('b', null, String(value)), h('span', null, label));

      const headCheckbox = h('input', {
        type: 'checkbox', className: 'dsm-cb', checked: allShownSelected,
        ref: (el) => { if (el) el.indeterminate = selected.size > 0 && !allShownSelected; },
        onChange: toggleSelectAll,
        title: '全选 / 取消全选（当前筛选结果）',
      });

      const renderRow = (row) => {
        const isHidden = hiddenSet.has(row.id);
        return h('tr', {
          key: row.id,
          className: `dsm-table-row${selected.has(row.id) ? ' dsm-row-selected' : ''}${row.archived ? ' dsm-row-archived' : ''}`,
        },
          h('td', null, h('input', {
            type: 'checkbox', className: 'dsm-cb', checked: selected.has(row.id),
            onChange: () => toggleSelect(row.id),
          })),
          h('td', null,
            h('div', { className: 'dsm-title-cell' },
              h('i', { className: `dsm-run-dot${row.live ? '' : ' dsm-run-dot-idle'}`, title: row.live ? '运行中' : '空闲' }),
              h('span', { className: 'dsm-session-title', title: row.title }, row.title || '（未命名会话）'),
              h(StatusBadges, { row, hiddenSet })),
            h('div', { className: 'dsm-session-id' }, row.id)),
          h('td', null,
            h('div', { className: 'dsm-cwd', title: row.cwd ?? '' },
              row.cwd
                ? h('span', { className: 'dsm-cwd-name', style: { '--dsm-proj-color': projColorOf(projectOf(row)) } }, baseName(row.cwd))
                : h('span', { className: 'dsm-cwd-name', style: { opacity: .5 } }, '无目录'))),
          h('td', null, h('span', { className: 'dsm-ws', title: row.workspace?.title ?? '' }, row.workspace?.title ?? '—')),
          h('td', null,
            h('div', { className: 'dsm-time' },
              h('b', null, fmtDateTime(row.updatedAt)),
              h('span', null, relTime(row.updatedAt)))),
          h('td', null,
            h('div', { className: 'dsm-row-actions' },
              h('button', { className: 'dsm-icon-btn', title: '在会话列表中打开该会话', onClick: () => openSession(row.id) }, '打开'),
              row.archived
                ? h('button', {
                    className: 'dsm-icon-btn dsm-icon-btn-restore', disabled: busy,
                    title: '从归档恢复到工作区（同时取消隐藏）', onClick: () => restoreIds([row.id]),
                  }, '恢复')
                : h('button', {
                    className: 'dsm-icon-btn dsm-icon-btn-archive', disabled: busy,
                    title: '归档（运行中的任务会被停止）',
                    onClick: () => runBatch('archive', [row.id], '已归档'),
                  }, '归档'),
              !isHidden && !row.archived
                ? h('button', {
                    className: 'dsm-icon-btn', disabled: busy,
                    title: '隐藏：从工作区侧栏与本列表同时移除（等价归档并记忆），可在"已隐藏"中恢复',
                    onClick: () => hideIds([row.id]),
                  }, '隐藏')
                : null)));
      };

      const groupHeader = (name, n) => h('tr', { key: `g:${name}`, className: 'dsm-group-row' },
        h('td', { colSpan: 6 }, h('span', { className: 'dsm-group-name' },
          h('i', { style: { display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: projColorOf(name), marginRight: 7, verticalAlign: '1px' } }),
          name, h('span', { className: 'dsm-group-n' }, `${n} 项`))));

      const tableBody = groups !== null
        ? groups.flatMap((group) => [groupHeader(group.name, group.items.length), ...group.items.map(renderRow)])
        : filtered.map(renderRow);

      const emptyState = list.loading && rows.length === 0
        ? h('div', { className: 'dsm-state' }, h('span', { className: 'dsm-spin' }), '正在加载会话…')
        : list.error !== null
          ? h('div', { className: 'dsm-state dsm-state-error' }, `加载失败：${list.error}`)
          : filtered.length === 0
            ? h('div', { className: 'dsm-state' },
                h('span', { className: 'dsm-empty-icon' }, '🗂️'),
                query.length > 0 ? '没有匹配的会话' : (filter === 'archived' ? '暂无已归档会话' : (filter === 'hidden' ? '暂无隐藏会话' : '暂无会话')))
            : null;

      return h('div', { className: 'dsm-page' },
        h('style', null, cssText),
        h('div', { className: 'dsm-scroll' },
          h('div', { className: 'dsm-inner' },

            // Header
            h('div', { className: 'dsm-head' },
              h('h1', { className: 'dsm-title' }, '会话管理'),
              h('span', { className: 'dsm-subtitle' }, '工作区全部会话 · 批量归档 / 恢复 / 隐藏'),
              h('div', { className: 'dsm-head-actions' },
                busy ? h('span', { className: 'dsm-subtitle' }, h('span', { className: 'dsm-spin' }), '处理中…') : null,
                notice !== null ? h('span', { className: 'dsm-subtitle', style: { color: 'var(--dsw-alias-brand-primary, #3b82f6)' } }, notice.text) : null,
                h('button', { className: 'dsm-btn', onClick: refresh, disabled: busy, title: '重新读取会话列表' }, '刷新'))),

            // Stat cards
            h('div', { className: 'dsm-stats' },
              stat('全部会话', counts.all, 'blue'),
              stat('进行中 / 活跃', counts.active, 'green'),
              stat('已归档', counts.archived, 'amber'),
              stat('已隐藏（外部不可见）', counts.hidden, 'violet')),

            // Toolbar
            h('div', { className: 'dsm-toolbar' },
              h('div', { className: 'dsm-chips' },
                chip('all', '全部'), chip('active', '活跃'), chip('archived', '已归档'), chip('hidden', '已隐藏')),
              h('input', {
                className: 'dsm-search', type: 'search', placeholder: '搜索标题 / 目录 / 工作区 / ID…',
                value: query, onChange: (e) => setQuery(e.target.value),
              }),
              h('select', {
                className: 'dsm-select', value: sort, title: '排序方式',
                onChange: (e) => { const v = e.target.value; setSort(v); saveLocal(SORT_KEY, v); },
              }, SORTS.map(([key, label]) => h('option', { key, value: key }, label))),
              h('button', {
                className: `dsm-toggle${groupByProject ? ' dsm-toggle-on' : ''}`,
                title: '按项目（工作目录）分组显示', onClick: () => {
                  setGroupByProject((prev) => { saveLocal(GROUP_KEY, !prev); return !prev; });
                },
              }, '📁 按项目分组'),
              counts.hidden > 0
                ? h('button', { className: 'dsm-btn dsm-btn-success', disabled: busy, onClick: unhideAll, title: '恢复全部隐藏会话到工作区' }, `恢复隐藏（${counts.hidden}）`)
                : null),

            // Batch action bar
            selected.size > 0
              ? h('div', { className: 'dsm-selection' },
                  h('span', null, '已选 ', h('b', null, String(selected.size)), ' 项'),
                  h('button', {
                    className: 'dsm-btn dsm-btn-primary', disabled: busy,
                    title: '批量归档：从工作区分组界面隐藏，运行中的任务将被停止',
                    onClick: () => runBatch('archive', selectedIds, '已归档'),
                  }, '📦 批量归档'),
                  h('button', {
                    className: 'dsm-btn dsm-btn-success', disabled: busy,
                    title: '批量恢复已归档的会话',
                    onClick: () => restoreIds(selectedIds),
                  }, '📤 批量恢复'),
                  h('button', {
                    className: 'dsm-btn', disabled: busy,
                    title: '批量隐藏：从侧栏与本列表同时移除（等价归档并记忆）',
                    onClick: () => hideIds(selectedIds),
                  }, '🙈 批量隐藏'),
                  h('button', { className: 'dsm-btn', onClick: () => setSelected(new Set()) }, '清除选择'))
              : null,

            // Table
            h('div', { className: 'dsm-table-wrap' },
              emptyState ?? h('table', { className: 'dsm-table' },
                h('thead', null,
                  h('tr', null,
                    h('th', { style: { width: 32 } }, headCheckbox),
                    h('th', null, '会话'),
                    h('th', null, '工作目录'),
                    h('th', null, '工作区'),
                    h('th', null, '最近活动'),
                    h('th', { style: { width: 170 } }, '操作'))),
                h('tbody', null, tableBody))),

            // Footer
            h('div', { className: 'dsm-foot' },
              h('span', null, `显示 ${filtered.length} / 共 ${rows.length} 项${counts.hidden > 0 ? `（另有 ${counts.hidden} 项已隐藏）` : ''} · 排序：${(SORTS.find(([k]) => k === sort) ?? SORTS[0])[1]}${groupByProject ? ' · 按项目分组' : ''}`),
              h('span', null, typeof list.value?.asOf === 'number' ? `数据截至 ${new Date(list.value.asOf).toLocaleTimeString()}` : '')))));
    }

    function StackIcon(props) {
      const size = (props && props.size) || 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M12 3 3 8l9 5 9-5-9-5Z' }),
        h('path', { d: 'm3 12.5 9 5 9-5' }),
        h('path', { d: 'm3 17 9 5 9-5' }));
    }

    return {
      inject: ['slots', 'uiWorkspace'],
      apply(ctx) {
        // `main` first: the sidebar dispatches layout.selectPanel(id) and that
        // call throws when no `main` entry claims the id yet.
        ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: PANEL_ID },
          (props) => h(SessionManagerView, { ...props, ctx }),
        ));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 45, label: () => '会话管理' },
          (props) => h(StackIcon, props),
        ));
      },
    };
  },
});
