// Client half of dsh-session-manager: a sidebar plugin entry ("会话管理",
// in the 插件 group of the left navigation) that opens a full main panel
// managing every session of the workspace — batch archive, restore, and
// true hiding (archive-based, so hidden sessions leave the sidebar too).
window.__ModuleLoader__.load({
  id: 'dsh-session-manager',
  factory(require) {
    const React = require('react');
    const { useState, useEffect, useMemo, useCallback, useRef } = React;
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

    // A running Host half keeps the actions it had when the app started. When
    // a newer client asks for `detail` / `move` before a restart, say so
    // instead of surfacing the raw "unknown action" text.
    function explainHostError(message) {
      const text = typeof message === 'string' ? message : String(message ?? '');
      return text.includes('unknown action')
        ? 'Host 半已更新，重启 DeepSeek Harness 后可用'
        : text;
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
            else setState({ loading: false, error: explainHostError((payload && payload.error) || 'unknown error'), value: null });
          })
          .catch((error) => {
            if (alive) setState({ loading: false, error: String(error && error.message ? error.message : error), value: null });
          });
        return () => { alive = false; };
      }, [tick]);

      // Full-log fallback titles are deliberately separate from the initial
      // list. This keeps first paint independent of history size.
      const hydrate = useCallback((ids) => {
        if (!Array.isArray(ids) || ids.length === 0) return;
        postApi({ action: 'metadata', ids }).then((payload) => {
          if (!payload?.ok || !Array.isArray(payload.value?.items)) return;
          const byId = new Map(payload.value.items.map((item) => [item.id, item]));
          setState((prev) => {
            if (!prev.value?.items) return prev;
            const items = prev.value.items.map((row) => {
              const item = byId.get(row.id);
              return item ? { ...row, ...item, updatedAt: item.updatedAt ?? row.updatedAt } : row;
            });
            return { ...prev, value: { ...prev.value, items } };
          });
        }).catch(() => { /* background enrichment is best effort */ });
      }, []);
      return { ...state, hydrate };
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
      .dsm-group-row.dsm-drop-target td { background: color-mix(in srgb, #3b82f6 16%, var(--dsw-alias-bg-layer-2)); box-shadow: inset 0 0 0 2px #3b82f6; }
      .dsm-group-row.dsm-drop-target .dsm-group-name { color: #2563eb; }
      .dsm-table tbody tr.dsm-row-dragging { opacity: .45; }
      .dsm-table tbody tr.dsm-row-droppable { box-shadow: inset 0 0 0 2px color-mix(in srgb, #3b82f6 55%, transparent); }
      .dsm-drag-hint { display: flex; align-items: center; gap: 8px; border: 1px dashed color-mix(in srgb, #3b82f6 55%, transparent); background: color-mix(in srgb, #3b82f6 8%, transparent); border-radius: 10px; padding: 6px 12px; color: #2563eb; font-size: 12px; }
      .dsm-table tbody tr.dsm-row-clickable { cursor: pointer; }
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

      /* ---- briefing view ---- */
      .dsm-back { font: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 3px 12px 3px 9px; font-size: 12px; }
      .dsm-back:hover { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l4, var(--dsw-alias-border-l2)); }
      .dsm-brief-head { display: flex; align-items: flex-start; gap: 12px; flex-wrap: wrap; padding-bottom: 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsm-brief-head-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 320px; }
      .dsm-brief-title { margin: 0; font-size: 18px; font-weight: 700; line-height: 26px; overflow-wrap: anywhere; }
      .dsm-brief-sub { color: var(--dsw-alias-label-tertiary); font-size: 11px; font-family: var(--ds-font-family-code, ui-monospace, Menlo, monospace); overflow-wrap: anywhere; }
      .dsm-brief-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
      .dsm-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
      .dsm-meta-item { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); border-radius: 10px; padding: 8px 12px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .dsm-meta-item span { color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dsm-meta-item b { font-weight: 600; font-size: 12.5px; overflow-wrap: anywhere; }
      .dsm-meta-item code { font-family: var(--ds-font-family-code, ui-monospace, Menlo, monospace); font-size: 11.5px; font-weight: 500; overflow-wrap: anywhere; }
      .dsm-kpi { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; }
      .dsm-kpi-item { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); border-radius: 10px; padding: 8px 12px; display: flex; flex-direction: column; gap: 1px; }
      .dsm-kpi-item b { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; }
      .dsm-kpi-item span { color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dsm-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
      .dsm-card > h3 { margin: 0; font-size: 12px; font-weight: 650; color: var(--dsw-alias-label-secondary); letter-spacing: .02em; }
      .dsm-tools { display: flex; gap: 6px; flex-wrap: wrap; }
      .dsm-tool { display: inline-flex; align-items: baseline; gap: 5px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); border-radius: 999px; padding: 2px 10px; font-size: 11.5px; }
      .dsm-tool em { font-style: normal; font-weight: 650; font-variant-numeric: tabular-nums; }
      .dsm-tool-n { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; }
      .dsm-prompt-list { display: flex; flex-direction: column; gap: 8px; }
      .dsm-prompt { display: flex; gap: 10px; align-items: baseline; }
      .dsm-prompt time { flex: none; color: var(--dsw-alias-label-tertiary); font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .dsm-prompt p { margin: 0; font-size: 12.5px; line-height: 1.55; overflow-wrap: anywhere; }
      .dsm-timeline { display: flex; flex-direction: column; gap: 10px; }
      .dsm-turn { display: flex; gap: 10px; }
      .dsm-turn-role { flex: none; width: 46px; font-size: 11px; font-weight: 650; padding-top: 1px; }
      .dsm-turn-role-user { color: #2563eb; }
      .dsm-turn-role-assistant { color: #10b981; }
      .dsm-turn-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .dsm-turn-body time { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; }
      .dsm-turn-body p { margin: 0; font-size: 12.5px; line-height: 1.6; overflow-wrap: anywhere; white-space: pre-wrap; }
      .dsm-move { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .dsm-move select { flex: 0 1 260px; }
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

    function fmtTokens(n) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0';
      if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
      if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
      return String(Math.round(n));
    }

    // One session expanded in place: a briefing made of its own log, with the
    // back button returning to the list it was opened from.
    function SessionBrief(props) {
      const { id, onBack, onOpen, onArchive, onRestore, onHide, onMove, projects, busy, notice } = props;
      const [state, setState] = useState({ loading: true, error: null, value: null });
      const [target, setTarget] = useState('');
      const [tick, setTick] = useState(0);

      useEffect(() => {
        let alive = true;
        setState({ loading: true, error: null, value: null });
        postApi({ action: 'detail', id })
          .then((payload) => {
            if (!alive) return;
            if (payload && payload.ok) setState({ loading: false, error: null, value: payload.value });
            else setState({ loading: false, error: (payload && payload.error) || 'unknown error', value: null });
          })
          .catch((error) => {
            if (alive) setState({ loading: false, error: String(error && error.message ? error.message : error), value: null });
          });
        return () => { alive = false; };
      }, [id, tick]);

      // Actions change the stored session; re-read the briefing afterwards so
      // the archived / workspace facts on screen stay true.
      const act = (operation) => () => {
        Promise.resolve(operation()).then(() => setTick((value) => value + 1)).catch(() => setTick((value) => value + 1));
      };

      const d = state.value;
      const counts = (d && d.counts) || {};
      const usage = (d && d.usage) || {};
      const meta = (label, value) => h('div', { key: label, className: 'dsm-meta-item' },
        h('span', null, label), value);
      const kpi = (label, value, title) => h('div', { key: label, className: 'dsm-kpi-item', title: title ?? '' },
        h('b', null, value), h('span', null, label));

      const head = h('div', { className: 'dsm-brief-head' },
        h('button', { className: 'dsm-back', onClick: onBack, title: '返回会话列表（Esc）' }, '← 返回'),
        h('div', { className: 'dsm-brief-head-main' },
          h('h1', { className: 'dsm-brief-title' }, (d && d.title) || '（未命名会话）'),
          h('div', { className: 'dsm-brief-sub' }, id)),
        h('div', { className: 'dsm-brief-actions' },
          notice !== null && notice !== undefined ? h('span', { className: 'dsm-subtitle' }, notice.text) : null,
          h('button', { className: 'dsm-btn', onClick: () => onOpen(id) }, '打开会话'),
          d && d.archived
            ? h('button', { className: 'dsm-btn dsm-btn-success', disabled: busy, onClick: act(() => onRestore(id)) }, '恢复')
            : h('button', { className: 'dsm-btn', disabled: busy || !d, onClick: act(() => onArchive(id)) }, '归档'),
          d && !d.archived
            ? h('button', { className: 'dsm-btn dsm-btn-danger', disabled: busy, onClick: act(() => onHide(id)) }, '隐藏')
            : null));

      const body = state.loading
        ? h('div', { className: 'dsm-state' }, h('span', { className: 'dsm-spin' }), '正在读取会话日志…')
        : state.error !== null
          ? h('div', { className: 'dsm-state dsm-state-error' }, `读取失败：${state.error}`)
          : d === null
            ? h('div', { className: 'dsm-state' }, '没有数据')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },

              // Where this session lives
              h('div', { className: 'dsm-meta' },
                meta('项目目录', h('code', null, d.cwd ?? '（无目录）')),
                meta('工作区', h('b', null, d.workspace ? d.workspace.title : '未分组')),
                meta('创建时间', h('b', null, fmtDateTime(d.createdAt))),
                meta('最近活动', h('b', null, fmtDateTime(d.updatedAt))),
                meta('模型', h('b', null, d.model ? `${d.model.provider} / ${d.model.model}` : '—')),
                meta('预设 / 来源', h('b', null, [d.agentPreset, d.origin].filter(Boolean).join(' · ') || '默认')),
                meta('状态', h('b', null, d.archived ? '已归档' : '活跃'))),

              // Numbers
              h('div', { className: 'dsm-kpi' },
                kpi('轮次', String(counts.turns ?? 0)),
                kpi('步骤', String(counts.steps ?? 0)),
                kpi('用户消息', String(counts.userMessages ?? 0)),
                kpi('助手回复', String(counts.assistantMessages ?? 0)),
                kpi('工具调用', String(counts.toolCalls ?? 0)),
                kpi('工具错误', String(counts.toolErrors ?? 0)),
                kpi('输入 Token', fmtTokens(usage.input)),
                kpi('输出 Token', fmtTokens(usage.output)),
                kpi('缓存读取', fmtTokens(usage.cacheRead)),
                kpi('事件数', String(counts.events ?? 0))),

              // Move it to the project the work actually belongs to
              h('div', { className: 'dsm-card' },
                h('h3', null, '移动到项目'),
                h('div', { className: 'dsm-move' },
                  h('select', {
                    className: 'dsm-select', value: target,
                    onChange: (e) => setTarget(e.target.value),
                  },
                    h('option', { value: '' }, projects.length > 0 ? '选择目标项目…' : '（没有其他项目）'),
                    projects
                      .filter((p) => p.path !== d.cwd)
                      .map((p) => h('option', { key: p.path, value: p.path }, `${p.label} — ${p.path}`))),
                  h('button', {
                    className: 'dsm-btn dsm-btn-primary',
                    disabled: busy || target === '',
                    title: '把这次对话完整搬到目标项目下：在新项目里生成会话，原会话归档',
                    onClick: () => onMove({ id, path: target }),
                  }, '迁移到该项目')),
                h('div', { className: 'dsm-subtitle' },
                  '迁移会把完整对话复制成目标项目下的新会话（原会话归档、可恢复）。也可以直接在列表里把会话拖到目标项目分组上。')),

              // Tools
              d.tools && d.tools.length > 0
                ? h('div', { className: 'dsm-card' },
                    h('h3', null, '工具使用'),
                    h('div', { className: 'dsm-tools' },
                      d.tools.map((tool) => h('span', { key: tool.name, className: 'dsm-tool' },
                        h('em', null, tool.name), h('span', { className: 'dsm-tool-n' }, `× ${tool.count}`))),
                      d.otherTools > 0
                        ? h('span', { className: 'dsm-tool' }, h('span', { className: 'dsm-tool-n' }, `另有 ${d.otherTools} 种工具`))
                        : null))
                : null,

              // Prompts
              d.prompts && d.prompts.length > 0
                ? h('div', { className: 'dsm-card' },
                    h('h3', null, `最近提问（${d.prompts.length}）`),
                    h('div', { className: 'dsm-prompt-list' },
                      d.prompts.map((prompt, index) => h('div', { key: `${prompt.time}:${index}`, className: 'dsm-prompt' },
                        h('time', null, relTime(prompt.time) || fmtDateTime(prompt.time)),
                        h('p', null, prompt.text)))))
                : null,

              // Dialogue
              d.timeline && d.timeline.length > 0
                ? h('div', { className: 'dsm-card' },
                    h('h3', null, '最近对话'),
                    h('div', { className: 'dsm-timeline' },
                      d.timeline.map((item, index) => h('div', { key: `${item.time}:${index}`, className: 'dsm-turn' },
                        h('span', { className: `dsm-turn-role dsm-turn-role-${item.role}` }, item.role === 'user' ? '你' : '助手'),
                        h('div', { className: 'dsm-turn-body' },
                          h('time', null, fmtDateTime(item.time)),
                          h('p', null, item.text))))))
                : null);

      return h('div', { className: 'dsm-page' },
        h('style', null, cssText),
        h('div', { className: 'dsm-scroll' },
          h('div', { className: 'dsm-inner' }, head, body)));
    }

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
      const [detailId, setDetailId] = useState(null);
      const [dragId, setDragId] = useState(null);
      const [dropPath, setDropPath] = useState(null);
      const hydratedRef = useRef({ asOf: null, ids: new Set() });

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
          // Group by the exact directory, so dropping a session always has one
          // unambiguous target even when two projects share the same folder name.
          const key = row.cwd ?? '';
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(row);
        }
        const entries = [...map.entries()].map(([path, items]) => ({
          path,
          label: path.length > 0 ? baseName(path) : '（无目录）',
          items,
          latest: Math.max(...items.map((r) => r.updatedAt ?? 0)),
          workspaceId: (items.find((r) => r.workspace)?.workspace?.id) ?? null,
        }));
        const seen = new Map();
        for (const group of entries) seen.set(group.label, (seen.get(group.label) ?? 0) + 1);
        for (const group of entries) {
          if (seen.get(group.label) > 1 && group.path.length > 0) {
            const parts = group.path.split('/').filter(Boolean);
            group.label = `${group.label} · ${parts.slice(-2, -1)[0] ?? '/'}`;
          }
        }
        return entries.sort((a, b) => b.latest - a.latest);
      }, [filtered, groupByProject]);

      // Every project directory known in the current list, for the briefing's
      // move picker (dragging covers the same operation in the table).
      const projects = useMemo(() => {
        const map = new Map();
        for (const row of visibleRows) {
          if (typeof row.cwd !== 'string' || row.cwd.length === 0) continue;
          if (!map.has(row.cwd)) {
            map.set(row.cwd, {
              path: row.cwd,
              label: baseName(row.cwd),
              workspaceId: row.workspace?.id ?? null,
            });
          }
        }
        return [...map.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'));
      }, [visibleRows]);

      // Enrich only the first visible rows that lack an explicit title. The
      // response can arrive after first paint; it never blocks opening the page.
      useEffect(() => {
        const asOf = list.value?.asOf;
        if (typeof asOf !== 'number') return;
        if (hydratedRef.current.asOf !== asOf) hydratedRef.current = { asOf, ids: new Set() };
        const ids = filtered
          .filter((row) => !row.title && !hydratedRef.current.ids.has(row.id))
          .slice(0, 40)
          .map((row) => row.id);
        if (ids.length === 0) return;
        for (const id of ids) hydratedRef.current.ids.add(id);
        list.hydrate(ids);
      }, [list.value?.asOf, list.hydrate, filtered]);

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

      // Moving a session across projects = importing its log into the target
      // project as a new session (the platform's fork path), then archiving the
      // original so it leaves the old project's grouping surfaces.
      const moveToProject = useCallback(async (id, targetPath) => {
        if (typeof id !== 'string' || id.length === 0) return;
        if (typeof targetPath !== 'string' || targetPath.length === 0) return;
        setBusy(true);
        try {
          const payload = await postApi({ action: 'move', id, path: targetPath });
          if (payload && payload.ok) {
            const value = payload.value ?? {};
            if (value.moved === false) flash('该会话已经在这个项目里');
            else if (value.archiveError) flash(`已迁移到 ${baseName(targetPath)}，但原会话归档失败：${value.archiveError}`);
            else flash(`已迁移到 ${baseName(targetPath)}（原会话已归档，可在「已归档」恢复）`);
            setDetailId(null);
          } else {
            flash(`迁移失败：${explainHostError((payload && payload.error) || 'unknown')}`);
          }
        } catch (error) {
          flash(`迁移失败：${String(error && error.message ? error.message : error)}`);
        } finally {
          setBusy(false);
          setDragId(null);
          setDropPath(null);
          refresh();
        }
      }, [flash, refresh]);

      useEffect(() => {
        if (detailId === null) return;
        const onKey = (event) => { if (event.key === 'Escape') setDetailId(null); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [detailId]);

      const dragRow = useMemo(() => rows.find((row) => row.id === dragId) ?? null, [rows, dragId]);
      const canDropOn = useCallback((path) => (
        dragRow !== null
        && typeof path === 'string'
        && path.length > 0
        && dragRow.cwd !== path
      ), [dragRow]);
      const beginDrag = useCallback((row) => (event) => {
        setDragId(row.id);
        setDropPath(null);
        try {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', row.id);
        } catch { /* some browsers refuse custom payloads; the state is enough */ }
      }, []);
      const endDrag = useCallback(() => {
        setDragId(null);
        setDropPath(null);
      }, []);
      const dropHandlers = useCallback((targetPath) => ({
        onDragOver: (event) => {
          if (!canDropOn(targetPath)) return;
          event.preventDefault();
          try { event.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
          setDropPath(targetPath);
        },
        onDragLeave: () => setDropPath((prev) => (prev === targetPath ? null : prev)),
        onDrop: (event) => {
          if (!canDropOn(targetPath)) return;
          event.preventDefault();
          event.stopPropagation();
          const row = dragRow;
          setDragId(null);
          setDropPath(null);
          if (row) moveToProject(row.id, targetPath);
        },
      }), [canDropOn, dragRow, moveToProject]);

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
        const rowDrop = dropHandlers(typeof row.cwd === 'string' ? row.cwd : null);
        return h('tr', {
          key: row.id,
          draggable: true,
          onDragStart: beginDrag(row),
          onDragEnd: endDrag,
          ...rowDrop,
          onClick: (event) => {
            if (event.target.closest('button,input,select,a,label')) return;
            setDetailId(row.id);
          },
          className: `dsm-table-row dsm-row-clickable${selected.has(row.id) ? ' dsm-row-selected' : ''}${row.archived ? ' dsm-row-archived' : ''}`
            + `${dragId === row.id ? ' dsm-row-dragging' : ''}`
            + `${dropPath !== null && dropPath === row.cwd ? ' dsm-row-droppable' : ''}`,
          title: '点击展开会话简报 · 拖动到其他项目分组可迁移',
        },
          h('td', null, h('input', {
            type: 'checkbox', className: 'dsm-cb', checked: selected.has(row.id),
            onClick: (event) => event.stopPropagation(),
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

      const groupHeader = (group) => h('tr', {
        key: `g:${group.path}`,
        className: `dsm-group-row${dropPath !== null && dropPath === group.path ? ' dsm-drop-target' : ''}`,
        ...dropHandlers(group.path),
        title: group.path.length > 0 ? `${group.path} · 可把会话拖到这里迁移进本项目` : '',
      },
        h('td', { colSpan: 6 }, h('span', { className: 'dsm-group-name' },
          h('i', { style: { display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: projColorOf(group.label), marginRight: 7, verticalAlign: '1px' } }),
          group.label, h('span', { className: 'dsm-group-n' }, `${group.items.length} 项`))));

      const tableBody = groups !== null
        ? groups.flatMap((group) => [groupHeader(group), ...group.items.map(renderRow)])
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

      if (detailId !== null) {
        return h(SessionBrief, {
          id: detailId,
          onBack: () => setDetailId(null),
          onOpen: openSession,
          onArchive: (id) => runBatch('archive', [id], '已归档'),
          onRestore: (id) => restoreIds([id]),
          onHide: (id) => hideIds([id]),
          onMove: ({ id, path }) => moveToProject(id, path),
          projects,
          busy,
          notice,
        });
      }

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

            // Drag feedback: dropping on a project group migrates the session there.
            dragId !== null
              ? h('div', { className: 'dsm-drag-hint' },
                  '🖱 正在拖动会话 —— 放到目标项目分组（或另一个项目的会话行）上即可迁移')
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
