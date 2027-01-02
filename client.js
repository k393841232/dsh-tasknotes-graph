/**
 * dsh-tasknotes-graph — 浏览器半部。
 *
 * 左侧栏上部（插件行区域）一个「Task Graph」入口，主区显示关系图 / 看板；
 * 点击节点或卡片，主区右侧的详情栏显示任务正文与绑定到该任务的 DSH 会话。
 *
 * 数据全部来自同源路由 /api/tasknotes-graph/*（Host 半部代理 TaskNotes HTTP API）。
 * 本文件是纯 JavaScript，不经过构建：宿主模块表只提供 react。
 */
window.__ModuleLoader__.load({
	id: 'dsh-tasknotes-graph',
	factory(require) {
		const React = require('react')
		const { useState, useEffect, useMemo, useRef, useCallback } = React
		const h = React.createElement

		/** Host 半部的路由前缀。 */
		const API = '/api/tasknotes-graph'
		/** 左侧栏入口与主区页面共用同一个 id。 */
		const PANEL_ID = 'taskgraph'
		/** 会话视图（View 页签）的 id。 */
		const TASK_VIEW_ID = 'tasknotes-task'
		/** 新建会话后等待会话出现在列表里的上限。 */
		const SESSION_WAIT_MS = 12000
		/** 实时更新轮询版本号的间隔。 */
		const LIVE_POLL_MS = 2000
		/** 节点之间保持的最小像素距离（含圆点半径，避免贴在一起）；工具栏「间距」可调。 */
		const DEFAULT_GAP = 64
		/** 「间距」的取值区间与步长。 */
		const GAP_MIN = 24
		const GAP_MAX = 120
		const GAP_STEP = 4
		/** 间距选择记在 localStorage，刷新后保留。 */
		const GAP_KEY = 'dsh-tasknotes-graph.spacing'
		/** 左下角说明的显示选择记在 localStorage，刷新后保留。 */
		const LEGEND_KEY = 'dsh-tasknotes-graph.showLegend'
		/** 显示设置各项开关的 localStorage 键。 */
		const SHOW_DONE_KEY = 'dsh-tasknotes-graph.showDone'
		const SHOW_SESSIONS_KEY = 'dsh-tasknotes-graph.showSessions'
		/** 布局变化时的位移动画时长。 */
		const MOVE_MS = 520
		/** 图上任务标签的字号与行高（与 CSS 中的 .tng-node-label 保持一致）。 */
		const LABEL_FONT_SIZE = 12
		const LABEL_LINE_HEIGHT = 15
		/** 会话节点状态色：深色星图上的固定调色，与 DSH 外层主题解耦。 */
		const SESSION_COLORS = {
			pending: '#f5b94a',
			running: '#60a5fa',
			done: '#4ade80',
			failed: '#fb7185',
			idle: '#6b7c99',
		}

		/** 会话「任务」页签请求在 Task Graph 中选中的任务路径，由关系图面板消费。 */
		let pendingGraphTaskPath = ''
		/** 已挂载的 Task Graph 页面监听器。 */
		const graphTaskOpenListeners = new Set()

		/**
		 * 请求打开 Task Graph 并选中指定任务。
		 * @param taskPath - 任务文件相对路径。
		 */
		function requestGraphTask(taskPath) {
			pendingGraphTaskPath = String(taskPath ?? '')
			for (const listener of [...graphTaskOpenListeners]) listener()
		}

		/**
		 * 消费并清空待处理的任务选择请求。
		 * @returns 任务路径；没有请求时为空串。
		 */
		function takePendingGraphTask() {
			const path = pendingGraphTaskPath
			pendingGraphTaskPath = ''
			return path
		}

		/* ------------------------------------------------------------------ */
		/* 样式                                                                */
		/* ------------------------------------------------------------------ */

		const CSS = `
.tng-page { display: flex; flex-direction: column; flex: 1 1 auto; height: 100%; min-height: 0; font-size: 13px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); }
.tng-bar { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); flex: 0 0 auto; flex-wrap: wrap; }
.tng-bar-title { font-weight: 600; font-size: 14px; margin-right: 4px; white-space: nowrap; }
.tng-tabs { display: flex; gap: 4px; }
.tng-tab { border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 6px; padding: 3px 10px; font-size: 12px; cursor: pointer; }
.tng-tab[data-active='true'] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l1); }
.tng-btn { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-radius: 6px; padding: 3px 8px; font-size: 12px; cursor: pointer; white-space: nowrap; text-decoration: none; }
.tng-btn:hover { background: var(--dsw-alias-bg-layer-2); }
.tng-btn:disabled { opacity: .5; cursor: default; }
.tng-btn-danger { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.tng-btn-danger:hover { background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-bg-base); }
.tng-confirm { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 8px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); font-size: 12px; flex: 0 0 auto; }
.tng-confirm-text { flex: 1 1 280px; min-width: 0; line-height: 1.5; }
.tng-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 6px; border: none; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 15px; line-height: 1; }
.tng-icon-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.tng-icon-btn:disabled { opacity: .5; cursor: default; }
.tng-main { flex: 1 1 auto; min-height: 0; display: flex; }
.tng-canvas { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.tng-pane { flex: 0 0 400px; width: 400px; max-width: 46%; min-height: 0; border-left: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; background: var(--dsw-alias-bg-layer-1); }
.tng-pane-head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.tng-pane-title { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin-right: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tng-empty { padding: 24px 16px; color: var(--dsw-alias-label-secondary); line-height: 1.7; }
.tng-error { margin: 8px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); font-size: 12px; white-space: pre-wrap; }
.tng-graph-wrap {
  position: relative; flex: 1 1 auto; min-height: 280px; overflow: hidden;
  background:
    radial-gradient(ellipse at 50% 46%, rgba(48, 82, 150, .27) 0%, rgba(20, 34, 70, .18) 34%, transparent 68%),
    radial-gradient(circle at 81% 18%, rgba(124, 70, 182, .16), transparent 36%),
    radial-gradient(circle at 18% 82%, rgba(18, 132, 130, .12), transparent 40%),
    linear-gradient(160deg, #070b17 0%, #040711 55%, #070a13 100%);
  color-scheme: dark;
}
.tng-graph-wrap::after {
  content: ''; position: absolute; inset: 0; pointer-events: none; z-index: 1;
  background: radial-gradient(ellipse at center, transparent 46%, rgba(2, 4, 10, .34) 100%);
  box-shadow: inset 0 0 110px rgba(0, 0, 0, .38);
}
.tng-graph { position: absolute; inset: 0; z-index: 0; width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
.tng-graph[data-dragging='true'] { cursor: grabbing; }
.tng-node-hit {
  position: absolute; left: 0; top: 0; z-index: 2; margin: 0; padding: 0; border: 0; border-radius: 50%;
  background: transparent; color: transparent; font-size: 0; cursor: pointer; visibility: hidden;
  appearance: none; -webkit-appearance: none; touch-action: manipulation;
}
.tng-node-hit:focus-visible { outline: 2px solid rgba(142, 190, 255, .9); outline-offset: 3px; }
.tng-graph-wrap > .tng-empty { color: #b6c5e2; padding: 24px 16px; }
.tng-legend {
  position: absolute; left: 16px; bottom: 16px; z-index: 3; display: flex; flex-direction: column; gap: 5px;
  max-width: 300px; padding: 10px 12px 9px; border: 1px solid rgba(149, 174, 222, .18); border-radius: 12px;
  color: #cbd8ef; background: rgba(7, 12, 25, .78); box-shadow: 0 12px 34px rgba(0, 0, 0, .32);
  backdrop-filter: blur(10px); font-size: 11px; line-height: 1.45; pointer-events: none;
}
.tng-legend-title { font-size: 10px; letter-spacing: .16em; color: #8396b9; margin-bottom: 1px; }
.tng-legend-row { display: flex; align-items: flex-start; gap: 7px; }
.tng-legend-row > :first-child { flex: 0 0 auto; margin-top: 4px; }
.tng-legend-swatch { width: 13px; height: 2px; border-radius: 1px; }
.tng-legend-dots { display: inline-flex; align-items: center; gap: 3px; margin-top: 5px !important; }
.tng-legend-dots i { width: 5px; height: 5px; border-radius: 50%; display: block; }
.tng-legend-divider { height: 1px; background: rgba(149, 174, 222, .14); margin: 2px 0 1px; }
.tng-legend-stats { color: #8fa3c4; font-size: 10px; letter-spacing: .02em; }
.tng-legend[data-position='top'] { top: 16px; bottom: auto; }
/* 圈层示意：外圈 + 实心内点，表示「越往内优先级越高」。 */
.tng-legend-ring { width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid #86b3ff; box-shadow: inset 0 0 0 3px rgba(134, 179, 255, .22); }
.tng-graph-hint {
  position: absolute; right: 16px; bottom: 16px; z-index: 3; padding: 5px 11px; border-radius: 999px;
  border: 1px solid rgba(149, 174, 222, .13); color: #8296b8; background: rgba(7, 12, 25, .58);
  font-size: 10px; letter-spacing: .02em; white-space: nowrap; pointer-events: none; backdrop-filter: blur(6px);
}
@media (max-width: 1180px) {
  .tng-graph-hint { display: none; }
}
.tng-overview { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 24px 20px 28px; }
.tng-overview-kicker { font-size: 10px; letter-spacing: .16em; color: var(--dsw-alias-label-secondary); }
.tng-overview-title { margin: 8px 0 6px; font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif; font-size: 24px; font-weight: 500; line-height: 1.3; letter-spacing: .01em; }
.tng-overview-sub { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.tng-overview-desc { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.75; margin: 16px 0 18px; }
.tng-overview-stats { display: flex; border-top: 1px solid var(--dsw-alias-border-l1); border-bottom: 1px solid var(--dsw-alias-border-l1); margin-bottom: 20px; }
.tng-overview-stat { flex: 1 1 0; padding: 10px 0 10px 14px; border-left: 1px solid var(--dsw-alias-border-l1); min-width: 0; }
.tng-overview-stat:first-child { border-left: none; padding-left: 0; }
.tng-overview-stat-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.tng-overview-stat-value { margin-top: 2px; font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif; font-size: 22px; line-height: 1.2; font-variant-numeric: tabular-nums; }
.tng-overview-section-title { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 8px; font-size: 12px; font-weight: 500; }
.tng-overview-sort { font-size: 10px; font-weight: 400; color: var(--dsw-alias-label-secondary); }
.tng-hub-list { display: flex; flex-direction: column; gap: 1px; }
.tng-hub { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 6px; border: none; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-primary); text-align: left; cursor: pointer; }
.tng-hub:hover { background: var(--dsw-alias-bg-layer-2); }
.tng-hub-dot { width: 6px; height: 6px; border-radius: 50%; flex: 0 0 auto; }
.tng-hub-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
.tng-hub-bar { flex: 0 0 auto; width: 54px; height: 3px; border-radius: 2px; overflow: hidden; background: var(--dsw-alias-border-l1); }
.tng-hub-bar i { display: block; height: 100%; border-radius: 2px; opacity: .72; }
.tng-hub-count { flex: 0 0 auto; width: 18px; text-align: right; color: var(--dsw-alias-label-secondary); font-size: 11px; font-variant-numeric: tabular-nums; }
.tng-overview-foot { margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.75; }
@media (max-width: 1120px) {
  .tng-pane { flex-basis: 320px; width: 320px; max-width: 44%; }
  .tng-overview { padding: 18px 14px 22px; }
  .tng-overview-title { font-size: 21px; }
  .tng-overview-desc { margin: 12px 0 14px; }
  .tng-overview-stats { margin-bottom: 16px; }
  .tng-legend { left: 10px; bottom: 10px; max-width: 242px; padding: 8px 10px; gap: 4px; font-size: 10px; }
  .tng-legend-title { display: none; }
}
@media (max-width: 900px) {
  .tng-pane { flex-basis: 280px; width: 280px; max-width: 42%; }
  .tng-overview-desc, .tng-overview-foot { display: none; }
  .tng-legend { max-width: 216px; }
}
.tng-kanban { flex: 1 1 auto; min-height: 0; display: flex; gap: 10px; padding: 10px 12px; overflow-x: auto; align-items: flex-start; }
.tng-column { flex: 0 0 220px; max-height: 100%; display: flex; flex-direction: column; min-height: 60px; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; }
.tng-column[data-over='true'] { border-color: var(--dsw-alias-brand-primary); }
.tng-column-head { display: flex; align-items: center; gap: 6px; padding: 7px 9px; font-size: 12px; font-weight: 600; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.tng-count { color: var(--dsw-alias-label-secondary); font-weight: 400; }
.tng-dot { width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; }
.tng-cards { overflow-y: auto; padding: 10px 11px; display: flex; flex-direction: column; gap: 9px; min-height: 40px; }
.tng-card { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); border-radius: 8px; padding: 7px 9px; cursor: pointer; transition: border-color .18s ease, box-shadow .18s ease; }
.tng-card:hover { border-color: var(--dsw-alias-border-l2); }
.tng-card[data-selected='true'] { border-color: var(--dsw-alias-brand-primary); }
.tng-card-title { font-size: 12px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.tng-card-meta { margin-top: 5px; font-size: 11px; color: var(--dsw-alias-label-secondary); display: flex; gap: 6px; flex-wrap: wrap; }
.tng-detail { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 10px 14px 28px; }
.tng-detail h1 { font-size: 15px; margin: 0 0 8px; line-height: 1.45; }
.tng-meta { display: grid; grid-template-columns: auto 1fr; gap: 3px 10px; font-size: 12px; margin: 8px 0 12px; }
.tng-meta dt { color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.tng-meta dd { margin: 0; word-break: break-word; }
.tng-section { margin-top: 16px; }
.tng-section-title { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin-bottom: 7px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tng-md { font-size: 12px; line-height: 1.75; word-break: break-word; }
.tng-md p { margin: 0 0 8px; }
.tng-md h1, .tng-md h2, .tng-md h3, .tng-md h4 { margin: 14px 0 6px; line-height: 1.35; }
.tng-md h1 { font-size: 15px; } .tng-md h2 { font-size: 14px; } .tng-md h3 { font-size: 13px; } .tng-md h4 { font-size: 12px; }
.tng-md ul, .tng-md ol { margin: 0 0 8px; padding-left: 20px; }
.tng-md li { margin: 2px 0; }
.tng-md code { background: var(--dsw-alias-bg-layer-2); border-radius: 4px; padding: 1px 4px; font-size: 11px; }
.tng-md pre { background: var(--dsw-alias-bg-layer-2); border-radius: 8px; padding: 8px 10px; overflow-x: auto; margin: 0 0 8px; }
.tng-md pre code { background: transparent; padding: 0; }
.tng-md blockquote { margin: 0 0 8px; padding-left: 10px; border-left: 3px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.tng-md a { color: var(--dsw-alias-brand-primary); text-decoration: none; }
.tng-md hr { border: none; border-top: 1px solid var(--dsw-alias-border-l1); margin: 10px 0; }
.tng-session { display: flex; align-items: center; gap: 8px; padding: 6px 7px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); margin-bottom: 7px; background: var(--dsw-alias-bg-base); transition: border-color .18s ease, box-shadow .18s ease; }
.tng-session-main { flex: 1 1 auto; min-width: 0; cursor: pointer; }
.tng-session-title { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tng-session-sub { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 看板卡片与右侧关联会话：按会话状态泛对应颜色的光晕。 */
.tng-card[data-glow='done'], .tng-session[data-glow='done'] { border-color: rgba(74, 222, 128, .72); box-shadow: 0 0 0 1px rgba(74, 222, 128, .4), 0 0 10px rgba(74, 222, 128, .46); }
.tng-card[data-glow='pending'], .tng-session[data-glow='pending'] { border-color: rgba(245, 185, 74, .76); box-shadow: 0 0 0 1px rgba(245, 185, 74, .42), 0 0 10px rgba(245, 185, 74, .46); }
.tng-card[data-glow='failed'], .tng-session[data-glow='failed'] { border-color: rgba(251, 113, 133, .78); box-shadow: 0 0 0 1px rgba(251, 113, 133, .44), 0 0 10px rgba(251, 113, 133, .48); }
.tng-card[data-glow='running'], .tng-session[data-glow='running'] { border-color: rgba(96, 165, 250, .7); animation: tng-glow-breathe 2.2s ease-in-out infinite; }
@keyframes tng-glow-breathe {
  0%, 100% { box-shadow: 0 0 0 1px rgba(96, 165, 250, .24), 0 0 4px rgba(96, 165, 250, .12); border-color: rgba(96, 165, 250, .46); }
  50% { box-shadow: 0 0 0 1px rgba(96, 165, 250, .6), 0 0 11px 1px rgba(96, 165, 250, .5); border-color: rgba(96, 165, 250, .92); }
}
@media (prefers-reduced-motion: reduce) {
  .tng-card[data-glow='running'], .tng-session[data-glow='running'] {
    animation: none; border-color: rgba(96, 165, 250, .72);
    box-shadow: 0 0 0 1px rgba(96, 165, 250, .42), 0 0 10px rgba(96, 165, 250, .4);
  }
}
.tng-form { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.tng-input { flex: 1 1 160px; min-width: 110px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
.tng-select { background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; padding: 3px 6px; font-size: 12px; max-width: 190px; }
.tng-toast { margin: 8px 14px 0; padding: 6px 9px; border-radius: 8px; font-size: 12px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
.tng-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.tng-muted { color: var(--dsw-alias-label-secondary); }
.tng-panel-icon { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; color: currentColor; }
`

		/* ------------------------------------------------------------------ */
		/* 取数                                                                */
		/* ------------------------------------------------------------------ */

		/**
		 * GET 一个同源路由并解开 `{ok, value}` 外层。
		 * @param path - 相对 API 前缀的路径。
		 * @returns value 字段。
		 */
		async function apiGet(path) {
			const response = await fetch(API + path, { headers: { accept: 'application/json' } })
			const payload = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }))
			if (payload.ok !== true) throw new Error(messageOf(payload.error))
			return payload.value
		}

		/**
		 * POST 一个同源路由并解开 `{ok, value}` 外层。
		 * @param path - 相对 API 前缀的路径。
		 * @param body - JSON 请求体。
		 * @returns value 字段。
		 */
		async function apiPost(path, body) {
			const response = await fetch(API + path, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body ?? {}),
			})
			const payload = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }))
			if (payload.ok !== true) throw new Error(messageOf(payload.error))
			return payload.value
		}

		/**
		 * 把 Host 的错误码翻成中文提示。
		 * @param code - 错误码或文本。
		 * @returns 提示文本。
		 */
		function messageOf(code) {
			const table = {
				'token-missing': '还没有配置 TaskNotes API token。请在这里填入 token（TaskNotes → 设置 → Advanced → HTTP API）。',
				'token-empty': 'token 不能为空。',
				'credentials-service-missing': '当前 profile 没有凭证服务，无法保存 token；可改在插件配置里填 config.token。',
				'path-missing': '缺少任务路径。',
				'path-and-status-required': '缺少任务路径或目标状态。',
				'path-and-sessionId-required': '缺少任务路径或会话 id。',
				'sessionId-required': '缺少会话 id。',
				'title-required': '任务标题不能为空。',
				'session-field-missing': 'TaskNotes 里还没有 dsh_sessions 用户字段，绑定没有写入。请在 Obsidian → TaskNotes → 设置 → Properties → Custom user fields 新建一个 List 类型字段，Property Name 填 dsh_sessions，然后重试。',
			}
			return table[code] ?? String(code ?? '未知错误')
		}

		/* ------------------------------------------------------------------ */
		/* 任务关联解析                                                        */
		/* ------------------------------------------------------------------ */

		/**
		 * 从 wikilink / markdown link / 纯文本里取出链接目标。
		 * @param value - 原始链接文本。
		 * @returns 去掉括号与 `.md` 后缀的目标名。
		 */
		function linkTarget(value) {
			if (typeof value !== 'string') return ''
			let text = value.trim()
			const wiki = /^\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]$/.exec(text)
			if (wiki !== null) text = wiki[1]
			else {
				const md = /^\[[^\]]*\]\(([^)#]+)[^)]*\)$/.exec(text)
				if (md !== null) text = md[1]
			}
			text = text.replace(/^\.\//, '').replace(/%20/g, ' ').trim()
			if (text.toLowerCase().endsWith('.md')) text = text.slice(0, -3)
			return text
		}

		/**
		 * 建立链接目标到任务的索引（路径、文件名、标题三种写法）。
		 * @param tasks - 任务数组。
		 * @returns 查找表。
		 */
		function buildIndex(tasks) {
			const index = new Map()
			const put = (key, task) => {
				const normalized = String(key ?? '').trim().toLowerCase()
				if (normalized === '' || index.has(normalized)) return
				index.set(normalized, task)
			}
			for (const task of tasks) {
				const path = String(task.path ?? '')
				const noExt = path.replace(/\.md$/i, '')
				put(noExt, task)
				put(noExt.split('/').pop(), task)
				put(path, task)
				put(task.title, task)
				put(task.id, task)
			}
			return index
		}

		/**
		 * 解析一个链接指向的任务。
		 * @param index - 查找表。
		 * @param value - 链接文本。
		 * @returns 任务或 undefined。
		 */
		function resolveLink(index, value) {
			const target = linkTarget(value)
			if (target === '') return undefined
			return index.get(target.toLowerCase())
				?? index.get(target.split('/').pop().toLowerCase())
				?? index.get(target.replace(/\.md$/i, '').split('/').pop().toLowerCase())
		}

		/**
		 * 列出任务的阻塞依赖目标。
		 * @param task - 任务对象。
		 * @returns 依赖目标文本数组。
		 */
		function blockedByOf(task) {
			const list = Array.isArray(task?.blockedBy) ? task.blockedBy : []
			return list.map((entry) => linkTarget(typeof entry === 'string' ? entry : entry?.uid)).filter(Boolean)
		}

		/**
		 * 列出任务的项目链接目标。
		 * @param task - 任务对象。
		 * @returns 项目目标文本数组。
		 */
		function projectsOf(task) {
			const list = Array.isArray(task?.projects) ? task.projects : []
			return list.map((entry) => linkTarget(entry)).filter(Boolean)
		}

		/* ------------------------------------------------------------------ */
		/* 布局                                                                */
		/* ------------------------------------------------------------------ */

		/** 圈层档位：数字越小越靠内圈；已完成的放在最外圈。 */
		const TIER_RUNNING = 0
		const TIER_DELAYED = 1
		const TIER_OPEN = 2
		const TIER_DONE = 3
		/** `none` 任务节点使用的淡绿色（与已完成节点交换配色）。 */
		const NONE_NODE_COLOR = '#a5e6a3'

		/**
		 * 把任意输入收成合法的间距值。
		 * @param value - 候选值（工具栏滑块、localStorage 或调用方传入）。
		 * @returns 落在 [GAP_MIN, GAP_MAX] 上、按 GAP_STEP 取整的间距。
		 */
		function spacingOf(value) {
			const number = Number(value)
			if (!Number.isFinite(number)) return DEFAULT_GAP
			const snapped = Math.round(number / GAP_STEP) * GAP_STEP
			return Math.min(GAP_MAX, Math.max(GAP_MIN, snapped))
		}

		/**
		 * 读上次调整的节点间距。
		 * @returns 间距像素值；没存过时用默认值。
		 */
		function readStoredGap() {
			try {
				const raw = window.localStorage.getItem(GAP_KEY)
				return raw === null ? DEFAULT_GAP : spacingOf(raw)
			} catch {
				return DEFAULT_GAP
			}
		}

		/**
		 * 布局实际使用的间距：接受画布收紧后的非整数像素值，只做粗略夹取。
		 * @param value - 候选值（工具栏值、收紧后的值或调用方传入）。
		 * @returns 可用作圆心距的间距。
		 */
		function layoutGap(value) {
			const number = Number(value)
			if (!Number.isFinite(number)) return DEFAULT_GAP
			return Math.max(8, Math.min(GAP_MAX, number))
		}

		/**
		 * 计算让节点包围盒刚好铺满画布所需的缩放与平移。
		 * 与手动缩放使用同一范围（0.4–2.6），四周留 28px 边距。
		 * @param points - 带 `x` / `y` / `radius` 的节点位置。
		 * @param width - 画布宽度。
		 * @param height - 画布高度。
		 * @returns `{ k, x, y }`；没有有效节点时返回 undefined。
		 */
		function fitViewTransform(points, width, height) {
			let minX = Infinity
			let minY = Infinity
			let maxX = -Infinity
			let maxY = -Infinity
			for (const point of points) {
				const x = Number(point?.x)
				const y = Number(point?.y)
				if (!Number.isFinite(x) || !Number.isFinite(y)) continue
				const radius = Number.isFinite(point?.radius) ? point.radius : 0
				minX = Math.min(minX, x - radius)
				maxX = Math.max(maxX, x + radius)
				minY = Math.min(minY, y - radius)
				maxY = Math.max(maxY, y + radius)
			}
			if (!Number.isFinite(minX) || !Number.isFinite(minY)) return undefined
			const padding = 28
			const boxWidth = Math.max(1, maxX - minX)
			const boxHeight = Math.max(1, maxY - minY)
			const k = Math.max(0.4, Math.min(2.6, Math.min(
				Math.max(1, width - padding * 2) / boxWidth,
				Math.max(1, height - padding * 2) / boxHeight,
			)))
			return {
				k,
				x: (width - boxWidth * k) / 2 - minX * k,
				y: (height - boxHeight * k) / 2 - minY * k,
			}
		}

		/**
		 * 记住节点间距。
		 * @param value - 间距像素值。
		 */
		function writeStoredGap(value) {
			try {
				window.localStorage.setItem(GAP_KEY, String(spacingOf(value)))
			} catch {
				// 隐私模式或配额不足时只是不记忆偏好。
			}
		}

		/**
		 * 读取持久化的布尔显示开关；没存过或存储不可用时回退默认值。
		 * @param key - localStorage 键。
		 * @param fallback - 未设置时的默认值。
		 * @returns 当前开关值。
		 */
		function readStoredFlag(key, fallback) {
			try {
				const raw = window.localStorage.getItem(key)
				if (raw === '1') return true
				if (raw === '0') return false
				return fallback
			} catch {
				return fallback
			}
		}

		/**
		 * 持久化布尔显示开关。
		 * @param key - localStorage 键。
		 * @param value - 开关值。
		 */
		function writeStoredFlag(key, value) {
			try {
				window.localStorage.setItem(key, value ? '1' : '0')
			} catch {
				// 隐私模式或配额不足时只是不记忆偏好。
			}
		}

		/**
		 * 任务状态的圈层档位：正在执行在最内圈，其次延迟、未开始，已完成在最外圈。
		 * 状态按 TaskNotes 的默认取值识别（`done` / `in-progress` / `delay`），
		 * 自定义状态按 `isCompleted` 与关键字归位，认不出来的算作未开始。
		 * @param task - 任务对象。
		 * @param statuses - TaskNotes 的状态定义。
		 * @returns 0..3 的档位（数字越大越靠外）。
		 */
		function statusTier(task, statuses) {
			const hit = (statuses ?? []).find((entry) => entry?.value === task?.status || entry?.id === task?.status)
			if (hit?.isCompleted === true) return TIER_DONE
			const value = String(hit?.value ?? task?.status ?? '').trim().toLowerCase()
			if (/^(in-?progress|doing|running|active)$/.test(value)) return TIER_RUNNING
			if (/^(delay|delayed|blocked|on-hold|overdue)$/.test(value)) return TIER_DELAYED
			return TIER_OPEN
		}

		/**
		 * 任务状态对应的展示色；未知状态回退到中性色。
		 * @param status - 任务状态值。
		 * @param statuses - TaskNotes 状态定义。
		 * @returns 颜色值。
		 */
		function statusColorOf(status, statuses) {
			const hit = (statuses ?? []).find((entry) => entry.value === status || entry.id === status)
			return hit?.color ?? '#8796b4'
		}

		/**
		 * `none` 状态配置的颜色；未配置该状态时回退浅灰 `#cccccc`。
		 * @param statuses - TaskNotes 的状态定义。
		 * @returns 颜色值。
		 */
		function noneStatusColorOf(statuses) {
			const hit = (statuses ?? []).find((entry) => entry?.value === 'none' || entry?.id === 'none')
			return hit?.color ?? '#cccccc'
		}

		/**
		 * 任务在 Task Graph 里的展示色：已完成节点与 `none` 任务节点交换配色，
		 * 其余沿用状态色。
		 * @param task - 任务对象。
		 * @param statuses - TaskNotes 的状态定义。
		 * @returns 颜色值。
		 */
		function taskNodeColor(task, statuses) {
			if (statusTier(task, statuses) === TIER_DONE) return noneStatusColorOf(statuses)
			if (String(task?.status ?? '').trim().toLowerCase() === 'none') return NONE_NODE_COLOR
			return statusColorOf(task?.status, statuses)
		}

		/**
		 * 工具栏标题搜索过滤：始终排除归档任务，不套用任何侧边栏显示开关。
		 * 看板与关系图共用这一步。
		 * @param tasks - 任务列表。
		 * @param query - 标题关键字（忽略大小写，空串不过滤）。
		 * @returns 过滤后的任务。
		 */
		function filterTasksByQuery(tasks, query) {
			const needle = String(query ?? '').trim().toLowerCase()
			return (tasks ?? []).filter((task) => {
				if (task?.archived === true) return false
				if (needle === '') return true
				return String(task?.title ?? '').toLowerCase().includes(needle)
			})
		}

		/**
		 * 关系图的状态筛选：关闭「关系图含已完成」时排除已完成状态任务。
		 * 看板不使用这个过滤，始终显示所有状态的任务。
		 * @param tasks - 已按标题搜索过滤的任务。
		 * @param statuses - TaskNotes 的状态定义。
		 * @param showDone - 是否显示已完成任务。
		 * @returns 关系图可见任务。
		 */
		function filterGraphTasks(tasks, statuses, showDone) {
			const list = tasks ?? []
			if (showDone === true) return list
			return list.filter((task) => statusTier(task, statuses) !== TIER_DONE)
		}

		/**
		 * 取包含指定任务的关联子图：按项目/子任务与阻塞依赖双向连通，保留与焦点任务有关的部分。
		 * @param tasks - 参与筛选的任务数组（已应用标题搜索）。
		 * @param index - 任务索引（用于解析链接目标）。
		 * @param focusPath - 焦点任务路径。
		 * @returns 与 focusPath 连通的任务；焦点不在 tasks 中时返回空数组。
		 */
		function tasksConnectedTo(tasks, index, focusPath) {
			const list = Array.isArray(tasks) ? tasks : []
			const focus = String(focusPath ?? '')
			if (focus === '' || !list.some((task) => task.path === focus)) return []
			const byPath = new Map(list.map((task) => [task.path, task]))
			const adjacency = new Map()
			const connect = (a, b) => {
				if (a === b || !byPath.has(a) || !byPath.has(b)) return
				if (!adjacency.has(a)) adjacency.set(a, new Set())
				if (!adjacency.has(b)) adjacency.set(b, new Set())
				adjacency.get(a).add(b)
				adjacency.get(b).add(a)
			}
			for (const task of list) {
				for (const project of projectsOf(task)) {
					const parent = resolveLink(index, project)
					if (parent !== undefined) connect(task.path, parent.path)
				}
				for (const dependency of blockedByOf(task)) {
					const blocker = resolveLink(index, dependency)
					if (blocker !== undefined) connect(task.path, blocker.path)
				}
			}
			const seen = new Set([focus])
			const queue = [focus]
			while (queue.length > 0) {
				const current = queue.pop()
				for (const next of adjacency.get(current) ?? []) {
					if (seen.has(next)) continue
					seen.add(next)
					queue.push(next)
				}
			}
			return list.filter((task) => seen.has(task.path))
		}

		/**
		 * 任务节点半径：关联越多略大，顶层任务略大。
		 * @param degree - 节点关联边数。
		 * @param depth - 父子层级（0 为顶层）。
		 * @returns 节点半径。
		 */
		function nodeRadius(degree, depth) {
			const count = Number.isFinite(degree) ? Math.max(0, degree) : 0
			return 5 + Math.min(5, count * 0.9) + (depth === 0 ? 1 : 0)
		}

		/**
		 * 按优先级档位分组，算出每圈半径。
		 * 每圈半径取「n 个点等角铺开时相邻圆心距正好等于间距」的圆周，档与档之间再留出
		 * 父子层级需要的半径差，因此圈层只会因为节点变多而变大，不会跟着画布放大。
		 * @param tiers - 每个节点的优先级档位。
		 * @param depths - 每个节点的层级（0 = 没有父任务）。
		 * @param gap - 节点间距。
		 * @returns `{ groups, ringRadius, maxDepth, offsetSpan }`；`groups[ring]` 是该圈的节点下标。
		 */
		function planRings(tiers, depths, gap) {
			const tiersPresent = [...new Set(tiers)].sort((a, b) => a - b)
			const ringOfTier = new Map(tiersPresent.map((tier, index) => [tier, index]))
			const groups = tiersPresent.map(() => [])
			tiers.forEach((tier, index) => groups[ringOfTier.get(tier)].push(index))
			const maxDepth = Math.max(0, ...depths)
			// 同一档内用很小的半径差把父任务排在子任务内侧。
			const offsetSpan = maxDepth === 0 ? 0 : gap * 0.34
			const ringRadius = []
			for (let ring = 0; ring < groups.length; ring += 1) {
				const members = groups[ring].length
				// n 个点等角铺开、相邻圆心距等于 gap 时的半径。
				const packed = members <= 1 ? 0 : gap / (2 * Math.sin(Math.PI / members))
				const floor = ring === 0
					? (members === 1 && offsetSpan === 0 ? 0 : Math.max(gap * 0.55, offsetSpan * 0.5 + gap * 0.4))
					: ringRadius[ring - 1] + gap + offsetSpan
				ringRadius.push(Math.max(floor, packed))
			}
			return { groups, ringRadius, maxDepth, offsetSpan }
		}

		/**
		 * 节点多到放不下时按画布收紧间距：取「最大一圈刚好落在可用半径内」的间距，
		 * 圈层关系保持不变，只是整体更紧。
		 * @param tiers - 每个节点的优先级档位。
		 * @param depths - 每个节点的层级。
		 * @param width - 画布宽。
		 * @param height - 画布高。
		 * @param spacing - 期望间距。
		 * @returns 实际使用的间距（≤ spacing）。
		 */
		function fittedSpacing(tiers, depths, width, height, spacing) {
			const maxRadius = Math.max(spacing * 2, Math.min(width, height) / 2 - 40)
			const fits = (gap) => {
				const { ringRadius } = planRings(tiers, depths, gap)
				return ringRadius[ringRadius.length - 1] <= maxRadius
			}
			if (fits(spacing)) return spacing
			let low = 8
			let high = spacing
			for (let step = 0; step < 16; step += 1) {
				const mid = (low + high) / 2
				if (fits(mid)) low = mid
				else high = mid
			}
			return low
		}

		/**
		 * 计算节点坐标。
		 *
		 * 圈层按「任务状态档位为主序、父子层级为次序」排序：进行中在内，已完成在最外，
		 * 同一优先级里父任务在子任务内侧。每圈半径取「刚好排得下这一圈节点」的圆周，
		 * 圈与圈之间只隔一个间距，因此整张图会一直往中心收，收到间距不允许为止。
		 * 落位时先在圈上按角度铺开，再用斥力 + 弹簧**只沿圆周**微调：
		 * 半径不动，层次不会被力推乱，结果确定。
		 *
		 * @param nodes - 带 id 的节点数组。
		 * @param links - source/target 为节点 id 的边数组。
		 * @param width - 画布宽。
		 * @param height - 画布高。
		 * @param depthOf - 节点 id → 层级（0 = 没有父任务）。
		 * @param options - `{ spacing?, tierOf? }`：间距像素与节点 id → 优先级档位。
		 * @returns 与 nodes 等长的坐标数组。
		 */
		function layoutGraph(nodes, links, width, height, depthOf, options) {
			const count = nodes.length
			if (count === 0) return []
			const spacing = layoutGap(options?.spacing)
			const tierOf = options?.tierOf
			const cx = width / 2
			const cy = height / 2
			const depths = nodes.map((node) => {
				const value = depthOf?.get(node.id)
				return Number.isFinite(value) ? value : 0
			})
			const tiers = nodes.map((node) => {
				const value = tierOf?.get(node.id)
				return Number.isFinite(value) ? value : 0
			})

			// 圈层：每个优先级一档——正在执行在最内圈，其次延迟、未开始，已完成的在最外圈。
			const { groups, ringRadius, maxDepth, offsetSpan } = planRings(tiers, depths, spacing)
			const depthOffsetOf = (index) => (maxDepth === 0 ? 0 : (depths[index] / maxDepth - 0.5) * offsetSpan)
			const maxRadius = Math.max(spacing * 2, Math.min(width, height) / 2 - 40)

			// 初始角度：圈内均匀铺开，相邻圈错开起始角，避免两层叠在同一条射线上。
			const angles = new Array(count)
			const radii = new Array(count)
			for (let ring = 0; ring < groups.length; ring += 1) {
				const indexes = groups[ring]
				indexes.forEach((index, order) => {
					angles[index] = (order / indexes.length) * Math.PI * 2 + ring * 2.399963
					radii[index] = Math.min(maxRadius, ringRadius[ring]) + depthOffsetOf(index)
				})
			}

			// 沿圆周微调：斥力把同圈的节点推开，弹簧让有关系的节点靠拢。
			// 只改角度不改半径，圈层顺序因此保持不动。
			const byId = new Map(nodes.map((node, index) => [node.id, index]))
			const edges = links
				.map((link) => ({ s: byId.get(link.source), t: byId.get(link.target) }))
				.filter((edge) => edge.s !== undefined && edge.t !== undefined && edge.s !== edge.t)
			const iterations = count > 120 ? 90 : count > 60 ? 140 : 220
			const repel = spacing * 1.6
			const resting = spacing * 0.9
			const xs = new Array(count)
			const ys = new Array(count)
			const torque = new Array(count)
			// 把笛卡尔力投影到该点的圆周切线方向：只有切向分量能改变节点角度。
			const applyForce = (index, fx, fy) => {
				torque[index] += -Math.sin(angles[index]) * fx + Math.cos(angles[index]) * fy
			}
			for (let stepIndex = 0; stepIndex < iterations; stepIndex += 1) {
				const cool = 1 - stepIndex / iterations
				for (let index = 0; index < count; index += 1) {
					xs[index] = cx + Math.cos(angles[index]) * radii[index]
					ys[index] = cy + Math.sin(angles[index]) * radii[index]
					torque[index] = 0
				}
				for (let i = 0; i < count; i += 1) {
					for (let j = i + 1; j < count; j += 1) {
						let dx = xs[i] - xs[j]
						let dy = ys[i] - ys[j]
						let distance2 = dx * dx + dy * dy
						// 只算邻近的一对：远处斥力只会把布局撑开，不需要。
						if (distance2 > (repel * 2.6) ** 2) continue
						if (distance2 < 0.25) {
							dx = (i - j) * 0.3 + 0.4
							dy = 0.4
							distance2 = dx * dx + dy * dy
						}
						const distance = Math.sqrt(distance2)
						const force = ((repel * repel) / distance) * 0.32
						const fx = (dx / distance) * force
						const fy = (dy / distance) * force
						applyForce(i, fx, fy)
						applyForce(j, -fx, -fy)
					}
				}
				for (const edge of edges) {
					const dx = xs[edge.t] - xs[edge.s]
					const dy = ys[edge.t] - ys[edge.s]
					const distance = Math.max(1, Math.hypot(dx, dy))
					const force = (distance - resting) * 0.02
					const fx = (dx / distance) * force
					const fy = (dy / distance) * force
					applyForce(edge.s, fx, fy)
					applyForce(edge.t, -fx, -fy)
				}
				for (let index = 0; index < count; index += 1) {
					// 力矩换算成角度增量：半径越小越敏感，所以按半径缩放并限幅。
					const scale = 0.8 * cool + 0.15
					const delta = (torque[index] / Math.max(spacing * 0.6, radii[index])) * scale
					angles[index] += Math.max(-0.3, Math.min(0.3, delta))
				}
			}

			// 落位：按角度还原坐标，再保证最小间距、躲开连线、夹回画布。
			const positions = nodes.map((node, index) => ({
				id: node.id,
				x: cx + Math.cos(angles[index]) * radii[index],
				y: cy + Math.sin(angles[index]) * radii[index],
			}))
			separateNodes(positions, spacing, 120, { width, height })

			const indexOf = new Map()
			nodes.forEach((node, index) => { indexOf.set(node.id, index) })
			const clearance = 16
			for (let pass = 0; pass < 3; pass += 1) {
				let moved = false
				for (const link of links) {
					const from = indexOf.get(link.source)
					const to = indexOf.get(link.target)
					if (from === undefined || to === undefined) continue
					for (let index = 0; index < positions.length; index += 1) {
						if (index === from || index === to) continue
						const point = positions[index]
						const beforeX = point.x
						const beforeY = point.y
						pushOffSegment(point, positions[from], positions[to], clearance)
						if (point.x !== beforeX || point.y !== beforeY) moved = true
					}
				}
				if (!moved) break
				// 推开后可能又挤到一起，补一次间距松弛再把点夹回画布内。
				separateNodes(positions, spacing, 60, { width, height })
			}
			return positions
		}

		/**
		 * 把一组点互相推开，直到两两距离不小于 `minGap`；完全重合时按索引给一个确定方向。
		 * 布局收尾和移动动画的每一帧都用它，保证全程不碰撞。
		 * @param items - 带 x/y 的对象数组（就地修改）。
		 * @param minGap - 允许的最小间距。
		 * @param passes - 最多迭代轮数。
		 * @param bounds - 可选画布边界，计算后把点夹回范围内。
		 */
		function separateNodes(items, minGap, passes, bounds) {
			const count = items.length
			for (let pass = 0; pass < passes; pass += 1) {
				let moved = false
				for (let i = 0; i < count; i += 1) {
					for (let j = i + 1; j < count; j += 1) {
						let dx = items[j].x - items[i].x
						let dy = items[j].y - items[i].y
						let distance = Math.hypot(dx, dy)
						if (distance >= minGap) continue
						if (distance < 0.01) {
							const angle = ((i * 7 + j * 13) % 360) * (Math.PI / 180)
							dx = Math.cos(angle)
							dy = Math.sin(angle)
							distance = 1
						}
						const push = (minGap - distance) / 2
						const ux = dx / distance
						const uy = dy / distance
						items[i].x -= ux * push
						items[i].y -= uy * push
						items[j].x += ux * push
						items[j].y += uy * push
						moved = true
					}
				}
				if (bounds !== undefined) {
					for (let i = 0; i < count; i += 1) {
						items[i].x = Math.max(26, Math.min(bounds.width - 26, items[i].x))
						items[i].y = Math.max(20, Math.min(bounds.height - 20, items[i].y))
					}
				}
				if (!moved) break
			}
		}

		/**
		 * 把 `mover` 推到离 `anchor` 至少 `minDistance` 的位置，只移动 `mover`。
		 * 会话节点用它避让任务：会话被推开，任务保持原来的布局，避免互相推挤造成反馈。
		 * @param anchor - 不动的锚点（带 x/y）。
		 * @param mover - 被推开的对象（就地修改）。
		 * @param minDistance - 两者最小中心距。
		 */
		function pushAway(anchor, mover, minDistance) {
			let dx = mover.x - anchor.x
			let dy = mover.y - anchor.y
			let distance = Math.hypot(dx, dy)
			if (distance >= minDistance) return
			if (distance < 0.01) {
				dx = 1
				dy = 0
				distance = 1
			}
			const push = minDistance - distance
			mover.x += (dx / distance) * push
			mover.y += (dy / distance) * push
		}

		/**
		 * 推进一帧会话节点的位置与透明度补间。
		 * 首次出现、或上一次落到了非法坐标时直接吸附到目标点，保证坐标始终有限
		 * （基准里缺 x/y 会让插值算出 NaN，节点会漂到原点）。
		 * @param entries - 会话条目 Map（就地修改）。
		 * @param desired - 目标位置 Map。
		 * @param origins - 本次补间的起点，键与 entries 一致。
		 * @param eased - 已缓动的进度。
		 */
		function stepSessions(entries, desired, origins, eased) {
			for (const [key, entry] of [...entries]) {
				const from = origins.get(key) ?? { opacity: entry.opacity }
				const target = desired.get(key)
				if (target !== undefined && entry.leaving !== true) {
					if (entry.placed !== true || !Number.isFinite(entry.x) || !Number.isFinite(entry.y)) {
						entry.x = target.x
						entry.y = target.y
						entry.placed = true
						origins.set(key, { x: target.x, y: target.y, opacity: from.opacity ?? entry.opacity })
					}
					const base = origins.get(key) ?? { x: entry.x, y: entry.y }
					const baseX = Number.isFinite(base.x) ? base.x : target.x
					const baseY = Number.isFinite(base.y) ? base.y : target.y
					entry.x = baseX + (target.x - baseX) * eased
					entry.y = baseY + (target.y - baseY) * eased
				}
				const startOpacity = Number.isFinite(from.opacity) ? from.opacity : entry.opacity
				entry.opacity = startOpacity + (entry.targetOpacity - startOpacity) * eased
			}
		}

		/**
		 * 把一段直线按两端节点的半径裁短：线从圆点边缘出发、落在另一个圆点边缘，
		 * 不再从圆心画到圆心，避免连线压在节点上。
		 * @param from - 起点 `{ x, y }`。
		 * @param to - 终点 `{ x, y }`。
		 * @param fromRadius - 起点节点的可见半径。
		 * @param toRadius - 终点节点的可见半径（含箭头预留）。
		 * @returns `{ x1, y1, x2, y2 }`；两节点贴得太近、没有可画长度时返回 undefined。
		 */
		function trimmedSegment(from, to, fromRadius, toRadius) {
			const dx = to.x - from.x
			const dy = to.y - from.y
			const length = Math.hypot(dx, dy)
			if (!Number.isFinite(length) || length < 0.5) return undefined
			const start = Math.max(0, fromRadius + 2)
			const end = Math.max(0, toRadius + 4)
			if (length <= start + end) return undefined
			const ux = dx / length
			const uy = dy / length
			return {
				x1: from.x + ux * start,
				y1: from.y + uy * start,
				x2: to.x - ux * end,
				y2: to.y - uy * end,
			}
		}

		/**
		 * 把点推到离线段至少 `minDistance` 的位置（垂直于连线方向），避免圆点压在连线上。
		 * @param point - 被推开的点（就地修改）。
		 * @param a - 线段起点。
		 * @param b - 线段终点。
		 * @param minDistance - 点到线段的最小距离。
		 */
		function pushOffSegment(point, a, b, minDistance) {
			const dx = b.x - a.x
			const dy = b.y - a.y
			const lengthSquared = dx * dx + dy * dy
			if (lengthSquared === 0) return
			let t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared
			t = Math.max(0, Math.min(1, t))
			const nearestX = a.x + t * dx
			const nearestY = a.y + t * dy
			let ox = point.x - nearestX
			let oy = point.y - nearestY
			let distance = Math.hypot(ox, oy)
			if (distance >= minDistance) return
			if (distance < 0.01) {
				// 正好压在线上：沿法线推开，方向由点的位置决定，保持确定性。
				const length = Math.sqrt(lengthSquared)
				ox = -dy / length
				oy = dx / length
				distance = 0
			}
			const push = minDistance - distance
			point.x += (ox / (distance || 1)) * push
			point.y += (oy / (distance || 1)) * push
		}

		/* ------------------------------------------------------------------ */
		/* Markdown 渲染（只读，够用即可）                                      */
		/* ------------------------------------------------------------------ */

		/**
		 * 渲染行内标记：链接、行内代码、加粗。
		 * @param text - 行内文本。
		 * @param keyPrefix - React key 前缀。
		 * @returns React 节点数组。
		 */
		function renderInline(text, keyPrefix) {
			const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\))/g
			const parts = String(text).split(pattern)
			return parts.map((part, index) => {
				const key = `${keyPrefix}-${index}`
				if (part === '') return null
				if (part.startsWith('**') && part.endsWith('**')) return h('strong', { key }, part.slice(2, -2))
				if (part.startsWith('`') && part.endsWith('`')) return h('code', { key }, part.slice(1, -1))
				const wiki = /^\[\[([^\]]+)\]\]$/.exec(part)
				if (wiki !== null) return h('span', { key, className: 'tng-muted' }, wiki[1].split('|')[0])
				const md = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part)
				if (md !== null) return h('a', { key, href: md[2], target: '_blank', rel: 'noreferrer' }, md[1])
				return part
			})
		}

		/**
		 * 渲染只读 Markdown。
		 * @param text - markdown 文本。
		 * @returns React 节点数组。
		 */
		function renderMarkdown(text) {
			const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
			const blocks = []
			let index = 0
			let key = 0
			const push = (node) => {
				blocks.push(node)
				key += 1
			}
			while (index < lines.length) {
				const line = lines[index]
				if (/^\s*$/.test(line)) {
					index += 1
					continue
				}
				if (/^\s*```/.test(line)) {
					const code = []
					index += 1
					while (index < lines.length && !/^\s*```/.test(lines[index])) {
						code.push(lines[index])
						index += 1
					}
					index += 1
					push(h('pre', { key: `b${key}` }, h('code', null, code.join('\n'))))
					continue
				}
				const heading = /^(#{1,6})\s+(.*)$/.exec(line)
				if (heading !== null) {
					const level = Math.min(4, heading[1].length)
					push(h(`h${level}`, { key: `b${key}` }, renderInline(heading[2], `h${key}`)))
					index += 1
					continue
				}
				if (/^\s*---+\s*$/.test(line)) {
					push(h('hr', { key: `b${key}` }))
					index += 1
					continue
				}
				if (/^\s*[-*+]\s+/.test(line)) {
					const items = []
					while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
						items.push(lines[index].replace(/^\s*[-*+]\s+/, ''))
						index += 1
					}
					push(h('ul', { key: `b${key}` }, items.map((item, itemIndex) => h('li', { key: `i${itemIndex}` }, renderInline(item, `i${key}-${itemIndex}`)))))
					continue
				}
				if (/^\s*\d+\.\s+/.test(line)) {
					const items = []
					while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
						items.push(lines[index].replace(/^\s*\d+\.\s+/, ''))
						index += 1
					}
					push(h('ol', { key: `b${key}` }, items.map((item, itemIndex) => h('li', { key: `i${itemIndex}` }, renderInline(item, `i${key}-${itemIndex}`)))))
					continue
				}
				if (/^\s*>\s?/.test(line)) {
					const quoted = []
					while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
						quoted.push(lines[index].replace(/^\s*>\s?/, ''))
						index += 1
					}
					push(h('blockquote', { key: `b${key}` }, quoted.map((item, itemIndex) => h('p', { key: itemIndex }, renderInline(item, `q${key}-${itemIndex}`)))))
					continue
				}
				const paragraph = []
				while (index < lines.length && !/^\s*$/.test(lines[index]) && !/^\s*```/.test(lines[index])
					&& !/^#{1,6}\s+/.test(lines[index]) && !/^\s*[-*+]\s+/.test(lines[index])
					&& !/^\s*\d+\.\s+/.test(lines[index]) && !/^\s*>\s?/.test(lines[index])) {
					paragraph.push(lines[index])
					index += 1
				}
				push(h('p', { key: `b${key}` }, renderInline(paragraph.join(' '), `p${key}`)))
			}
			return blocks
		}

		/* ------------------------------------------------------------------ */
		/* 基础组件                                                            */
		/* ------------------------------------------------------------------ */

		/** 关系图图标。 */
		function GraphGlyph(props) {
			const size = props?.size ?? 16
			return h('svg', {
				viewBox: '0 0 16 16', width: size, height: size,
				fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': true,
			},
				h('circle', { cx: 3.5, cy: 12, r: 2 }),
				h('circle', { cx: 8, cy: 4, r: 2 }),
				h('circle', { cx: 13, cy: 10, r: 2 }),
				h('path', { d: 'M4.8 10.3 6.9 5.8M9.4 5.4l2.4 3.3M5.5 11.6l5.6-1.1' }),
			)
		}

		/** 左侧栏面板图标（owner 传入行高与选中态）。 */
		function PanelIcon(props) {
			const size = typeof props?.size === 'number' ? props.size : 16
			return h('span', { className: 'tng-panel-icon', style: { width: size, height: size } },
				h(GraphGlyph, { size }),
			)
		}

		/** 页面级错误边界：渲染失败时把原因显示出来，而不是留一片空白。 */
		class PageBoundary extends React.Component {
			constructor(props) {
				super(props)
				this.state = { error: '' }
			}

			static getDerivedStateFromError(error) {
				return { error: String(error?.message ?? error) }
			}

			componentDidCatch(error, info) {
				console.error('[dsh-tasknotes-graph] page render failed', error, info)
			}

			render() {
				if (this.state.error !== '') {
					return h('div', { className: 'tng-page' },
						h('div', { className: 'tng-error' }, `Task Graph 渲染失败：${this.state.error}`),
					)
				}
				return this.props.children
			}
		}

		/** 主区页面的注册入口：包一层错误边界。 */
		function PageRoot(props) {
			return h(PageBoundary, null, h(TaskGraphPage, props))
		}

		/** token 未配置时的引导面板。 */
		function TokenSetup(props) {
			const [value, setValue] = useState('')
			const [busy, setBusy] = useState(false)
			const [error, setError] = useState('')
			const submit = async () => {
				if (busy || value.trim() === '') return
				setBusy(true)
				setError('')
				try {
					await props.onSave(value.trim())
					setValue('')
				} catch (saveError) {
					setError(String(saveError?.message ?? saveError))
				} finally {
					setBusy(false)
				}
			}
			return h('div', { className: 'tng-empty' },
				h('p', null, '还没有配置 TaskNotes API token。'),
				h('p', { className: 'tng-muted' }, '在 Obsidian 里打开 TaskNotes → 设置 → Advanced → HTTP API，确认已启用并复制 token，粘贴到这里。token 会保存在 DSH 凭证里，不写进配置文件。'),
				h('div', { className: 'tng-row' },
					h('input', {
						className: 'tng-input', type: 'password', placeholder: '粘贴 TaskNotes API token',
						value, onChange: (event) => setValue(event.target.value),
						onKeyDown: (event) => { if (event.key === 'Enter') void submit() },
					}),
					h('button', { type: 'button', className: 'tng-btn', disabled: busy || value.trim() === '', onClick: () => void submit() }, busy ? '保存中…' : '保存并连接'),
				),
				error === '' ? null : h('div', { className: 'tng-error' }, error),
			)
		}

		/* ------------------------------------------------------------------ */
		/* 关系图                                                              */
		/* ------------------------------------------------------------------ */

		/** 关系图视图。 */
		/** Canvas 3D 场景与屏幕叠加层共用的几何、文字和相机常量。 */
		const TAU = Math.PI * 2
		const LABEL_FONT_FAMILY = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", system-ui, sans-serif'
		const GRAPH_FOV_Y = 40
		const DEFAULT_CAMERA_YAW = -0.38
		const DEFAULT_CAMERA_PITCH = 0.3
		const FOCUS_CAMERA_ZOOM = 0.62
		const CANVAS_CLICK_TRAVEL = 4
		const LIGHT_3D = { x: -0.42, y: 0.74, z: 0.52 }

		/**
		 * 将 CSS 颜色解析为 RGB 三元组，供 Canvas 调色。
		 * @param value - `#rgb` / `#rrggbb` / `rgb(...)` 等 CSS 颜色。
		 * @returns `[r, g, b]`，无法解析时回退中性蓝灰。
		 */
		function colorRgb(value) {
			const text = String(value ?? '').trim()
			const short = /^#([\da-f])([\da-f])([\da-f])$/i.exec(text)
			if (short !== null) {
				return [0, 1, 2].map((index) => parseInt(short[index + 1] + short[index + 1], 16))
			}
			const full = /^#([\da-f]{6})$/i.exec(text)
			if (full !== null) {
				const number = parseInt(full[1], 16)
				return [(number >> 16) & 255, (number >> 8) & 255, number & 255]
			}
			const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(text)
			if (rgb !== null) {
				return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])].map((channel) => Math.max(0, Math.min(255, channel)))
			}
			return [135, 150, 180]
		}

		/**
		 * 把 RGB 和透明度转成 Canvas 可用的 rgba 字符串。
		 * @param rgb - RGB 三元组。
		 * @param alpha - 透明度 0–1。
		 * @returns CSS 颜色。
		 */
		function rgbaCss(rgb, alpha) {
			const a = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1))
			return `rgba(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])},${a.toFixed(3)})`
		}

		/**
		 * 线性混合两个 RGB 颜色。
		 * @param a - 起始 RGB。
		 * @param b - 目标 RGB。
		 * @param t - 混合比例 0–1。
		 * @returns 混合后的 RGB。
		 */
		function mixRgb(a, b, t) {
			const ratio = Math.max(0, Math.min(1, t))
			return [0, 1, 2].map((index) => a[index] + (b[index] - a[index]) * ratio)
		}

		/**
		 * 按受光强度提亮/压暗基色：阴影侧乘系数，高光侧向白色混合。
		 * @param base - 基色 RGB。
		 * @param lum - 光照强度（约 0.5–1.4）。
		 * @returns 着色后的 RGB。
		 */
		function shadeRgb(base, lum) {
			const light = Math.max(0.25, Math.min(1.35, lum))
			if (light <= 1) return base.map((channel) => channel * light)
			const mix = Math.min(0.58, light - 1)
			return base.map((channel) => channel + (255 - channel) * mix)
		}

		/**
		 * 根据任意字符串生成稳定的 0–1 小数，用于节点深度、自转初相和曲率。
		 * @param seed - 任意字符串。
		 * @returns 0–1 的确定性小数。
		 */
		function hashFraction(seed) {
			let hash = 2166136261
			for (const char of String(seed ?? '')) {
				hash ^= char.codePointAt(0) ?? 0
				hash = Math.imul(hash, 16777619)
			}
			return (hash >>> 0) / 4294967296
		}

		/**
		 * 归一化三维向量。
		 * @param x - X 分量。
		 * @param y - Y 分量。
		 * @param z - Z 分量。
		 * @returns 单位向量对象。
		 */
		function norm3(x, y, z) {
			const length = Math.hypot(x, y, z) || 1
			return { x: x / length, y: y / length, z: z / length }
		}

		/**
		 * 三维向量叉乘。
		 * @param a - 向量 A。
		 * @param b - 向量 B。
		 * @returns 叉乘结果。
		 */
		function cross3(a, b) {
			return {
				x: a.y * b.z - a.z * b.y,
				y: a.z * b.x - a.x * b.z,
				z: a.x * b.y - a.y * b.x,
			}
		}

		/**
		 * 按 X→Y→Z 顺序旋转向量。
		 * @param point - 原始向量。
		 * @param rotation - `{ cx, sx, cy, sy, cz, sz }` 正余弦集合。
		 * @returns 旋转后的向量。
		 */
		function rotate3(point, rotation) {
			const y1 = point.y * rotation.cx - point.z * rotation.sx
			const z1 = point.y * rotation.sx + point.z * rotation.cx
			const x2 = point.x * rotation.cy + z1 * rotation.sy
			const z2 = -point.x * rotation.sy + z1 * rotation.cy
			const x3 = x2 * rotation.cz - y1 * rotation.sz
			const y3 = x2 * rotation.sz + y1 * rotation.cz
			return { x: x3, y: y3, z: z2 }
		}

		/**
		 * 创建一次旋转的正余弦集合。
		 * @param ax - X 轴角度。
		 * @param ay - Y 轴角度。
		 * @param az - Z 轴角度。
		 * @returns 可复用的旋转参数。
		 */
		function makeRotation(ax, ay, az) {
			return {
				cx: Math.cos(ax), sx: Math.sin(ax),
				cy: Math.cos(ay), sy: Math.sin(ay),
				cz: Math.cos(az), sz: Math.sin(az),
			}
		}

		/**
		 * 构造单位晶体网格（顶点 + 三角面 + 外法线）。
		 * @param kind - `icosahedron` / `octahedron` / `tetrahedron` / `sphere` / `obsidian`。
		 * @returns `{ vertices, faces }`。
		 */
		function buildMesh(kind) {
			let rawVertices = []
			let rawFaces = []
			if (kind === 'octahedron') {
				rawVertices = [
					[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
				]
				rawFaces = [
					[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4],
					[2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5],
				]
			} else if (kind === 'tetrahedron') {
				rawVertices = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]
				rawFaces = [[1, 2, 3], [0, 3, 2], [0, 1, 3], [0, 2, 1]]
			} else if (kind === 'sphere') {
				const latSteps = 6
				const lonSteps = 10
				for (let lat = 0; lat <= latSteps; lat += 1) {
					const phi = -Math.PI / 2 + (Math.PI * lat) / latSteps
					for (let lon = 0; lon < lonSteps; lon += 1) {
						const theta = (TAU * lon) / lonSteps
						rawVertices.push([
							Math.cos(phi) * Math.cos(theta),
							Math.sin(phi),
							Math.cos(phi) * Math.sin(theta),
						])
					}
				}
				for (let lat = 0; lat < latSteps; lat += 1) {
					for (let lon = 0; lon < lonSteps; lon += 1) {
						const a = lat * lonSteps + lon
						const b = lat * lonSteps + ((lon + 1) % lonSteps)
						const c = (lat + 1) * lonSteps + lon
						const d = (lat + 1) * lonSteps + ((lon + 1) % lonSteps)
						rawFaces.push([a, c, d], [a, d, b])
					}
				}
			} else if (kind === 'obsidian') {
				// 不规则多面体黑曜石：尖顶 + 三圈错位切面，保留原始非均匀轮廓。
				rawVertices = [
					[0.14, 1.10, 0.03],
					[0.60, 0.48, 0.10], [0.28, 0.54, 0.62], [-0.34, 0.46, 0.52],
					[-0.62, 0.50, -0.04], [-0.22, 0.44, -0.60], [0.42, 0.50, -0.46],
					[0.82, -0.06, 0.14], [0.34, -0.18, 0.84], [-0.48, -0.04, 0.76],
					[-0.86, -0.14, 0.02], [-0.36, -0.20, -0.82], [0.46, -0.08, -0.78],
					[0.56, -0.66, 0.10], [0.14, -0.80, 0.52], [-0.38, -0.74, 0.44],
					[-0.52, -0.70, -0.05], [-0.16, -0.80, -0.48], [0.34, -0.68, -0.40],
					[-0.04, -1.04, 0.02],
				]
				for (let index = 0; index < 6; index += 1) {
					const next = (index + 1) % 6
					rawFaces.push([0, 1 + index, 1 + next])
					rawFaces.push([1 + index, 7 + index, 7 + next], [1 + index, 7 + next, 1 + next])
					rawFaces.push([7 + index, 13 + index, 13 + next], [7 + index, 13 + next, 7 + next])
					rawFaces.push([19, 13 + next, 13 + index])
				}
			} else {
				const t = (1 + Math.sqrt(5)) / 2
				rawVertices = [
					[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
					[0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
					[t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
				]
				rawFaces = [
					[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
					[1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
					[3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
					[4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
				]
			}
			const vertices = rawVertices.map((vertex) => (kind === 'obsidian'
				? { x: vertex[0], y: vertex[1], z: vertex[2] }
				: norm3(vertex[0], vertex[1], vertex[2])))
			const faces = []
			for (const face of rawFaces) {
				const a = vertices[face[0]]
				const b = vertices[face[1]]
				const c = vertices[face[2]]
				const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }
				const ac = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z }
				const cross = cross3(ab, ac)
				const area = Math.hypot(cross.x, cross.y, cross.z)
				if (area < 1e-5) continue
				let normal = { x: cross.x / area, y: cross.y / area, z: cross.z / area }
				const centroid = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3, z: (a.z + b.z + c.z) / 3 }
				if (normal.x * centroid.x + normal.y * centroid.y + normal.z * centroid.z < 0) {
					normal = { x: -normal.x, y: -normal.y, z: -normal.z }
				}
				faces.push({ a: face[0], b: face[1], c: face[2], normal })
			}
			return { vertices, faces }
		}

		const MESH_CACHE = new Map()

		/**
		 * 按名称取缓存的单位网格。
		 * @param kind - 网格名称。
		 * @returns `{ vertices, faces }`。
		 */
		function meshOf(kind) {
			if (!MESH_CACHE.has(kind)) MESH_CACHE.set(kind, buildMesh(kind))
			return MESH_CACHE.get(kind)
		}

		/**
		 * 圈层对应的三维晶体形状。
		 * @param tier - 任务的 `statusTier`。
		 * @returns 网格名称。
		 */
		function meshKindOfTier(tier) {
			if (tier === TIER_DONE) return 'obsidian'
			if (tier === TIER_RUNNING) return 'octahedron'
			if (tier === TIER_DELAYED) return 'tetrahedron'
			return 'icosahedron'
		}

		/**
		 * 同一对任务的「依赖 + 项目」合并为一条边（依赖优先）。
		 * @param links - 原始边数组。
		 * @returns 去重后的边数组。
		 */
		function mergeGraphLinks(links) {
			const byPair = new Map()
			const merged = []
			for (const link of links ?? []) {
				const pairKey = [link.source, link.target].sort().join('|')
				const existing = byPair.get(pairKey)
				if (existing === undefined) {
					const copy = { ...link, pairKey }
					byPair.set(pairKey, copy)
					merged.push(copy)
					continue
				}
				if (link.type === 'dep' && existing.type !== 'dep') existing.type = 'dep'
			}
			return merged
		}

		/**
		 * 从任务列表建立「会话 → 关联任务路径」索引，排除归档会话。
		 * @param tasks - 当前任务列表。
		 * @param archivedIds - 归档会话 id。
		 * @returns `Map<sessionId, taskPath[]>`。
		 */
		function indexTasksBySession(tasks, archivedIds) {
			const archived = new Set(archivedIds ?? [])
			const map = new Map()
			for (const task of tasks ?? []) {
				for (const id of sessionIdsOf(task)) {
					if (archived.has(id)) continue
					const bucket = map.get(id)
					if (bucket === undefined) map.set(id, [task.path])
					else if (!bucket.includes(task.path)) bucket.push(task.path)
				}
			}
			return map
		}

		/**
		 * 会话当前展示状态：与左侧会话列表同源。
		 * @param sessionId - 会话 id。
		 * @param sessions - useSessions 快照。
		 * @param sessionStatus - useSessionStatus 状态表。
		 * @returns `{ status, running, runningSubagents, state }`。
		 */
		function sessionStatusView(sessionId, sessions, sessionStatus) {
			const entry = sessionStatus === undefined || sessionStatus === null ? undefined : sessionStatus.get?.(sessionId)
			const status = entry ?? undefined
			const running = (status?.running ?? sessions?.byId?.[sessionId]?.running) === true
			const runningSubagents = runningSubagentCount(sessions, sessionStatus, sessionId)
			return { status, running, runningSubagents, state: sessionState(status, running, runningSubagents) }
		}

		/**
		 * 会话状态对应的固定颜色。
		 * @param state - `pending | running | done | failed | idle`。
		 * @returns 十六进制颜色。
		 */
		function sessionColorOfState(state) {
			if (state === 'pending') return SESSION_COLORS.pending
			if (state === 'running') return SESSION_COLORS.running
			if (state === 'done') return SESSION_COLORS.done
			if (state === 'failed') return SESSION_COLORS.failed
			return SESSION_COLORS.idle
		}

		/**
		 * 任务绑定的会话 id 列表（`customProperties.dsh_sessions` 兼容数组或单字符串）。
		 * @param task - 任务。
		 * @returns 会话 id 数组。
		 */
		function sessionIdsOf(task) {
			const raw = task?.customProperties?.dsh_sessions
			return Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw !== '' ? [raw] : []
		}

		/**
		 * 任务关联会话中“最新”的一个：优先 `updatedAt` 更大，其次在会话列表 `ids` 中更靠前，
		 * 并列时取绑定列表里靠后的；归档会话不参与判定。
		 * @param task - 任务。
		 * @param sessions - useSessions 快照。
		 * @param archivedIds - 归档会话 id。
		 * @param eligible - 可选过滤：只有返回 true 的关联会话参与最新比较。
		 * @returns 最新会话 id；没有关联会话时 undefined。
		 */
		function latestTaskSessionId(task, sessions, archivedIds, eligible) {
			const archived = new Set(archivedIds ?? [])
			const bound = sessionIdsOf(task).filter((id) => !archived.has(id) && (eligible === undefined || eligible(id)))
			if (bound.length === 0) return undefined
			const listed = Array.isArray(sessions?.ids) ? sessions.ids.map(String) : []
			let best
			let bestUpdated = -Infinity
			let bestRecency = -Infinity
			let bestIndex = -1
			bound.forEach((id, index) => {
				const summary = sessions?.byId?.[id]
				const updated = Number.isFinite(summary?.updatedAt) ? summary.updatedAt : 0
				const listIndex = listed.indexOf(id)
				const recency = listIndex >= 0 ? listed.length - listIndex : -1
				if (updated > bestUpdated
					|| (updated === bestUpdated && recency > bestRecency)
					|| (updated === bestUpdated && recency === bestRecency && index > bestIndex)) {
					best = id
					bestUpdated = updated
					bestRecency = recency
					bestIndex = index
				}
			})
			return best
		}

		/**
		 * 把会话状态映射为卡片/会话行光晕类型；空闲返回空串。
		 * @param state - 会话状态。
		 * @returns `running | done | pending | failed | ''`。
		 */
		function sessionGlowOfState(state) {
			if (state === 'running' || state === 'done' || state === 'pending' || state === 'failed') return state
			return ''
		}

		/**
		 * 任务卡片的光晕状态：有状态会话优先于空闲会话，多个有状态会话之间取最新一个。
		 * @param task - 任务。
		 * @param sessions - useSessions 快照。
		 * @param sessionStatus - useSessionStatus 状态表。
		 * @param archivedIds - 归档会话 id。
		 * @returns 光晕类型或空串。
		 */
		function taskSessionGlowState(task, sessions, sessionStatus, archivedIds) {
			// 有状态（执行中/未读完成/待审核/未读失败）优先于空闲；多个有状态会话之间仍取最新。
			const sessionId = latestTaskSessionId(
				task,
				sessions,
				archivedIds,
				(id) => sessionGlowOfState(sessionStatusView(id, sessions, sessionStatus).state) !== '',
			)
			if (sessionId === undefined) return ''
			return sessionGlowOfState(sessionStatusView(sessionId, sessions, sessionStatus).state)
		}

		/**
		 * 将二维圈层布局提升为三维星图布局：X/Y 保持圈层关系，Z 用确定性哈希和角度波形成深度。
		 * 任务半径和会话卫星位置也在这里确定，供 Canvas 渲染。
		 * @param graph - GraphView 的二维布局图数据。
		 * @param tasksBySession - 会话 → 任务路径索引。
		 * @param statuses - 任务状态定义。
		 * @param width - 画布宽度。
		 * @param height - 画布高度。
		 * @returns `{ nodes, sessions, links, boundRadius }`。
		 */
		function buildScene3D(graph, tasksBySession, statuses, width, height) {
			const centreX = width / 2
			const centreY = height / 2
			let maxExtent = 0
			for (const node of graph.nodes) {
				const target = graph.byPath.get(node.id)
				if (target === undefined) continue
				maxExtent = Math.max(maxExtent, Math.hypot(target.x - centreX, target.y - centreY))
			}
			const extent = Math.max(1, maxExtent)
			const nodes = new Map()
			for (const node of graph.nodes) {
				const target = graph.byPath.get(node.id)
				if (target === undefined) continue
				const degree = graph.degree.get(node.id) ?? 0
				const depth = graph.depths.get(node.id) ?? 0
				const tier = statusTier(node.task, statuses)
				const x = (target.x - centreX) / extent
				const y = (target.y - centreY) / extent
				const distance = Math.hypot(x, y)
				const angle = Math.atan2(y, x)
				const seed = hashFraction(`node|${node.id}`)
				const z = ((hashFraction(`z|${node.id}`) - 0.5) * 1.05 + Math.sin(angle * 2 + tier * 1.1) * 0.22)
					* (0.18 + 0.82 * distance)
				// 进行中任务保持大尺寸（原任务节点 2 倍）；其它状态任务缩回 0.5 倍，会话节点不变。
				const baseRadius = nodeRadius(degree, depth) * 0.0128
				const radius = tier === TIER_RUNNING ? baseRadius : baseRadius * 0.5
				nodes.set(node.id, {
					path: node.id, task: node.task, x, y, z, radius, tier, degree, depth,
					seed, mesh: meshKindOfTier(tier),
				})
			}

			const sessions = new Map()
			const totals = new Map()
			for (const taskPaths of tasksBySession.values()) {
				const signature = [...taskPaths].sort().join('|')
				totals.set(signature, (totals.get(signature) ?? 0) + 1)
			}
			const seen = new Map()
			for (const [sessionId, taskPaths] of tasksBySession) {
				const anchorNodes = taskPaths.map((taskPath) => nodes.get(taskPath)).filter((node) => node !== undefined)
				if (anchorNodes.length === 0) continue
				const signature = [...taskPaths].sort().join('|')
				const total = totals.get(signature) ?? 1
				const index = seen.get(signature) ?? 0
				seen.set(signature, index + 1)
				const centerX = anchorNodes.reduce((sum, anchor) => sum + anchor.x, 0) / anchorNodes.length
				const centerY = anchorNodes.reduce((sum, anchor) => sum + anchor.y, 0) / anchorNodes.length
				const centerZ = anchorNodes.reduce((sum, anchor) => sum + anchor.z, 0) / anchorNodes.length
				const centerLength = Math.hypot(centerX, centerY, centerZ)
				let baseDirection
				if (centerLength < 0.08) {
					const angle = hashFraction(`sdir|${signature}`) * TAU
					baseDirection = norm3(
						Math.cos(angle),
						(hashFraction(`sdiry|${signature}`) - 0.5) * 0.8,
						Math.sin(angle),
					)
				} else {
					baseDirection = { x: centerX / centerLength, y: centerY / centerLength, z: centerZ / centerLength }
				}
				let tangent = cross3(baseDirection, { x: 0, y: 1, z: 0 })
				if (Math.hypot(tangent.x, tangent.y, tangent.z) < 0.01) {
					tangent = cross3(baseDirection, { x: 1, y: 0, z: 0 })
				}
				tangent = norm3(tangent.x, tangent.y, tangent.z)
				const spread = total > 1 ? (index - (total - 1) / 2) * 0.62 : 0
				const cosSpread = Math.cos(spread)
				const sinSpread = Math.sin(spread)
				const direction = norm3(
					baseDirection.x * cosSpread + tangent.x * sinSpread,
					baseDirection.y * cosSpread + tangent.y * sinSpread,
					baseDirection.z * cosSpread + tangent.z * sinSpread,
				)
				const offset = Math.max(...anchorNodes.map((anchor) => anchor.radius)) + 0.145
					+ (hashFraction(`soff|${sessionId}`) - 0.5) * 0.03
				sessions.set(`s:${sessionId}`, {
					key: `s:${sessionId}`,
					sessionId,
					anchors: taskPaths.slice(),
					radius: 0.03 + (total > 1 ? 0.003 : 0),
					x: centerX + direction.x * offset,
					y: centerY + direction.y * offset,
					z: centerZ + direction.z * offset,
					seed: hashFraction(`session|${sessionId}`),
				})
			}

			let reach = 0
			for (const node of nodes.values()) {
				reach = Math.max(reach, Math.hypot(node.x, node.y, node.z) + node.radius)
			}
			for (const session of sessions.values()) {
				reach = Math.max(reach, Math.hypot(session.x, session.y, session.z) + session.radius)
			}
			return {
				nodes,
				sessions,
				links: mergeGraphLinks(graph.links),
				boundRadius: Math.max(1, reach + 0.12),
			}
		}

		/**
		 * 透视相机：根据轨道角度和目标构造投影函数。
		 * @param width - 画布宽度。
		 * @param height - 画布高度。
		 * @param camera - `{ yaw, pitch, zoom, target }`。
		 * @param baseDistance - 基础相机距离。
		 * @returns 投影器与相机基向量。
		 */
		function createProjector3D(width, height, camera, baseDistance) {
			const distance = baseDistance * camera.zoom
			const cosPitch = Math.cos(camera.pitch)
			const sinPitch = Math.sin(camera.pitch)
			const direction = {
				x: Math.sin(camera.yaw) * cosPitch,
				y: sinPitch,
				z: Math.cos(camera.yaw) * cosPitch,
			}
			const target = camera.target
			const cameraPos = {
				x: target.x + direction.x * distance,
				y: target.y + direction.y * distance,
				z: target.z + direction.z * distance,
			}
			const forward = { x: -direction.x, y: -direction.y, z: -direction.z }
			const rawRight = cross3(forward, { x: 0, y: 1, z: 0 })
			const right = Math.hypot(rawRight.x, rawRight.y, rawRight.z) < 1e-5
				? { x: 1, y: 0, z: 0 }
				: norm3(rawRight.x, rawRight.y, rawRight.z)
			const up = cross3(right, forward)
			const focal = (height / 2) / Math.tan((GRAPH_FOV_Y * Math.PI / 180) / 2)
			const project = (point) => {
				const rx = point.x - cameraPos.x
				const ry = point.y - cameraPos.y
				const rz = point.z - cameraPos.z
				const xc = rx * right.x + ry * right.y + rz * right.z
				const yc = rx * up.x + ry * up.y + rz * up.z
				const zc = rx * forward.x + ry * forward.y + rz * forward.z
				if (zc <= 0.05) return undefined
				return {
					x: width / 2 + (xc / zc) * focal,
					y: height / 2 - (yc / zc) * focal,
					z: zc,
					scale: focal / zc,
				}
			}
			return { project, cameraPos, right, up, forward, focal, distance, baseDistance, target }
		}

		/**
		 * 根据画布比例和场景包围球计算能完整容纳三维图的相机距离。
		 * @param scene - `buildScene3D` 的场景。
		 * @param width - 画布宽度。
		 * @param height - 画布高度。
		 * @returns 相机基础距离。
		 */
		function baseDistanceForScene(scene, width, height) {
			const radius = Math.max(0.2, scene?.boundRadius ?? 1)
			const aspect = width / Math.max(1, height)
			const halfY = ((GRAPH_FOV_Y * Math.PI) / 180) / 2
			const halfX = Math.atan(Math.tan(halfY) * aspect)
			const half = Math.max(0.12, Math.min(halfY, halfX) * 0.82)
			return Math.max(radius * 1.18, radius / Math.sin(half))
		}

		/**
		 * 平滑推进相机基础距离，避免会话/任务显隐时整个画面瞬间缩放。
		 * @param current - 当前距离；首帧可为 null/undefined。
		 * @param target - 目标距离。
		 * @param dt - 帧间隔秒数。
		 * @param reduced - 是否关闭动画。
		 * @returns 插值后的距离。
		 */
		function stepBaseDistance(current, target, dt, reduced) {
			if (reduced || !Number.isFinite(current)) return target
			const alpha = 1 - Math.exp(-Math.max(0, dt) / 0.22)
			return current + (target - current) * alpha
		}

		/**
		 * 创建默认相机。
		 * @returns `{ yaw, pitch, zoom, target }`。
		 */
		function createDefaultCamera() {
			return {
				yaw: DEFAULT_CAMERA_YAW,
				pitch: DEFAULT_CAMERA_PITCH,
				zoom: 1,
				target: { x: 0, y: 0, z: 0 },
			}
		}

		/**
		 * 复制相机状态，避免焦点/复原快照被后续拖拽或缩放覆盖。
		 * @param camera - `{ yaw, pitch, zoom, target }`。
		 * @returns 独立副本。
		 */
		function copyCameraState(camera) {
			return {
				yaw: camera.yaw,
				pitch: camera.pitch,
				zoom: camera.zoom,
				target: { x: camera.target.x, y: camera.target.y, z: camera.target.z },
			}
		}

		/**
		 * 将相机状态逐字段写回目标对象（保留目标对象引用，便于补间继续使用）。
		 * @param destination - 被写入的相机。
		 * @param source - 来源相机。
		 */
		function assignCameraState(destination, source) {
			destination.yaw = source.yaw
			destination.pitch = source.pitch
			destination.zoom = source.zoom
			destination.target.x = source.target.x
			destination.target.y = source.target.y
			destination.target.z = source.target.z
		}

		const clampNumber = (value, min, max) => Math.max(min, Math.min(max, value))

		/** 深空星点：屏幕空间星点，随相机角度产生视差并呼吸闪烁。 */
		const STAR_FIELD = (() => {
			let state = 0x9e3779b9
			const next = () => {
				state ^= state << 13
				state ^= state >>> 17
				state ^= state << 5
				return (state >>> 0) / 4294967296
			}
			return Array.from({ length: 250 }, (unused, index) => {
				const u = next()
				const v = next()
				const sizeRoll = next()
				const alphaRoll = next()
				const phase = next()
				const twinkleRoll = next()
				const kindRoll = index % 13
				return {
					u,
					v,
					size: sizeRoll > 0.95 ? 1.9 : sizeRoll > 0.72 ? 1.25 : sizeRoll > 0.36 ? 0.85 : 0.6,
					alpha: 0.16 + alphaRoll * 0.62,
					phase,
					twinkle: 0.55 + twinkleRoll * 0.9,
					color: kindRoll === 0 ? '255, 227, 190' : kindRoll === 1 || kindRoll === 2 ? '169, 200, 255' : '219, 231, 255',
				}
			})
		})()

		/* ------------------------------------------------------------------ */
		/* 三维关系图 Canvas 渲染                                              */
		/* ------------------------------------------------------------------ */

		/**
		 * 运行中的会话呼吸与字体/标签尺寸等公共属性直接沿用的绘图逻辑。
		 * 在这些辅助函数里时间 `time` 使用秒。
		 */
		function drawStarField(ctx, width, height, camera, time, reduced) {
			const shiftX = camera.yaw * 72
			const shiftY = -camera.pitch * 58
			for (const star of STAR_FIELD) {
				let x = (star.u * width + shiftX) % width
				let y = (star.v * height + shiftY) % height
				if (x < 0) x += width
				if (y < 0) y += height
				const twinkle = reduced ? 1 : 0.8 + 0.2 * Math.sin(time * star.twinkle + star.phase * TAU)
				ctx.fillStyle = `rgba(${star.color}, ${(star.alpha * twinkle).toFixed(3)})`
				ctx.beginPath()
				ctx.arc(x, y, star.size, 0, TAU)
				ctx.fill()
			}
		}

		function traceOrbitRing(ctx, projector, radius, rotation, time, reduced, dash, speed) {
			ctx.beginPath()
			const steps = 128
			let started = false
			for (let index = 0; index <= steps; index += 1) {
				const angle = (index / steps) * TAU + (reduced ? 0 : time * speed)
				const local = { x: Math.cos(angle) * radius, y: 0, z: Math.sin(angle) * radius }
				const world = rotate3(local, rotation)
				const screen = projector.project(world)
				if (screen === undefined) {
					started = false
					continue
				}
				if (!started) {
					ctx.moveTo(screen.x, screen.y)
					started = true
				} else {
					ctx.lineTo(screen.x, screen.y)
				}
			}
			ctx.setLineDash(dash ?? [])
		}

		function drawOrbits(ctx, width, height, projector, time, reduced) {
			const rings = [
				{ radius: 1.34, tiltX: 1.16, tiltZ: 0.22, alpha: 0.12, width: 1, speed: 0.012 },
				{ radius: 1.78, tiltX: 1.1, tiltZ: 0.3, alpha: 0.18, width: 1, dash: [2, 9], speed: 0.02 },
				{ radius: 2.22, tiltX: 1.2, tiltZ: 0.16, alpha: 0.075, width: 1, speed: -0.006 },
			]
			for (const ring of rings) {
				const rotation = makeRotation(ring.tiltX, 0, ring.tiltZ)
				ctx.save()
				if (ring.dash === undefined) {
					ctx.strokeStyle = `rgba(158, 184, 232, ${ring.alpha * 0.35})`
					ctx.lineWidth = 24
					traceOrbitRing(ctx, projector, ring.radius, rotation, time, reduced, undefined, ring.speed)
					ctx.stroke()
				}
				ctx.strokeStyle = `rgba(158, 184, 232, ${ring.alpha})`
				ctx.lineWidth = ring.dash === undefined ? ring.width : 1
				traceOrbitRing(ctx, projector, ring.radius, rotation, time, reduced, ring.dash, ring.speed)
				ctx.stroke()
				ctx.restore()
			}
		}

		/**
		 * 截短并投影一条三维二次贝塞尔曲线。
		 * @param from - 起点世界坐标。
		 * @param to - 终点世界坐标。
		 * @param projector - 投影器。
		 * @param radiusFrom - 起点截短半径（世界坐标）。
		 * @param radiusTo - 终点截短半径（世界坐标）。
		 * @param bendScale - 曲线弯曲比例。
		 * @param key - 用于确定性弯曲方向。
		 * @returns `{ points }`（屏幕点数组），不可见时 undefined。
		 */
		function sampleEdgeCurve3D(from, to, projector, radiusFrom, radiusTo, bendScale, key) {
			const dx = to.x - from.x
			const dy = to.y - from.y
			const dz = to.z - from.z
			const chord = Math.hypot(dx, dy, dz)
			if (chord < 1e-4) return undefined
			const chordVector = { x: dx, y: dy, z: dz }
			let perpendicular = cross3(chordVector, { x: 0, y: 1, z: 0 })
			let length = Math.hypot(perpendicular.x, perpendicular.y, perpendicular.z)
			if (length < 1e-4) {
				perpendicular = cross3(chordVector, { x: 0, y: 0, z: 1 })
				length = Math.hypot(perpendicular.x, perpendicular.y, perpendicular.z)
			}
			if (length < 1e-4) return undefined
			perpendicular = { x: perpendicular.x / length, y: perpendicular.y / length, z: perpendicular.z / length }
			const sign = hashFraction(`bend|${key}`) > 0.5 ? 1 : -1
			const amplitude = chord * (bendScale + hashFraction(`amp|${key}`) * 0.035)
			const control = {
				x: (from.x + to.x) / 2 + perpendicular.x * amplitude * sign,
				y: (from.y + to.y) / 2 + perpendicular.y * amplitude * sign,
				z: (from.z + to.z) / 2 + perpendicular.z * amplitude * sign,
			}
			const startTrim = Math.min(0.3, Math.max(0, radiusFrom) / chord)
			const endTrim = Math.min(0.3, Math.max(0, radiusTo) / chord)
			const tStart = startTrim
			const tEnd = 1 - endTrim
			if (tEnd - tStart < 0.05) return undefined
			const points = []
			const steps = 20
			for (let index = 0; index <= steps; index += 1) {
				const t = tStart + ((tEnd - tStart) * index) / steps
				const inverse = 1 - t
				const point = {
					x: inverse * inverse * from.x + 2 * inverse * t * control.x + t * t * to.x,
					y: inverse * inverse * from.y + 2 * inverse * t * control.y + t * t * to.y,
					z: inverse * inverse * from.z + 2 * inverse * t * control.z + t * t * to.z,
				}
				const screen = projector.project(point)
				if (screen === undefined) return undefined
				points.push(screen)
			}
			return { points }
		}

		/**
		 * 在 Canvas 上画一条带虚线、光晕、流动光点和箭头的三维关系边。
		 * @param ctx - Canvas 2D 上下文。
		 * @param job - 边绘制任务。
		 * @param time - 动画秒数。
		 */
		function drawEdgeJob(ctx, job, time) {
			const points = job.points
			if (points.length < 2 || job.opacity <= 0.002) return
			const rgb = colorRgb(job.color)
			const stroke = rgbaCss(rgb, job.opacity)
			const trace = () => {
				ctx.beginPath()
				ctx.moveTo(points[0].x, points[0].y)
				for (let index = 1; index < points.length; index += 1) ctx.lineTo(points[index].x, points[index].y)
			}
			ctx.save()
			ctx.lineCap = 'round'
			ctx.lineJoin = 'round'
			ctx.strokeStyle = stroke
			ctx.lineWidth = job.width
			if (job.active || job.flowing) {
				ctx.shadowColor = rgbaCss(rgb, 0.66 * job.opacity)
				ctx.shadowBlur = job.active ? 7 : 5
			}
			if (job.dash !== undefined) {
				ctx.setLineDash(job.dash)
				ctx.lineDashOffset = job.dashOffset ?? 0
			}
			trace()
			ctx.stroke()
			ctx.restore()
			if (job.beam === true && job.opacity > 0.02) {
				ctx.save()
				ctx.lineCap = 'round'
				ctx.strokeStyle = rgbaCss(mixRgb(rgb, [255, 255, 255], 0.32), 0.95 * job.opacity)
				ctx.lineWidth = 2.3
				ctx.setLineDash([1.8, 12])
				ctx.lineDashOffset = -((time * 15) % 14.5)
				ctx.shadowColor = stroke
				ctx.shadowBlur = 8
				trace()
				ctx.stroke()
				ctx.restore()
			}
			if (job.arrow) {
				const tip = points[points.length - 1]
				const prev = points[points.length - 2]
				const dx = tip.x - prev.x
				const dy = tip.y - prev.y
				const length = Math.hypot(dx, dy)
				if (length > 0.001) {
					const ux = dx / length
					const uy = dy / length
					const baseX = tip.x - ux * 7.4
					const baseY = tip.y - uy * 7.4
					const halfWidth = 3.2
					ctx.save()
					ctx.fillStyle = stroke
					ctx.beginPath()
					ctx.moveTo(tip.x, tip.y)
					ctx.lineTo(baseX - uy * halfWidth, baseY + ux * halfWidth)
					ctx.lineTo(baseX + uy * halfWidth, baseY - ux * halfWidth)
					ctx.closePath()
					ctx.fill()
					ctx.restore()
				}
			}
		}

		/**
		 * 绘制三维星图的一帧：星点、轨道环、三维边、晶体节点和屏幕空间标签。
		 * @param ctx - Canvas 2D 上下文。
		 * @param width - 画布 CSS 宽度。
		 * @param height - 画布 CSS 高度。
		 * @param frame - 场景、相机、焦点和动画状态。
		 * @returns `{ hits, busyTop, busyBottom }`。
		 */
		function drawGraphScene(ctx, width, height, frame) {
			const {
				scene, visual, projector, camera, time, reduced, focus, focusTarget,
				hovered, selectedPath, statuses, sessions, sessionStatus, pulsingTasks, parentOf,
			} = frame
			const hits = new Map()
			const animate = !reduced && visual.nodes.size + visual.sessions.size <= 250
			ctx.clearRect(0, 0, width, height)
			drawStarField(ctx, width, height, camera, time, reduced)
			drawOrbits(ctx, width, height, projector, time, reduced)

			const taskEntries = []
			for (const entry of visual.nodes.values()) {
				if (entry.opacity <= 0.003) continue
				const seed = entry.seed ?? 0
				const bobX = animate ? Math.cos(time * 0.5 + seed * TAU) * 0.008 : 0
				const bobY = animate ? Math.sin(time * 0.72 + seed * TAU) * 0.012 : 0
				const position = { x: entry.x + bobX, y: entry.y + bobY, z: entry.z }
				const screen = projector.project(position)
				if (screen === undefined) continue
				const screenR = entry.radius * screen.scale
				taskEntries.push({ key: `t:${entry.path}`, kind: 'task', entry, position, screen, screenR })
			}
			const taskByPath = new Map(taskEntries.map((item) => [item.entry.path, item]))

			const sessionEntries = []
			for (const entry of visual.sessions.values()) {
				if (entry.opacity <= 0.003) continue
				const seed = entry.seed ?? 0
				const bobX = animate ? Math.cos(time * 0.45 + seed * TAU) * 0.006 : 0
				const bobY = animate ? Math.sin(time * 0.68 + seed * TAU) * 0.009 : 0
				const position = { x: entry.x + bobX, y: entry.y + bobY, z: entry.z }
				const screen = projector.project(position)
				if (screen === undefined) continue
				const screenR = entry.radius * screen.scale
				const view = sessionStatusView(entry.sessionId, sessions, sessionStatus)
				const related = focus === null
					|| focus.sessions.has(entry.sessionId)
					|| entry.anchors.some((taskPath) => focus.tasks.has(taskPath))
				const dimmed = focus !== null && !related
				sessionEntries.push({
					key: entry.key,
					kind: 'session',
					entry,
					position,
					screen,
					screenR,
					view,
					color: sessionColorOfState(view.state),
					related,
					dimmed,
					hovered: hovered === entry.key,
					seed,
				})
			}
			const edgeJobs = []
			const focusedTask = focusTarget !== '' && !focusTarget.startsWith('s:') ? focusTarget : ''
			for (const link of scene.links) {
				const source = taskByPath.get(link.source)
				const target = taskByPath.get(link.target)
				if (source === undefined || target === undefined) continue
				const related = focus !== null && (focus.tasks.has(link.source) || focus.tasks.has(link.target))
				const dimmed = focus !== null && !related
				const flowing = link.type === 'project'
					&& pulsingTasks.has(link.source) && pulsingTasks.has(link.target)
					&& (parentOf.get(link.source) === link.target || parentOf.get(link.target) === link.source)
				const focusedEndpoint = focusedTask === ''
					? undefined
					: link.source === focusedTask ? target : link.target === focusedTask ? source : undefined
				let color = flowing ? '#7dd3fc' : link.type === 'dep' ? '#e7b45c' : '#7f9fd6'
				if (!flowing && related && focus !== null) {
					color = focusedEndpoint !== undefined
						? taskNodeColor(focusedEndpoint.entry.task, statuses)
						: link.type === 'dep' ? '#f2bb60' : '#8ab7ff'
				}
				const active = focus !== null && related
				const curve = sampleEdgeCurve3D(
					source.position, target.position, projector,
					source.entry.radius * 1.05,
					target.entry.radius * 1.05 + (link.type === 'dep' ? 0.012 : 0),
					link.type === 'dep' ? 0.075 : 0.1,
					`${link.type}|${link.source}|${link.target}`,
				)
				if (curve === undefined) continue
				const dash = flowing ? { dash: [5, 5], dashOffset: -((time * 34) % 10) }
					: link.type === 'project' && !active ? { dash: [3, 6], dashOffset: 0 }
						: undefined
				edgeJobs.push({
					points: curve.points,
					color,
					opacity: (dimmed ? 0.04 : active ? 1 : link.type === 'dep' ? 0.72 : 0.52)
						* Math.min(source.entry.opacity, target.entry.opacity),
					width: flowing ? 1.7 : active ? 1.6 : link.type === 'dep' ? 1.2 : 1.05,
					dash: dash?.dash,
					dashOffset: dash?.dashOffset,
					active,
					dimmed,
					flowing,
					beam: active && !flowing,
					arrow: link.type === 'dep',
				})
			}
			for (const item of sessionEntries) {
				const entry = item.entry
				const running = item.view.state === 'running'
				for (const anchorPath of entry.anchors) {
					const anchor = taskByPath.get(anchorPath)
					if (anchor === undefined) continue
					const curve = sampleEdgeCurve3D(
						item.position, anchor.position, projector,
						entry.radius * 1.05,
						anchor.entry.radius * 1.05,
						0.035,
						`session|${entry.sessionId}|${anchorPath}`,
					)
					if (curve === undefined) continue
					const active = focus !== null && item.related
					const dash = running ? { dash: [3, 5], dashOffset: -((time * 24) % 8) }
						: active ? undefined : { dash: [2, 3], dashOffset: 0 }
					edgeJobs.push({
						points: curve.points,
						color: item.color,
						opacity: (item.dimmed ? 0.04 : 0.8) * Math.min(entry.opacity, anchor.entry.opacity),
						width: active ? 1.4 : running ? 1.15 : 0.95,
						dash: dash?.dash,
						dashOffset: dash?.dashOffset,
						active,
						dimmed: item.dimmed,
						flowing: running,
						beam: active && !running,
						arrow: false,
					})
				}
			}
			edgeJobs.sort((a, b) => (a.active ? 2 : a.dimmed ? 0 : 1) - (b.active ? 2 : b.dimmed ? 0 : 1))
			for (const job of edgeJobs) drawEdgeJob(ctx, job, time)

			const drawGemNode = (item, options) => {
				const entry = item.entry
				const alpha = Math.max(0, entry.opacity) * (options.dimmed ? 0.16 : 1)
				if (alpha <= 0.004 || item.screenR <= 0.05) return
				const baseSource = colorRgb(options.colorHex)
				const base = options.dimmed ? mixRgb(baseSource, [122, 134, 157], 0.55) : baseSource
				const cx = item.screen.x
				const cy = item.screen.y
				const present = options.hovered || options.selected
				const small = options.small === true
				// 只有会话卫星按状态额外泛光；任务节点保持基础柔光。
				// 执行中：蓝色光晕呼吸渐入渐出；未读完成/待处理/失败：对应状态色常亮光晕。
				let sessionGlow = 0
				let haloRadiusFactor = present ? 3.15 : 2.75
				if (small) {
					if (options.sessionState === 'running') {
						const breath = reduced ? 0.62 : 0.5 + 0.5 * Math.sin(time * 2.7 + (options.seed ?? 0) * TAU)
						sessionGlow = 0.24 + 0.68 * breath
						haloRadiusFactor = 4 + 0.55 * breath
					} else if (options.sessionState === 'done' || options.sessionState === 'pending' || options.sessionState === 'failed') {
						sessionGlow = 0.75
						haloRadiusFactor = 4.35
					}
				}
				let haloStrength
				if (options.dimmed) {
					haloStrength = 0.04
				} else if (small && sessionGlow > 0) {
					haloStrength = present ? Math.max(0.92, sessionGlow) : sessionGlow
				} else if (present) {
					haloStrength = 0.46
				} else if (options.related && focus !== null) {
					haloStrength = 0.28
				} else if (options.pulsing) {
					haloStrength = 0.3
				} else {
					haloStrength = 0.18
				}
				const haloRadius = Math.max(7, item.screenR * haloRadiusFactor)
				ctx.save()
				ctx.globalCompositeOperation = 'lighter'
				const glow = ctx.createRadialGradient(cx, cy, item.screenR * 0.25, cx, cy, haloRadius)
				glow.addColorStop(0, rgbaCss(base, haloStrength))
				glow.addColorStop(0.42, rgbaCss(base, haloStrength * 0.36))
				glow.addColorStop(1, rgbaCss(base, 0))
				ctx.fillStyle = glow
				ctx.beginPath()
				ctx.arc(cx, cy, haloRadius, 0, TAU)
				ctx.fill()
				ctx.restore()

				const seed = options.seed ?? 0
				const isObsidian = options.meshKind === 'obsidian'
				const spin = animate
					? (options.meshKind === 'octahedron' && options.small === true
						? 0.22 + seed * 0.25
						: isObsidian ? 0.26 + (seed % 0.3) * 0.32 : 0.32 + (seed % 0.3) * 0.4)
					: 0
				const ax = (seed - 0.5) * 1.1 + time * spin * 0.7
				const ay = seed * TAU + time * spin
				const az = (seed - 0.5) * 1.3 + time * spin * 0.35
				const rotation = makeRotation(ax, ay, az)
				const mesh = meshOf(options.meshKind)
				const worldVertices = mesh.vertices.map((vertex) => {
					const rotated = rotate3(vertex, rotation)
					return {
						x: item.position.x + rotated.x * options.radius,
						y: item.position.y + rotated.y * options.radius,
						z: item.position.z + rotated.z * options.radius,
					}
				})
				const projected = worldVertices.map((point) => projector.project(point))
				const faces = []
				for (const face of mesh.faces) {
					const pa = projected[face.a]
					const pb = projected[face.b]
					const pc = projected[face.c]
					if (pa === undefined || pb === undefined || pc === undefined) continue
					const normal = rotate3(face.normal, rotation)
					const a = worldVertices[face.a]
					const b = worldVertices[face.b]
					const c = worldVertices[face.c]
					const centerX = (a.x + b.x + c.x) / 3
					const centerY = (a.y + b.y + c.y) / 3
					const centerZ = (a.z + b.z + c.z) / 3
					let toCamX = projector.cameraPos.x - centerX
					let toCamY = projector.cameraPos.y - centerY
					let toCamZ = projector.cameraPos.z - centerZ
					const toCamLength = Math.hypot(toCamX, toCamY, toCamZ) || 1
					toCamX /= toCamLength
					toCamY /= toCamLength
					toCamZ /= toCamLength
					const facing = normal.x * toCamX + normal.y * toCamY + normal.z * toCamZ
					if (facing <= 0.015) continue
					const lambert = Math.max(0, normal.x * LIGHT_3D.x + normal.y * LIGHT_3D.y + normal.z * LIGHT_3D.z)
					const rim = (1 - Math.min(1, facing)) ** 2
					faces.push({
						pa, pb, pc,
						depth: (pa.z + pb.z + pc.z) / 3,
						lambert,
						rim,
						lum: 0.54 + 0.68 * lambert + 0.16 * rim,
					})
				}
				faces.sort((a, b) => b.depth - a.depth)
				ctx.save()
				ctx.globalAlpha = alpha
				ctx.lineJoin = 'round'
				for (const face of faces) {
					const shaded = shadeRgb(base, face.lum)
					ctx.beginPath()
					ctx.moveTo(face.pa.x, face.pa.y)
					ctx.lineTo(face.pb.x, face.pb.y)
					ctx.lineTo(face.pc.x, face.pc.y)
					ctx.closePath()
					const fill = rgbaCss(shaded, 1)
					ctx.fillStyle = fill
					ctx.fill()
					// 黑曜石同色细描边封住切面缝隙，但不画白色棱线，保留整块暗紫晶石的观感。
					ctx.strokeStyle = isObsidian ? fill : `rgba(255,255,255,${(0.07 + face.lambert * 0.2).toFixed(3)})`
					ctx.lineWidth = isObsidian ? 0.75 : 0.65
					ctx.stroke()
				}
				if (item.screenR > 4) {
					const hx = cx - item.screenR * 0.3
					const hy = cy - item.screenR * 0.34
					const hr = item.screenR * 0.62
					const spec = ctx.createRadialGradient(hx, hy, 0, hx, hy, hr)
					spec.addColorStop(0, 'rgba(255,255,255,0.42)')
					spec.addColorStop(0.45, 'rgba(255,255,255,0.12)')
					spec.addColorStop(1, 'rgba(255,255,255,0)')
					ctx.fillStyle = spec
					ctx.beginPath()
					ctx.arc(hx, hy, hr, 0, TAU)
					ctx.fill()
				}
				ctx.restore()

				ctx.save()
				ctx.lineCap = 'round'
				if (options.selected) {
					ctx.strokeStyle = rgbaCss([185, 213, 255], 0.86 * alpha)
					ctx.lineWidth = 1.3
					ctx.setLineDash([2, 5])
					ctx.lineDashOffset = -((time * 10) % 7)
					ctx.beginPath()
					ctx.arc(cx, cy, item.screenR * 1.55, 0, TAU)
					ctx.stroke()
				}
				if (options.pulsing) {
					const breath = reduced ? 0.6 : 0.5 + 0.5 * Math.sin(time * 2.8 + seed * TAU)
					ctx.strokeStyle = rgbaCss([125, 211, 252], (0.35 + breath * 0.45) * alpha)
					ctx.lineWidth = 1.2
					ctx.beginPath()
					ctx.arc(cx, cy, item.screenR * (1.34 + breath * 0.24), 0, TAU)
					ctx.stroke()
				} else if (options.hovered && !options.selected) {
					ctx.strokeStyle = rgbaCss([220, 235, 255], 0.55 * alpha)
					ctx.lineWidth = 1
					ctx.beginPath()
					ctx.arc(cx, cy, item.screenR * 1.38, 0, TAU)
					ctx.stroke()
				}
				ctx.restore()

				hits.set(item.key, {
					x: cx,
					y: cy,
					r: Math.max(10, item.screenR * 1.35),
					opacity: entry.opacity,
				})
			}

			const renderItems = [
				...taskEntries.map((item) => ({ item, kind: 'task' })),
				...sessionEntries.map((item) => ({ item, kind: 'session' })),
			].sort((a, b) => b.item.screen.z - a.item.screen.z)
			for (const { item, kind } of renderItems) {
				if (kind === 'task') {
					const entry = item.entry
					const related = focus === null || focus.tasks.has(entry.path)
					const dimmed = focus !== null && !related
					drawGemNode(item, {
						colorHex: taskNodeColor(entry.task, statuses),
						meshKind: entry.mesh,
						radius: entry.radius,
						seed: entry.seed,
						hovered: hovered === entry.path,
						selected: selectedPath === entry.path,
						pulsing: pulsingTasks.has(entry.path),
						related,
						dimmed,
					})
				} else {
					drawGemNode(item, {
						colorHex: item.color,
						meshKind: 'octahedron',
						radius: item.entry.radius,
						seed: item.seed,
						hovered: item.hovered,
						selected: false,
						pulsing: item.view.state === 'running',
						related: item.related,
						dimmed: item.dimmed,
						small: true,
						sessionState: item.view.state,
					})
				}
			}

			const labelEntries = taskEntries
				.filter((item) => item.entry.opacity > 0.12)
				.map((item) => ({
					task: item.entry.task,
					x: item.screen.x,
					y: item.screen.y,
					radius: Math.max(4, item.screenR),
					opacity: item.entry.opacity,
				}))
			const planned = planLabels(
				labelEntries,
				1.2,
				(path) => (path === hovered ? 0 : path === selectedPath ? 1 : pulsingTasks.has(path) ? 2 : 3),
				{ x1: 6, y1: 6, x2: width - 6, y2: height - 6 },
				true,
			)
			ctx.save()
			ctx.font = `500 ${LABEL_FONT_SIZE}px ${LABEL_FONT_FAMILY}`
			ctx.textBaseline = 'alphabetic'
			ctx.lineJoin = 'round'
			for (const [path, label] of planned.labels) {
				const item = taskByPath.get(path)
				if (item === undefined) continue
				const entry = item.entry
				let alpha = entry.opacity
				if (focus !== null && !focus.tasks.has(path)) alpha *= 0.12
				else if (path === hovered || path === selectedPath || focus !== null) alpha *= 1
				else if (planned.soft.has(path)) alpha *= 0.56
				else alpha *= 0.9
				if (alpha <= 0.015) continue
				ctx.textAlign = label.anchor === 'middle' ? 'center' : label.anchor === 'end' ? 'right' : 'left'
				ctx.lineWidth = 4
				ctx.strokeStyle = rgbaCss([4, 8, 18], 0.94 * alpha)
				for (let index = 0; index < label.lines.length; index += 1) {
					ctx.strokeText(label.lines[index], label.x, label.y + index * LABEL_LINE_HEIGHT)
				}
				ctx.fillStyle = rgbaCss([232, 238, 252], alpha)
				for (let index = 0; index < label.lines.length; index += 1) {
					ctx.fillText(label.lines[index], label.x, label.y + index * LABEL_LINE_HEIGHT)
				}
			}
			ctx.restore()

			const legendHeight = 198
			const legendWidth = 315
			const busy = (atTop) => {
				const y1 = atTop ? 12 : height - legendHeight - 10
				const y2 = atTop ? legendHeight + 10 : height - 10
				return [...taskEntries, ...sessionEntries].some((item) => {
					const radius = item.screenR * 1.6 + 6
					return item.screen.x + radius > 12 && item.screen.x - radius < legendWidth
						&& item.screen.y + radius > y1 && item.screen.y - radius < y2
				})
			}
			return { hits, busyTop: busy(true), busyBottom: busy(false) }
		}

		/* ------------------------------------------------------------------ */
		/* 三维场景组件：Canvas、相机控制与可聚焦节点命中层                    */
		/* ------------------------------------------------------------------ */

		/**
		 * 把新的场景目标写入视觉补间表：新节点从透明淡入；会话节点从关联任务中心
		 * 淡入并向外展开，隐藏时缩回任务中心并淡出，移除后删除。
		 * @param visual - `{ scene, nodes, sessions }`。
		 * @param scene - `buildScene3D` 的场景。
		 */
		function syncVisualScene(visual, scene) {
			const anchorCenter = (anchors) => {
				const points = anchors
					.map((path) => scene.nodes.get(path))
					.filter((node) => node !== undefined)
				if (points.length === 0) return undefined
				return {
					x: points.reduce((sum, node) => sum + node.x, 0) / points.length,
					y: points.reduce((sum, node) => sum + node.y, 0) / points.length,
					z: points.reduce((sum, node) => sum + node.z, 0) / points.length,
				}
			}
			const seenTasks = new Set()
			for (const node of scene.nodes.values()) {
				seenTasks.add(node.path)
				const existing = visual.nodes.get(node.path)
				if (existing === undefined) {
					visual.nodes.set(node.path, {
						path: node.path,
						task: node.task,
						mesh: node.mesh,
						seed: node.seed,
						radius: node.radius,
						x: node.x,
						y: node.y,
						z: node.z,
						targetX: node.x,
						targetY: node.y,
						targetZ: node.z,
						targetRadius: node.radius,
						opacity: 0,
						targetOpacity: 1,
						leaving: false,
					})
				} else {
					existing.task = node.task
					existing.mesh = node.mesh
					existing.seed = node.seed
					existing.targetRadius = node.radius
					existing.targetX = node.x
					existing.targetY = node.y
					existing.targetZ = node.z
					existing.targetOpacity = 1
					existing.leaving = false
				}
			}
			for (const [path, existing] of visual.nodes) {
				if (seenTasks.has(path)) continue
				existing.leaving = true
				existing.targetOpacity = 0
			}

			const seenSessions = new Set()
			for (const session of scene.sessions.values()) {
				seenSessions.add(session.key)
				const existing = visual.sessions.get(session.key)
				if (existing === undefined) {
					const origin = anchorCenter(session.anchors)
					visual.sessions.set(session.key, {
						key: session.key,
						sessionId: session.sessionId,
						anchors: session.anchors.slice(),
						seed: session.seed,
						radius: Math.max(0.005, session.radius * 0.3),
						x: origin?.x ?? session.x,
						y: origin?.y ?? session.y,
						z: origin?.z ?? session.z,
						targetX: session.x,
						targetY: session.y,
						targetZ: session.z,
						targetRadius: session.radius,
						opacity: 0,
						targetOpacity: 1,
						leaving: false,
					})
				} else {
					existing.anchors = session.anchors.slice()
					existing.seed = session.seed
					existing.targetRadius = session.radius
					existing.targetX = session.x
					existing.targetY = session.y
					existing.targetZ = session.z
					existing.targetOpacity = 1
					existing.leaving = false
				}
			}
			for (const [key, existing] of visual.sessions) {
				if (seenSessions.has(key)) continue
				existing.leaving = true
				existing.targetOpacity = 0
				existing.targetRadius = Math.max(0.005, existing.radius * 0.3)
				const origin = anchorCenter(existing.anchors)
				if (origin !== undefined) {
					existing.targetX = origin.x
					existing.targetY = origin.y
					existing.targetZ = origin.z
				}
			}
		}

		/**
		 * 推进三维节点/会话的位置、半径和透明度补间。
		 * @param visual - 视觉补间表。
		 * @param dt - 帧间隔秒数。
		 * @param reduced - 是否关闭动画。
		 */
		function stepVisualScene(visual, dt, reduced) {
			const alpha = reduced ? 1 : 1 - Math.exp(-dt / 0.12)
			const advance = (map, key) => {
				for (const [id, entry] of map) {
					entry.x += (entry.targetX - entry.x) * alpha
					entry.y += (entry.targetY - entry.y) * alpha
					entry.z += (entry.targetZ - entry.z) * alpha
					entry.radius += (entry.targetRadius - entry.radius) * alpha
					entry.opacity += (entry.targetOpacity - entry.opacity) * alpha
					if (entry.leaving && entry.opacity < 0.01) map.delete(id)
				}
			}
			advance(visual.nodes)
			advance(visual.sessions)
		}

		/**
		 * 三维关系图组件：维护相机、Canvas 绘制循环、可聚焦节点按钮和动态图例位置。
		 * @param props - 场景、任务/会话数据、焦点与事件回调。
		 */
		function GraphSceneView(props) {
			const {
				scene, statuses, sessions, sessionStatus, focus, focusTarget,
				hovered, setHovered, selectedPath, onSelect, onOpenSession,
				pulsingTasks, parentOf, showLegend, fitSignal, focusSignal, size,
			} = props
			const canvasRef = useRef(null)
			const legendRef = useRef(null)
			const hitElementsRef = useRef(new Map())
			const cameraDesiredRef = useRef(createDefaultCamera())
			const cameraRef = useRef(createDefaultCamera())
			/** 平滑后的相机基础距离，避免场景边界变化造成瞬间缩放。 */
			const baseDistanceRef = useRef(null)
			/** 聚焦任务前的相机快照；点击空白或关闭详情时复原。 */
			const preFocusCameraRef = useRef(null)
			const frameInfoRef = useRef(null)
			const visualRef = useRef({ scene: null, nodes: new Map(), sessions: new Map() })
			const dragRef = useRef(null)
			const [dragging, setDragging] = useState(false)
			const modelRef = useRef(null)
			modelRef.current = {
				scene, statuses, sessions, sessionStatus, focus, focusTarget,
				hovered, selectedPath, pulsingTasks, parentOf, size,
			}

			useEffect(() => {
				if (fitSignal <= 0) return
				preFocusCameraRef.current = null
				assignCameraState(cameraDesiredRef.current, createDefaultCamera())
			}, [fitSignal])

			useEffect(() => {
				if (selectedPath !== '') return
				const snapshot = preFocusCameraRef.current
				if (snapshot === null) return
				preFocusCameraRef.current = null
				assignCameraState(cameraDesiredRef.current, snapshot)
			}, [selectedPath])

			useEffect(() => {
				const host = canvasRef.current?.parentElement
				if (host === null || host === undefined) return undefined
				const onWheel = (event) => {
					event.preventDefault()
					const desired = cameraDesiredRef.current
					const capped = clampNumber(event.deltaY, -160, 160)
					desired.zoom = clampNumber(desired.zoom * Math.exp(capped * 0.0012), 0.55, 2.2)
				}
				host.addEventListener('wheel', onWheel, { passive: false })
				return () => host.removeEventListener('wheel', onWheel)
			}, [])

			useEffect(() => {
				const canvas = canvasRef.current
				if (canvas === null) return undefined
				const ctx = canvas.getContext('2d')
				if (ctx === null) return undefined
				const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
				let raf = 0
				let last = typeof performance === 'undefined' ? Date.now() : performance.now()
				const start = last
				const draw = (timestamp) => {
					raf = requestAnimationFrame(draw)
					const model = modelRef.current
					const width = Math.max(1, model.size.width)
					const height = Math.max(1, model.size.height)
					const dpr = Math.min(2, typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1)
					const backingWidth = Math.max(1, Math.round(width * dpr))
					const backingHeight = Math.max(1, Math.round(height * dpr))
					if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
						canvas.width = backingWidth
						canvas.height = backingHeight
					}
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
					const now = typeof timestamp === 'number' ? timestamp : last
					const dt = clampNumber((now - last) / 1000, 0.001, 0.05)
					last = now
					const time = reduced ? 0 : (now - start) / 1000
					const visual = visualRef.current
					if (visual.scene !== model.scene) {
						syncVisualScene(visual, model.scene)
						visual.scene = model.scene
					}
					stepVisualScene(visual, dt, reduced)
					const desired = cameraDesiredRef.current
					const camera = cameraRef.current
					if (reduced) {
						camera.yaw = desired.yaw
						camera.pitch = desired.pitch
						camera.zoom = desired.zoom
						camera.target.x = desired.target.x
						camera.target.y = desired.target.y
						camera.target.z = desired.target.z
					} else {
						const cameraAlpha = 1 - Math.exp(-dt / 0.08)
						camera.yaw += (desired.yaw - camera.yaw) * cameraAlpha
						camera.pitch += (desired.pitch - camera.pitch) * cameraAlpha
						camera.zoom += (desired.zoom - camera.zoom) * cameraAlpha
						camera.target.x += (desired.target.x - camera.target.x) * cameraAlpha
						camera.target.y += (desired.target.y - camera.target.y) * cameraAlpha
						camera.target.z += (desired.target.z - camera.target.z) * cameraAlpha
					}
					const targetBaseDistance = baseDistanceForScene(model.scene, width, height)
					baseDistanceRef.current = stepBaseDistance(baseDistanceRef.current, targetBaseDistance, dt, reduced)
					const projector = createProjector3D(width, height, camera, baseDistanceRef.current)
					frameInfoRef.current = {
						focal: projector.focal,
						distance: projector.distance,
						right: projector.right,
						up: projector.up,
					}
					const result = drawGraphScene(ctx, width, height, {
						...model,
						camera,
						visual,
						projector,
						time,
						reduced,
					})
					for (const [key, element] of hitElementsRef.current) {
						const hit = result.hits.get(key)
						if (hit === undefined) {
							element.style.visibility = 'hidden'
							continue
						}
						const radius = hit.r
						element.style.visibility = 'visible'
						element.style.width = `${(radius * 2).toFixed(1)}px`
						element.style.height = `${(radius * 2).toFixed(1)}px`
						element.style.transform = `translate(${(hit.x - radius).toFixed(1)}px, ${(hit.y - radius).toFixed(1)}px)`
						element.style.opacity = String(clampNumber(hit.opacity, 0.05, 1))
					}
					const legend = legendRef.current
					if (legend !== null) legend.dataset.position = result.busyBottom && !result.busyTop ? 'top' : 'bottom'
				}
				raf = requestAnimationFrame(draw)
				return () => cancelAnimationFrame(raf)
			}, [])

			const onCanvasPointerDown = (event) => {
				if (event.button !== 0 && event.button !== 2) return
				if (dragRef.current !== null) return
				const pan = event.button === 2 || event.shiftKey
				const desired = cameraDesiredRef.current
				dragRef.current = {
					pointerId: event.pointerId,
					x: event.clientX,
					y: event.clientY,
					mode: pan ? 'pan' : 'orbit',
					moved: false,
					yaw: desired.yaw,
					pitch: desired.pitch,
					target: { ...desired.target },
				}
				setDragging(true)
				event.currentTarget.setPointerCapture?.(event.pointerId)
				event.preventDefault()
			}
			const onCanvasPointerMove = (event) => {
				const drag = dragRef.current
				if (drag === null || drag.pointerId !== event.pointerId) return
				const desired = cameraDesiredRef.current
				const dx = event.clientX - drag.x
				const dy = event.clientY - drag.y
				if (drag.moved !== true) {
					if (Math.hypot(dx, dy) < CANVAS_CLICK_TRAVEL) return
					drag.moved = true
				}
				if (drag.mode === 'orbit') {
					desired.yaw = drag.yaw - dx * 0.0052
					desired.pitch = clampNumber(drag.pitch + dy * 0.0052, -1.12, 1.12)
				} else {
					const info = frameInfoRef.current
					if (info === null) return
					const scale = info.distance / info.focal
					desired.target.x = drag.target.x - info.right.x * dx * scale + info.up.x * dy * scale
					desired.target.y = drag.target.y - info.right.y * dx * scale + info.up.y * dy * scale
					desired.target.z = drag.target.z - info.right.z * dx * scale + info.up.z * dy * scale
				}
				event.preventDefault()
			}
			const endCanvasPointer = (event) => {
				const drag = dragRef.current
				if (drag === null) return
				dragRef.current = null
				setDragging(false)
				if (event?.pointerId !== undefined) event.currentTarget.releasePointerCapture?.(event.pointerId)
				if (drag.mode === 'orbit' && drag.moved !== true) {
					const snapshot = preFocusCameraRef.current
					if (snapshot !== null) {
						preFocusCameraRef.current = null
						assignCameraState(cameraDesiredRef.current, snapshot)
					}
					setHovered('')
					if (selectedPath !== '' && typeof onSelect === 'function') onSelect('')
				}
			}
			const cancelCanvasPointer = () => {
				dragRef.current = null
				setDragging(false)
			}

			const registerHitElement = (key) => (element) => {
				if (element === null || element === undefined) hitElementsRef.current.delete(key)
				else hitElementsRef.current.set(key, element)
			}

			// 点击任务节点：把相机目标移到该节点并拉近；首次聚焦前保存视角，供取消聚焦时复原。
			const focusOnTask = (path) => {
				const visualEntry = visualRef.current.nodes.get(path)
				const node = visualEntry ?? scene.nodes.get(path)
				if (node === undefined) return
				if (preFocusCameraRef.current === null) {
					preFocusCameraRef.current = copyCameraState(cameraDesiredRef.current)
				}
				const desired = cameraDesiredRef.current
				desired.target.x = node.x
				desired.target.y = node.y
				desired.target.z = node.z
				desired.zoom = FOCUS_CAMERA_ZOOM
			}

			// 已有选中任务时（例如从看板切到关系图，或从任务页签跳转）触发与点击节点一致的聚焦拉近。
			useEffect(() => {
				if (selectedPath === '') return
				focusOnTask(selectedPath)
			}, [selectedPath, focusSignal])

			const taskButtons = [...scene.nodes.values()].map((node) => h('button', {
				key: `t:${node.path}`,
				type: 'button',
				className: 'tng-node-hit',
				title: node.task.title,
				'aria-label': node.task.title,
				ref: registerHitElement(`t:${node.path}`),
				onPointerEnter: () => setHovered(node.path),
				onPointerLeave: () => setHovered((current) => (current === node.path ? '' : current)),
				onFocus: () => setHovered(node.path),
				onBlur: () => setHovered((current) => (current === node.path ? '' : current)),
				onClick: (event) => {
					event.stopPropagation()
					focusOnTask(node.path)
					onSelect(node.path)
				},
			}))
			const sessionButtons = [...scene.sessions.values()].map((session) => {
				const view = sessionStatusView(session.sessionId, sessions, sessionStatus)
				const title = sessions?.byId?.[session.sessionId]?.displayTitle ?? session.sessionId
				const description = `${title} · ${sessionStatusText(view)}`
				return h('button', {
					key: session.key,
					type: 'button',
					className: 'tng-node-hit tng-session-hit',
					title: description,
					'aria-label': description,
					ref: registerHitElement(session.key),
					onPointerEnter: () => setHovered(session.key),
					onPointerLeave: () => setHovered((current) => (current === session.key ? '' : current)),
					onFocus: () => setHovered(session.key),
					onBlur: () => setHovered((current) => (current === session.key ? '' : current)),
					onClick: (event) => {
						event.stopPropagation()
						if (typeof onOpenSession === 'function') onOpenSession(session.sessionId)
					},
				})
			})

			return h(React.Fragment, null,
				h('canvas', {
					className: 'tng-graph',
					ref: canvasRef,
					'data-dragging': dragging,
					onPointerDown: onCanvasPointerDown,
					onPointerMove: onCanvasPointerMove,
					onPointerUp: endCanvasPointer,
					onPointerCancel: cancelCanvasPointer,
					onLostPointerCapture: cancelCanvasPointer,
					onContextMenu: (event) => event.preventDefault(),
				}),
				taskButtons,
				sessionButtons,
				showLegend === false ? null : h('div', {
					className: 'tng-legend',
					ref: legendRef,
					'data-position': 'bottom',
				},
					h('div', { className: 'tng-legend-title' }, '图例'),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-swatch', style: { background: '#f6b74d' } }), '阻塞依赖 · 箭头指向被阻塞方'),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-swatch', style: { background: '#84a4dd' } }), '项目 / 子任务'),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-ring' }), '黑曜石=完成 · 菱形=进行中 · 三角=延迟 · 晶簇=未开始'),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-swatch', style: { background: 'transparent' } }), '同一优先级里：父任务靠内 · 子任务靠外'),
					h('div', { className: 'tng-legend-row' },
						h('span', { className: 'tng-legend-dots' },
							h('i', { style: { background: SESSION_COLORS.running } }),
							h('i', { style: { background: SESSION_COLORS.done } }),
							h('i', { style: { background: SESSION_COLORS.pending } }),
						),
						'会话：蓝=执行中 · 绿=未读完成 · 黄=待审核'),
					h('div', { className: 'tng-legend-divider' }),
					h('div', { className: 'tng-legend-stats' }, `节点 ${scene.nodes.size} · 会话 ${scene.sessions.size} · 边 ${scene.links.length}`),
				),
				h('div', { className: 'tng-graph-hint' }, '拖拽空白旋转视角 · 右键平移 · 滚轮缩放 · 点击节点聚焦 · 点空白复原'),
			)
		}

		/**
		 * 关系图页面：布局与焦点计算后交给三维场景组件渲染。
		 * @param props - 任务、状态、索引、筛选开关和选择/会话回调。
		 */
		function GraphView(props) {
			const {
				tasks, statuses, index, selectedPath, onSelect, showLegend, fitSignal,
				focusSignal, sessions, sessionStatus, archivedIds, onOpenSession, showSessions = true,
			} = props
			const spacing = spacingOf(props.spacing)
			const wrapRef = useRef(null)
			const [size, setSize] = useState({ width: 720, height: 520 })
			const [hovered, setHovered] = useState('')

			useEffect(() => {
				const element = wrapRef.current
				if (element === null) return undefined
				const update = () => setSize({ width: element.clientWidth || 720, height: element.clientHeight || 520 })
				update()
				if (typeof ResizeObserver === 'function') {
					const observer = new ResizeObserver(update)
					observer.observe(element)
					return () => observer.disconnect()
				}
				return undefined
			}, [])

			const graph = useMemo(() => {
				const nodes = tasks.map((task) => ({ id: task.path, task }))
				const links = []
				const parentOf = new Map()
				for (const task of tasks) {
					for (const project of projectsOf(task)) {
						const parent = resolveLink(index, project)
						if (parent === undefined || parent.path === task.path) continue
						if (!parentOf.has(task.path)) parentOf.set(task.path, parent.path)
						links.push({ source: parent.path, target: task.path, type: 'project' })
					}
					for (const dependency of blockedByOf(task)) {
						const blocker = resolveLink(index, dependency)
						if (blocker !== undefined && blocker.path !== task.path) {
							links.push({ source: blocker.path, target: task.path, type: 'dep' })
						}
					}
				}
				const depths = new Map()
				const depthOf = (id) => {
					if (depths.has(id)) return depths.get(id)
					let depth = 0
					let current = id
					const seen = new Set([id])
					while (parentOf.has(current)) {
						current = parentOf.get(current)
						if (seen.has(current) || depth >= 20) break
						seen.add(current)
						depth += 1
					}
					depths.set(id, depth)
					return depth
				}
				for (const node of nodes) depthOf(node.id)
				const degree = new Map()
				for (const link of links) {
					degree.set(link.source, (degree.get(link.source) ?? 0) + 1)
					degree.set(link.target, (degree.get(link.target) ?? 0) + 1)
				}
				const tierOf = new Map()
				for (const node of nodes) tierOf.set(node.id, statusTier(node.task, statuses))
				const depthsOfNodes = nodes.map((node) => depths.get(node.id) ?? 0)
				const gap = fittedSpacing(nodes.map((node) => tierOf.get(node.id)), depthsOfNodes, size.width, size.height, spacing)
				const positions = layoutGraph(nodes, links, size.width, size.height, depths, { spacing: gap, tierOf })
				const byPath = new Map(nodes.map((node, nodeIndex) => [node.id, positions[nodeIndex]]))
				const adjacency = new Map()
				const link = (from, to) => {
					if (!adjacency.has(from)) adjacency.set(from, new Set())
					adjacency.get(from).add(to)
				}
				for (const edge of links) {
					link(edge.source, edge.target)
					link(edge.target, edge.source)
				}
				return { nodes, links, byPath, degree, depths, adjacency, parentOf, gap }
			}, [tasks, index, statuses, spacing, size.width, size.height])

			const tasksBySession = useMemo(() => indexTasksBySession(tasks, archivedIds), [tasks, archivedIds])
			const visibleTasksBySession = useMemo(
				() => (showSessions === false ? new Map() : tasksBySession),
				[showSessions, tasksBySession],
			)
			const scene = useMemo(
				() => buildScene3D(graph, visibleTasksBySession, statuses, size.width, size.height),
				[graph, visibleTasksBySession, statuses, size.width, size.height],
			)
			const pulsingTasks = useMemo(() => {
				const set = new Set()
				for (const [sessionId, taskPaths] of tasksBySession) {
					if (sessionStatusView(sessionId, sessions, sessionStatus).state !== 'running') continue
					for (const taskPath of taskPaths) {
						let current = taskPath
						for (let depth = 0; depth < 20 && current !== undefined && !set.has(current); depth += 1) {
							set.add(current)
							current = graph.parentOf.get(current)
						}
					}
				}
				return set
			}, [tasksBySession, graph.parentOf, sessionStatus, sessions])
			const focusTarget = hovered !== '' && (showSessions !== false || !hovered.startsWith('s:')) ? hovered : selectedPath
			const focus = useMemo(
				() => resolveFocus(focusTarget, graph.adjacency, graph.parentOf, visibleTasksBySession),
				[focusTarget, graph.adjacency, graph.parentOf, visibleTasksBySession],
			)

			return h('div', { className: 'tng-graph-wrap', ref: wrapRef },
				graph.nodes.length === 0
					? h('div', { className: 'tng-empty' }, '当前过滤条件下没有任务。')
					: h(GraphSceneView, {
						scene,
						statuses,
						sessions,
						sessionStatus,
						focus,
						focusTarget,
						hovered,
						setHovered,
						selectedPath,
						onSelect,
						onOpenSession,
						pulsingTasks,
						parentOf: graph.parentOf,
						showLegend,
						fitSignal,
						focusSignal,
						size,
					}),
			)
		}

		/**
		 * 计算悬停聚焦集合。
		 * - 悬停任务（`hovered` 是任务路径）：该任务 + 相邻任务 + 落在这些任务上的所有会话；
		 * - 悬停会话（`hovered` 形如 `s:<sessionId>`）：该会话 + 它关联任务的上溯链。
		 * @param hovered - 当前悬停标识；空串表示没有悬停。
		 * @param adjacency - 任务邻接表。
		 * @param parentOf - 子任务 → 父任务。
		 * @param tasksBySession - 会话 → 关联任务路径列表。
		 * @returns `{ tasks, sessions }`，没有悬停时返回 null。
		 */
		function resolveFocus(hovered, adjacency, parentOf, tasksBySession) {
			if (hovered === '') return null
			const tasks = new Set()
			const sessions = new Set()
			if (hovered.startsWith('s:')) {
				const sessionId = hovered.slice(2)
				sessions.add(sessionId)
				for (const taskPath of tasksBySession.get(sessionId) ?? []) {
					let current = taskPath
					for (let depth = 0; depth < 20 && current !== undefined && !tasks.has(current); depth += 1) {
						tasks.add(current)
						current = parentOf.get(current)
					}
				}
			} else {
				tasks.add(hovered)
				for (const neighbour of adjacency.get(hovered) ?? []) tasks.add(neighbour)
				for (const [sessionId, taskPaths] of tasksBySession) {
					if (taskPaths.some((taskPath) => tasks.has(taskPath))) sessions.add(sessionId)
				}
			}
			return { tasks, sessions }
		}

		/**
		 * 汇总当前可见任务图的关联数、会话数与连接枢纽排名。
		 * @param tasks - 当前筛选后的任务。
		 * @param index - 任务链接索引。
		 * @param archivedIds - 归档会话 id。
		 * @param showSessions - 是否显示会话节点；隐藏时不统计会话。
		 * @returns `{ links, sessions, hubs }`。
		 */
		function summarizeTaskGraph(tasks, index, archivedIds, showSessions = true) {
			const degree = new Map()
			const pairs = new Set()
			const sessionIds = new Set()
			const archived = new Set(archivedIds ?? [])
			const addLink = (source, target) => {
				if (source === target) return
				const key = source < target ? `${source}|${target}` : `${target}|${source}`
				if (pairs.has(key)) return
				pairs.add(key)
				degree.set(source, (degree.get(source) ?? 0) + 1)
				degree.set(target, (degree.get(target) ?? 0) + 1)
			}
			for (const task of tasks) {
				const raw = task?.customProperties?.dsh_sessions
				const ids = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw !== '' ? [raw] : []
				if (showSessions !== false) {
					for (const id of ids) if (!archived.has(id)) sessionIds.add(id)
				}
				for (const project of projectsOf(task)) {
					const parent = resolveLink(index, project)
					if (parent !== undefined && parent.path !== task.path) {
						addLink(parent.path, task.path)
					}
				}
				for (const dependency of blockedByOf(task)) {
					const blocker = resolveLink(index, dependency)
					if (blocker !== undefined && blocker.path !== task.path) addLink(blocker.path, task.path)
				}
			}
			const hubs = tasks
				.map((task) => ({ task, count: degree.get(task.path) ?? 0 }))
				.filter((item) => item.count > 0)
				.sort((a, b) => b.count - a.count || String(a.task.title ?? '').localeCompare(String(b.task.title ?? ''), 'zh-Hans-CN'))
				.slice(0, 6)
			return { links: pairs.size, sessions: sessionIds.size, hubs }
		}

		/**
		 * 未选中任务时的右侧图谱概览：统计、连接枢纽与操作提示。
		 * @param props - 任务、状态、索引、显示开关和选择回调。
		 */
		function GraphOverview(props) {
			const { tasks, statuses, index, archivedIds, onSelect, showSessions = true } = props
			const summary = useMemo(
				() => summarizeTaskGraph(tasks, index, archivedIds, showSessions),
				[tasks, index, archivedIds, showSessions],
			)
			const max = Math.max(1, summary.hubs[0]?.count ?? 1)
			const stats = [
				['任务', tasks.length],
				['关联', summary.links],
				['会话', summary.sessions],
			]
			return h('div', { className: 'tng-pane' },
				h('div', { className: 'tng-overview' },
					h('div', { className: 'tng-overview-kicker' }, '图谱概览'),
					h('h2', { className: 'tng-overview-title' }, '任务关系图谱'),
					h('div', { className: 'tng-overview-sub' }, 'TaskNotes · 任务与执行会话网络'),
					h('p', { className: 'tng-overview-desc' }, '把任务依赖、项目归属和执行会话织成一张可漫游的图。悬停节点聚焦相邻关系，点击节点查看任务详情。'),
					h('div', { className: 'tng-overview-stats' },
						stats.map(([label, value]) => h('div', { key: label, className: 'tng-overview-stat' },
							h('div', { className: 'tng-overview-stat-label' }, label),
							h('div', { className: 'tng-overview-stat-value' }, String(value)),
						)),
					),
					h('div', { className: 'tng-overview-section-title' },
						h('span', null, '连接枢纽'),
						h('span', { className: 'tng-overview-sort' }, '按关联数排序'),
					),
					summary.hubs.length === 0
						? h('div', { className: 'tng-muted' }, '当前筛选下还没有可排序的关联。')
						: h('div', { className: 'tng-hub-list' },
							summary.hubs.map(({ task, count }) => {
								const color = taskNodeColor(task, statuses)
								return h('button', {
									key: task.path,
									type: 'button',
									className: 'tng-hub',
									title: `查看「${task.title}」`,
									onClick: () => onSelect(task.path),
								},
									h('span', { className: 'tng-hub-dot', style: { background: color } }),
									h('span', { className: 'tng-hub-title' }, stripDatePrefix(task.title)),
									h('span', { className: 'tng-hub-bar' },
										h('i', { style: { width: `${Math.round((count / max) * 100)}%`, background: color } }),
									),
									h('span', { className: 'tng-hub-count' }, String(count)),
								)
							}),
						),
					h('div', { className: 'tng-overview-foot' },
						h('div', null, '拖拽空白旋转视角 · 右键平移 · 滚轮缩放'),
						h('div', null, '点击节点聚焦并打开详情；点击空白取消聚焦、恢复聚焦前视图；右上角可居中并铺满画布。'),
					),
				),
			)
		}

		/**
		 * 左侧会话列表只把这三类待处理交互显示为状态点；其它类型不会盖住未读完成。
		 * @param kind - `SessionStatus.pendingInteraction.kind`。
		 * @returns 是否为侧栏会展示的待处理类型。
		 */
		function listedPendingKind(kind) {
			return kind === 'approval' || kind === 'plan-review' || kind === 'question'
		}

		/**
		 * 与左侧会话列表一致的主状态：待处理 > 自身/直属子代理执行中 > 未读完成 > 空闲。
		 * @param status - useSessionStatus 里的单会话状态；可能缺失。
		 * @param running - 会话运行状态（状态表缺失时回退到会话列表行）。
		 * @param runningSubagents - 正在执行的直属子代理数。
		 * @returns `pending` / `running` / `done` / `failed` / `idle`。
		 */
		function sessionState(status, running, runningSubagents) {
			if (listedPendingKind(status?.pendingInteraction?.kind)) return 'pending'
			if (running === true || runningSubagents > 0) return 'running'
			if (status?.completionUnread === true) return status.completionFailed === true ? 'failed' : 'done'
			return 'idle'
		}

		/**
		 * 会话直属子代理里正在执行的个数，与左侧会话列表同源。
		 * @param sessions - useSessions 快照（含 projectionsBySession）。
		 * @param statuses - useSessionStatus 状态表。
		 * @param sessionId - 会话 id。
		 * @returns 正在执行的直属子代理数。
		 */
		function runningSubagentCount(sessions, statuses, sessionId) {
			const catalog = sessions?.projectionsBySession?.[sessionId]?.values?.subagentCatalog
			if (!Array.isArray(catalog)) return 0
			let count = 0
			for (const child of catalog) {
				const running = statuses?.get?.(child.id)?.running ?? sessions?.byId?.[child.id]?.running
				if (running === true) count += 1
			}
			return count
		}

		/**
		 * 会话状态的可读文案，与左侧会话列表一致。
		 * @param view - 会话节点状态（`state` / `running` / `runningSubagents`）。
		 * @returns 中文状态描述。
		 */
		function sessionStatusText(view) {
			if (view.state === 'pending') return '待审核 / 待选择'
			if (view.state === 'running') return view.running === true ? '正在执行' : '子代理执行中'
			if (view.state === 'failed') return '执行失败（未读）'
			if (view.state === 'done') return '已完成（未读）'
			return '空闲'
		}

		/**
		 * 去掉标题开头的日期前缀（`2026-12-02-`）：图上只保留任务主题，日期不占宽度。
		 * @param title - 任务标题。
		 * @returns 去掉日期后的标题；整条标题只有日期时原样返回。
		 */
		function stripDatePrefix(title) {
			const text = String(title ?? '').trim()
			const match = /^\d{4}-\d{2}-\d{2}[-_\s]+/u.exec(text)
			if (match === null) return text
			const rest = text.slice(match[0].length).trim()
			return rest === '' ? text : rest
		}

		/**
		 * 按当前缩放决定节点标签：太小不显示，中等显示截短标题，放大后显示完整标题（最多三行）。
		 * 标题开头的 `yyyy-MM-dd-` 日期前缀不参与显示。
		 * @param title - 任务标题。
		 * @param scale - 当前缩放比例。
		 * @returns 要绘制的文本行，空数组表示不画标签。
		 */
		function labelLines(title, scale) {
			const text = stripDatePrefix(title)
			if (text === '') return []
			if (scale < 0.62) return []
			if (scale < 1.05) return [text.length > 12 ? `${text.slice(0, 12)}…` : text]
			const perLine = 14
			const lines = []
			for (let index = 0; index < text.length && lines.length < 3; index += perLine) {
				lines.push(text.slice(index, index + perLine))
			}
			if (lines.length === 3 && text.length > perLine * 3) {
				lines[2] = `${lines[2].slice(0, perLine - 1)}…`
			}
			return lines
		}

		/**
		 * 计算每个节点的标签位置。
		 *
		 * 图是圆的，标签沿半径朝外贴在节点旁（左右或上下），比统一放在圆点正下方
		 * 更不容易互相压住。按 `priorityOf` 从小到大放置：首选方向会压到别的节点就
		 * 换另一个方向；两个方向都躲不开时保留标签但记进 `soft`（CSS 压暗），
		 * 与已放置标签框重叠的干脆不画，避免相邻节点的长标题糊成一片。
		 *
		 * @param entries - 当前屏幕节点条目，需带 `x`、`y`、`radius`、`opacity`、`task`。
		 * @param scale - 当前缩放比例，决定标签内容。
		 * @param priorityOf - 节点路径 → 优先级（数字小的先占位）。
		 * @param bounds - 可选可见区域 `{ x1, y1, x2, y2 }`，超出时优先换到另一侧。
		 * @param screenSpace - 为 true 时 `entries` 已是屏幕坐标，固定按屏幕字号排标签。
		 * @returns `{ labels, soft, boxes }`：路径 → `{ lines, anchor, x, y }`（画布坐标）、
		 *   被迫压暗的路径集合，以及每个标签最终占用的矩形（用于核对不压节点、不互相重叠）。
		 */
		function planLabels(entries, scale, priorityOf, bounds, screenSpace = false) {
			const labels = new Map()
			const soft = new Set()
			const placed = new Map()
			if (entries.length === 0) return { labels, soft, boxes: placed }
			// 标签字号在屏幕上保持恒定；布局坐标渲染时换算成 1/scale，屏幕坐标模式固定为 1。
			const unit = screenSpace ? 1 : 1 / Math.max(0.1, Number(scale) || 1)
			const candidates = []
			for (const entry of entries) {
				const lines = labelLines(entry.task?.title, screenSpace ? 1.2 : scale)
				if (lines.length === 0) continue
				candidates.push({ entry, lines, priority: priorityOf?.(entry.task.path) ?? 3 })
			}
			candidates.sort((a, b) => a.priority - b.priority)
			// 其它节点的占位圆：标签压上去会挡住节点，所以先拿它做排除。
			const footprints = entries.map((entry) => ({
				path: entry.task?.path,
				x: entry.x,
				y: entry.y,
				radius: entry.radius * (0.7 + 0.3 * entry.opacity) + 4 * unit,
			}))
			const centre = entries.reduce(
				(acc, entry) => ({ x: acc.x + entry.x / entries.length, y: acc.y + entry.y / entries.length }),
				{ x: 0, y: 0 },
			)
			const boxes = []
			const coversNode = (box, path) => footprints.some((footprint) => footprint.path !== path
				&& footprint.x + footprint.radius > box.x1 && footprint.x - footprint.radius < box.x2
				&& footprint.y + footprint.radius > box.y1 && footprint.y - footprint.radius < box.y2)
			const overlapsLabel = (box) => boxes.some((other) => !(box.x2 < other.x1 || box.x1 > other.x2 || box.y2 < other.y1 || box.y1 > other.y2))
			const insideBounds = (box) => bounds === undefined
				|| (box.x1 >= bounds.x1 && box.x2 <= bounds.x2 && box.y1 >= bounds.y1 && box.y2 <= bounds.y2)
			/** 放在节点左右两侧：`rightward` 决定文字往哪边排，多行时整块垂直居中。 */
			const besideSpot = (entry, rightward, lineCount, width, height, radius) => {
				const edge = rightward ? entry.x + radius + 9 * unit : entry.x - radius - 9 * unit
				const top = entry.y - height / 2
				return {
					anchor: rightward ? 'start' : 'end',
					x: edge,
					y: top + 12 * unit,
					box: { x1: rightward ? edge : edge - width, x2: rightward ? edge + width : edge, y1: top, y2: top + height },
				}
			}
			/** 放在节点上方或下方，横向居中。 */
			const stackedSpot = (entry, below, lineCount, width, height, radius) => {
				const top = below ? entry.y + radius + 3 * unit : entry.y - radius - 3 * unit - height
				return {
					anchor: 'middle',
					x: entry.x,
					y: top + 12 * unit,
					box: { x1: entry.x - width / 2, x2: entry.x + width / 2, y1: top, y2: top + height },
				}
			}
			for (const { entry, lines } of candidates) {
				const path = entry.task.path
				const radius = entry.radius * (0.7 + 0.3 * entry.opacity)
				const width = Math.max(...lines.map((line) => line.length)) * LABEL_FONT_SIZE * unit + 10 * unit
				const height = lines.length * LABEL_LINE_HEIGHT * unit + 3 * unit
				// 朝外：先顺着离中心更远的那个轴放，另一个方向作为备选。
				const rightward = entry.x >= centre.x
				const below = entry.y >= centre.y
				const beside = (outward) => besideSpot(entry, outward, lines.length, width, height, radius)
				const stacked = (downward) => stackedSpot(entry, downward, lines.length, width, height, radius)
				const horizontalFirst = Math.abs(entry.x - centre.x) >= Math.abs(entry.y - centre.y)
				const spots = horizontalFirst
					? [beside(rightward), stacked(below), beside(!rightward), stacked(!below)]
					: [stacked(below), beside(rightward), stacked(!below), beside(!rightward)]
				// 先找不压节点的位置；这个位置又和别的标签撞了就干脆不画。
				const free = spots.find((spot) => insideBounds(spot.box) && !coversNode(spot.box, path))
				if (free === undefined) {
					// 两个方向都躲不开节点：保留标签但压暗，仍然不许压到已放好的标签。
					const fallback = spots.find((spot) => insideBounds(spot.box) && !overlapsLabel(spot.box))
					if (fallback === undefined) continue
					soft.add(path)
					boxes.push(fallback.box)
					placed.set(path, fallback.box)
					labels.set(path, { lines, anchor: fallback.anchor, x: fallback.x, y: fallback.y })
					continue
				}
				if (overlapsLabel(free.box)) continue
				boxes.push(free.box)
				placed.set(path, free.box)
				labels.set(path, { lines, anchor: free.anchor, x: free.x, y: free.y })
			}
			return { labels, soft, boxes: placed }
		}

		/* ------------------------------------------------------------------ */
		/* 看板                                                                */
		/* ------------------------------------------------------------------ */

		/** 看板视图。 */
		function KanbanView(props) {
			const { tasks, statuses, selectedPath, onOpen, onMove, movingPath, sessions, sessionStatus, archivedIds } = props
			const [overStatus, setOverStatus] = useState('')
			const columns = (statuses ?? []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
			return h('div', { className: 'tng-kanban' },
				columns.map((column) => {
					const items = tasks.filter((task) => task.status === column.value || task.status === column.id)
					return h('div', {
						key: column.value ?? column.id,
						className: 'tng-column',
						'data-over': overStatus === column.value,
						onDragOver: (event) => { event.preventDefault(); setOverStatus(column.value) },
						onDragLeave: () => setOverStatus(''),
						onDrop: (event) => {
							event.preventDefault()
							setOverStatus('')
							const path = event.dataTransfer.getData('text/plain')
							if (path !== '' && path !== undefined) void onMove(path, column.value)
						},
					},
						h('div', { className: 'tng-column-head' },
							h('span', { className: 'tng-dot', style: { background: column.color ?? 'var(--dsw-alias-label-secondary)' } }),
							h('span', null, column.label ?? column.value),
							h('span', { className: 'tng-count' }, `${items.length}`),
						),
						h('div', { className: 'tng-cards' },
							items.map((task) => {
								const glow = taskSessionGlowState(task, sessions, sessionStatus, archivedIds)
								return h('div', {
									key: task.path,
									className: 'tng-card',
									'data-selected': task.path === selectedPath,
									'data-glow': glow === '' ? undefined : glow,
									draggable: true,
									onDragStart: (event) => event.dataTransfer.setData('text/plain', task.path),
									onClick: () => onOpen(task.path),
									style: movingPath === task.path ? { opacity: 0.5 } : undefined,
								},
									h('div', { className: 'tng-card-title' }, task.title),
									h('div', { className: 'tng-card-meta' },
										projectsOf(task).slice(0, 1).map((project) => h('span', { key: project }, `· ${project}`)),
										task.scheduled !== undefined ? h('span', null, `计划 ${String(task.scheduled).slice(0, 10)}`) : null,
									),
								)
							}),
						),
					)
				}),
			)
		}

		/* ------------------------------------------------------------------ */
		/* 任务详情栏                                                          */
		/* ------------------------------------------------------------------ */

		/** 归档会话是否显示（本地偏好，默认隐藏）。 */
		const SHOW_ARCHIVED_KEY = 'dsh-tasknotes-graph.showArchived'

		/** 「开新会话」上次选的工作区（空串 = Obsidian 库目录）。 */
		const WORKSPACE_KEY = 'dsh-tasknotes-graph.workspace'

		/**
		 * 读上次选择的工作区。
		 * @returns 工作区 id，未选过时为空串。
		 */
		function readStoredWorkspace() {
			try {
				return window.localStorage.getItem(WORKSPACE_KEY) ?? ''
			} catch {
				return ''
			}
		}

		/**
		 * 记住本次选择的工作区。
		 * @param value - 工作区 id（空串表示库目录）。
		 */
		function writeStoredWorkspace(value) {
			try {
				window.localStorage.setItem(WORKSPACE_KEY, String(value ?? ''))
			} catch {
				// 隐私模式或配额不足时只是不记忆偏好。
			}
		}

		/**
		 * 读「显示已归档会话」偏好。
		 * @returns 是否显示，默认 false。
		 */
		function readShowArchived() {
			try {
				return window.localStorage.getItem(SHOW_ARCHIVED_KEY) === '1'
			} catch {
				return false
			}
		}

		/**
		 * 写「显示已归档会话」偏好。
		 * @param value - 是否显示。
		 */
		function writeShowArchived(value) {
			try {
				window.localStorage.setItem(SHOW_ARCHIVED_KEY, value ? '1' : '0')
			} catch {
				// 隐私模式或配额不足时只是不记忆偏好。
			}
		}

		/**
		 * 拆分已归档/已删除与可显示的会话，默认只显示正常会话。
		 * @param rows - 绑定会话行（含 archived / deleted 标记）。
		 * @param showArchived - 是否显示已归档与已删除。
		 * @returns `{ visible, archived }`，archived 里同时包含已删除的行。
		 */
		function partitionSessions(rows, showArchived) {
			const archived = rows.filter((row) => row.archived === true || row.deleted === true)
			return {
				archived,
				visible: showArchived ? rows : rows.filter((row) => row.archived !== true && row.deleted !== true),
			}
		}

		/**
		 * 拼出在 Obsidian 中打开任务文件所用的 URI。
		 * vault 名取库目录的末级名称；file 是库内相对路径（Obsidian 的 file 参数不带 .md）。
		 * @param vaultPath - Obsidian vault 根目录（绝对路径）。
		 * @param taskPath - 任务文件相对 vault 的路径。
		 * @returns `obsidian://open?...`；任一参数为空时返回 undefined。
		 */
		function obsidianUri(vaultPath, taskPath) {
			const vaultRoot = String(vaultPath ?? '').replace(/[\\/]+$/, '')
			const relative = String(taskPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
			if (vaultRoot === '' || relative === '') return undefined
			const vaultName = vaultRoot.split(/[\\/]/).pop() ?? ''
			if (vaultName === '') return undefined
			const file = relative.replace(/\.md$/i, '')
			if (file === '') return undefined
			const encodedFile = file.split('/').filter((part) => part !== '').map(encodeURIComponent).join('/')
			return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodedFile}`
		}

		/**
		 * 通过 Host 调起系统 Obsidian 协议处理器，避开桌面版 DSH 对 obsidian: 导航的拦截。
		 * @param uri - obsidian:// URI。
		 * @returns 请求完成后的 Promise。
		 */
		async function openObsidianExternal(uri) {
			await apiPost('/open-obsidian', { uri })
		}

		/** 右侧详情栏：任务正文 + 关联会话。 */
		function TaskDetail(props) {
			const { taskPath, sessions, sessionStatus, archivedIds, workspaces, vaultPath, version, onClose } = props
			const [state, setState] = useState({ phase: 'loading', task: undefined, bound: [], error: '' })
			const [busy, setBusy] = useState('')
			const [toast, setToast] = useState('')
			const [pick, setPick] = useState('')
			const [showArchived, setShowArchived] = useState(readShowArchived)
			const [workspaceId, setWorkspaceId] = useState(readStoredWorkspace)

			const load = useCallback(async () => {
				if (taskPath === '') return
				try {
					const value = await apiGet(`/task?path=${encodeURIComponent(taskPath)}`)
					setState({ phase: 'ready', task: value?.task, bound: value?.sessions ?? [], error: '' })
				} catch (error) {
					setState((current) => ({ phase: 'error', task: current.task, bound: current.bound, error: String(error?.message ?? error) }))
				}
			}, [taskPath])

			useEffect(() => { setPick(''); setToast(''); void load() }, [load])
			// 任务文件被改动时（实时更新推到的新快照版本号变了），详情跟着刷新。
			useEffect(() => { void load() }, [version])

			const byId = sessions?.byId ?? {}
			// 归档状态来自 workspace 的归档集合；不在会话列表里的才是真正消失（已删除）。
			const archivedSet = useMemo(() => new Set(archivedIds ?? []), [archivedIds])
			const rows = (state.bound ?? []).map((id) => {
				const summary = byId[id]
				const archived = archivedSet.has(id)
				const deleted = summary === undefined && !archived
				const glow = archived || deleted ? '' : sessionGlowOfState(sessionStatusView(id, sessions, sessionStatus).state)
				return {
					id,
					title: summary?.displayTitle ?? summary?.title ?? id,
					cwd: summary?.cwd ?? '',
					archived,
					deleted,
					glow,
				}
			})
			const { visible: visibleRows, archived: hiddenRows } = partitionSessions(rows, showArchived)
			const toggleArchived = (value) => {
				setShowArchived(value)
				writeShowArchived(value)
			}
			// 工作区选项：库目录（默认）+ 已注册的其它工作区。
			const workspaceOptions = (Array.isArray(workspaces) ? workspaces : []).map((item) => {
				const full = String(item?.path ?? '')
				const base = full.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
				return { id: String(item?.workspaceId ?? ''), label: base === '' ? full : base }
			}).filter((item) => item.id !== '')
			const candidates = useMemo(() => {
				const ids = sessions?.ids ?? []
				const bound = new Set(state.bound ?? [])
				return ids
					.filter((id) => !bound.has(id))
					.map((id) => ({ id, title: byId[id]?.displayTitle ?? byId[id]?.title ?? id, updatedAt: byId[id]?.updatedAt ?? 0 }))
					.sort((a, b) => b.updatedAt - a.updatedAt)
					.slice(0, 40)
			}, [sessions, state.bound, byId])

			const run = async (label, operation) => {
				setBusy(label)
				setToast('')
				try {
					const message = await operation()
					if (typeof message === 'string' && message !== '') setToast(message)
				} catch (error) {
					setToast(String(error?.message ?? error))
				} finally {
					setBusy('')
				}
			}

			if (taskPath === '') return null
			if (state.phase === 'loading') return h('div', { className: 'tng-pane' }, h('div', { className: 'tng-empty' }, '正在读取任务…'))
			if (state.task === undefined) {
				return h('div', { className: 'tng-pane' },
					h('div', { className: 'tng-pane-head' },
						h('span', { className: 'tng-pane-title' }, '任务详情'),
						h('button', { type: 'button', className: 'tng-icon-btn', title: '关闭', onClick: onClose }, '×'),
					),
					h('div', { className: 'tng-error' }, state.error || '任务读取失败'),
				)
			}

			const task = state.task
			const projects = projectsOf(task)
			const dependencies = blockedByOf(task)
			const obsidianHref = obsidianUri(vaultPath, task.path ?? taskPath)

			return h('div', { className: 'tng-pane' },
				h('div', { className: 'tng-pane-head' },
					h('span', { className: 'tng-pane-title' }, '任务详情'),
					obsidianHref === undefined
						? null
						: h('button', {
							type: 'button', className: 'tng-btn', disabled: busy !== '',
							title: '在 Obsidian 中打开原文件',
							onClick: () => void run('obsidian', async () => {
								await openObsidianExternal(obsidianHref)
								return ''
							}),
						}, busy === 'obsidian' ? '打开中…' : '在 Obsidian 打开'),
					h('button', { type: 'button', className: 'tng-icon-btn', title: '关闭', onClick: onClose }, '×'),
				),
				toast === '' ? null : h('div', { className: 'tng-toast', role: 'status' }, toast),
				h('div', { className: 'tng-detail' },
					h('h1', null, task.title),
					h('dl', { className: 'tng-meta' },
						h('dt', null, '状态'), h('dd', null, task.status),
						h('dt', null, '优先级'), h('dd', null, task.priority ?? '—'),
						h('dt', null, '路径'), h('dd', null, task.path),
						task.scheduled ? h('dt', null, '计划') : null, task.scheduled ? h('dd', null, String(task.scheduled).slice(0, 16)) : null,
						task.due ? h('dt', null, '截止') : null, task.due ? h('dd', null, String(task.due).slice(0, 16)) : null,
						projects.length > 0 ? h('dt', null, '项目') : null,
						projects.length > 0 ? h('dd', null, projects.join('、')) : null,
						dependencies.length > 0 ? h('dt', null, '被阻塞于') : null,
						dependencies.length > 0 ? h('dd', null, dependencies.join('、')) : null,
					),
					h('div', { className: 'tng-section' },
						h('div', { className: 'tng-section-title' },
							h('span', null, `关联会话 (${visibleRows.length}${!showArchived && hiddenRows.length > 0 ? `，已隐藏 ${hiddenRows.length} 个归档` : ''})`),
							workspaceOptions.length > 0
								? h('select', {
									className: 'tng-select',
									style: { maxWidth: '150px' },
									title: '「开新会话」使用的工作区；默认是 Obsidian 库目录',
									value: workspaceId,
									onChange: (event) => {
										setWorkspaceId(event.target.value)
										writeStoredWorkspace(event.target.value)
									},
								},
									h('option', { value: '' }, '库目录'),
									workspaceOptions.map((item) => h('option', { key: item.id, value: item.id }, item.label)))
								: null,
							h('button', {
								type: 'button', className: 'tng-btn', disabled: busy !== '',
								onClick: () => void run('start', async () => {
									const result = await props.startTaskSession(task, workspaceId)
									await load()
									return result
								}),
							}, busy === 'start' ? '创建中…' : '开新会话'),
							hiddenRows.length > 0
								? h('label', { className: 'tng-row tng-muted', title: '已归档的会话默认隐藏；打开后在列表里置灰显示，可恢复' },
									h('input', {
										type: 'checkbox', checked: showArchived,
										onChange: (event) => toggleArchived(event.target.checked),
									}), '显示已归档')
								: null,
						),
						visibleRows.length === 0
							? h('div', { className: 'tng-muted' }, rows.length === 0
								? '还没有绑定会话。点「开新会话」会带着这个任务的内容开一个新会话并自动绑定。'
								: '绑定的会话都已归档，勾选「显示已归档」可以看见它们。')
							: visibleRows.map((row) => h('div', {
								key: row.id,
								className: 'tng-session',
								'data-glow': row.glow === '' ? undefined : row.glow,
								style: row.archived || row.deleted ? { opacity: 0.55, borderStyle: 'dashed' } : undefined,
							},
								h('div', {
									className: 'tng-session-main',
									onClick: () => { if (!row.archived && !row.deleted) props.openSession(row.id) },
									title: row.archived ? '已归档，恢复后才能打开' : row.deleted ? '会话已不存在' : '打开会话',
									style: row.archived || row.deleted ? { cursor: 'default' } : undefined,
								},
									h('div', { className: 'tng-session-title' }, row.title),
									h('div', { className: 'tng-session-sub' }, row.archived
										? '已归档 · 可恢复'
										: row.deleted ? '会话已不存在' : row.cwd || row.id),
								),
								row.archived
									? h('button', {
										type: 'button', className: 'tng-btn', disabled: busy !== '',
										title: '把这个会话从归档里恢复',
										onClick: () => void run('restore', async () => {
											await props.restoreSession(row.id)
											await load()
											return '已恢复会话'
										}),
									}, busy === 'restore' ? '恢复中…' : '恢复')
									: null,
								h('button', {
									type: 'button', className: 'tng-icon-btn', title: '解绑',
									onClick: () => void run('unbind', async () => {
										await props.unbindSession(task.path, row.id)
										await load()
										return '已解绑'
									}),
								}, '×'),
							)),
						h('div', { className: 'tng-row', style: { marginTop: '8px' } },
							h('select', {
								className: 'tng-select', value: pick,
								onChange: (event) => setPick(event.target.value),
							},
								h('option', { value: '' }, '选择一个已有会话…'),
								candidates.map((item) => h('option', { key: item.id, value: item.id }, item.title)),
							),
							h('button', {
								type: 'button', className: 'tng-btn', disabled: busy !== '' || pick === '',
								onClick: () => void run('bind', async () => {
									await props.bindSession(task.path, pick)
									setPick('')
									await load()
									return '已绑定会话'
								}),
							}, busy === 'bind' ? '绑定中…' : '绑定'),
						),
					),
				),
			)
		}

		/* ------------------------------------------------------------------ */
		/* 会话视图：当前会话绑定的任务                                        */
		/* ------------------------------------------------------------------ */

		/**
		 * 拼出 `dsh-resource://file/session/…` 地址，交给 DSH 原生文件预览打开。
		 * @param sessionId - 会话 id。
		 * @param relativePath - 相对该会话工作目录的路径。
		 * @returns 资源地址。
		 */
		function fileAddress(sessionId, relativePath) {
			const segments = String(relativePath).replace(/\\/g, '/').split('/')
				.filter((part) => part !== '' && part !== '.')
			return `dsh-resource://file/session/${encodeURIComponent(sessionId)}/${segments.map(encodeURIComponent).join('/')}`
		}

		/**
		 * 计算任务文件相对会话工作目录的路径；不在该目录下时返回 undefined。
		 * @param cwd - 会话工作目录（绝对路径）。
		 * @param vaultPath - Obsidian vault 根目录。
		 * @param taskPath - 任务文件相对 vault 的路径。
		 * @returns 相对路径，或 undefined。
		 */
		function nativeRelativePath(cwd, vaultPath, taskPath) {
			const normalize = (value) => String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
			const root = normalize(cwd)
			const vault = normalize(vaultPath)
			if (root === '' || vault === '') return undefined
			const absolute = `${vault}/${normalize(taskPath)}`
			if (absolute.toLowerCase() === root.toLowerCase()) return ''
			if (!absolute.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return undefined
			return absolute.slice(root.length + 1)
		}

		/**
		 * 任务视图里的关联会话切换项：只列未归档且仍存在的绑定会话，
		 * 当前会话排最前，其余按会话列表顺序排列。
		 * @param boundIds - 任务绑定的会话 id（来自 /task 响应）。
		 * @param currentSessionId - 当前会话 id。
		 * @param sessions - useSessions 快照。
		 * @param sessionStatus - useSessionStatus 状态表。
		 * @param archivedIds - 归档会话 id。
		 * @returns `{ id, title, state, color, statusText, current, canUnbind }[]`。
		 */
		function taskSessionSwitchRows(boundIds, currentSessionId, sessions, sessionStatus, archivedIds) {
			const archived = new Set(archivedIds ?? [])
			const ids = Array.isArray(boundIds) ? boundIds.map(String) : []
			const byId = sessions?.byId ?? {}
			const listed = Array.isArray(sessions?.ids) ? sessions.ids.map(String) : []
			const recency = new Map(listed.map((id, index) => [id, index]))
			const seen = new Set()
			const rows = []
			for (const id of ids) {
				if (seen.has(id) || archived.has(id)) continue
				const summary = byId[id]
				if (id !== currentSessionId && summary === undefined) continue
				seen.add(id)
				const view = sessionStatusView(id, sessions, sessionStatus)
				rows.push({
					id,
					title: summary?.displayTitle ?? summary?.title ?? id,
					state: view.state,
					color: sessionColorOfState(view.state),
					statusText: sessionStatusText(view),
					current: id === currentSessionId,
					canUnbind: id !== currentSessionId,
				})
			}
			rows.sort((a, b) => {
				if (a.current !== b.current) return a.current ? -1 : 1
				const orderA = recency.get(a.id) ?? Number.MAX_SAFE_INTEGER
				const orderB = recency.get(b.id) ?? Number.MAX_SAFE_INTEGER
				return orderA - orderB
			})
			return rows
		}

		/** 会话视图：显示绑定到当前会话的任务，并可交给 DSH 原生预览打开文件。 */
		function TaskView(props) {
			const sessionId = props.sessionId
			const [state, setState] = useState({ phase: 'loading', tasks: [], vaultPath: '', error: '' })
			const [task, setTask] = useState(undefined)
			const [boundSessionIds, setBoundSessionIds] = useState([])
			const [toast, setToast] = useState('')
			const [activePath, setActivePath] = useState('')
			const [confirming, setConfirming] = useState(null)
			const [busy, setBusy] = useState('')
			const sessions = typeof props.useSessions === 'function'
				? props.useSessions((snapshot) => snapshot)
				: undefined
			const cwd = sessions?.byId?.[sessionId]?.cwd
			const sessionStatus = typeof props.useSessionStatus === 'function'
				? props.useSessionStatus((snapshot) => snapshot)
				: undefined
			const archivedIds = typeof props.useWorkspaces === 'function'
				? props.useWorkspaces((snapshot) => snapshot.archivedSessionIds)
				: undefined

			const load = useCallback(async () => {
				try {
					const value = await apiGet(`/bound-task?sessionId=${encodeURIComponent(sessionId)}`)
					const tasks = value?.tasks ?? []
					setState({ phase: 'ready', tasks, vaultPath: value?.vaultPath ?? '', error: '' })
					// 会话可以绑多个任务：保留当前选择，失效时回落到第一个。
					setActivePath((current) => (tasks.some((item) => item.path === current) ? current : (tasks[0]?.path ?? '')))
				} catch (error) {
					setState({ phase: 'error', tasks: [], vaultPath: '', error: String(error?.message ?? error) })
				}
			}, [sessionId])

			useEffect(() => { setToast(''); void load() }, [load])
			useEffect(() => { setConfirming(null) }, [activePath])

			useEffect(() => {
				if (activePath === '') {
					setTask(undefined)
					setBoundSessionIds([])
					return undefined
				}
				let cancelled = false
				void (async () => {
					try {
						const detail = await apiGet(`/task?path=${encodeURIComponent(activePath)}`)
						if (!cancelled) {
							setTask(detail?.task)
							setBoundSessionIds(Array.isArray(detail?.sessions) ? detail.sessions.map(String) : [])
						}
					} catch (error) {
						if (!cancelled) setToast(String(error?.message ?? error))
					}
				})()
				return () => { cancelled = true }
			}, [activePath])

			if (state.phase === 'loading') return h('div', { className: 'tng-page' }, h('div', { className: 'tng-empty' }, '正在查找这个会话关联的任务…'))
			if (state.phase === 'error') {
				return h('div', { className: 'tng-page' },
					h('div', { className: 'tng-error' }, state.error),
					h('div', { className: 'tng-empty' }, h('button', { type: 'button', className: 'tng-btn', onClick: () => void load() }, '重试')),
				)
			}
			if (state.tasks.length === 0) {
				return h('div', { className: 'tng-page' },
					h('div', { className: 'tng-empty' },
						h('p', null, '这个会话还没有关联任务。'),
						h('p', { className: 'tng-muted' }, '在 Task Graph 里选中任务后点「开新会话」会自动把任务绑定到新会话；也可以在任务详情栏里给已有会话绑定任务。'),
						h('button', { type: 'button', className: 'tng-btn', onClick: () => props.openGraph() }, '打开 Task Graph'),
					),
				)
			}
			if (task === undefined) {
				return h('div', { className: 'tng-page' },
					h('div', { className: 'tng-empty' }, '正在读取任务内容…'),
				)
			}

			const relatedSessions = taskSessionSwitchRows(boundSessionIds, sessionId, sessions, sessionStatus, archivedIds)
			const relative = nativeRelativePath(cwd, state.vaultPath, task.path)
			const obsidianHref = obsidianUri(state.vaultPath, task.path ?? activePath)
			const projects = projectsOf(task)
			const dependencies = blockedByOf(task)
			const unbindAvailable = typeof props.unbindSession === 'function'
			const pending = confirming !== null && confirming.taskPath === task.path ? confirming : null
			const confirmation = pending === null
				? ''
				: pending.kind === 'task'
					? `解除当前会话与任务「${String(task.title ?? task.path)}」的绑定？`
					: `解除会话「${pending.title}」与该任务的绑定？`
			const runUnbind = async () => {
				if (pending === null || busy !== '' || !unbindAvailable) return
				setBusy('unbind')
				setToast('')
				try {
					const result = await props.unbindSession(task.path, pending.kind === 'task' ? sessionId : pending.sessionId)
					if (pending.kind === 'task') {
						setConfirming(null)
						await load()
						setToast('已解除任务绑定')
					} else {
						const persisted = Array.isArray(result?.sessions) ? result.sessions.map(String) : undefined
						if (persisted === undefined) {
							const detail = await apiGet(`/task?path=${encodeURIComponent(task.path)}`)
							if (detail?.task !== undefined) setTask(detail.task)
							setBoundSessionIds(Array.isArray(detail?.sessions) ? detail.sessions.map(String) : [])
						} else {
							setBoundSessionIds(persisted)
						}
						setConfirming(null)
						setToast('已解除会话绑定')
					}
				} catch (error) {
					setToast(String(error?.message ?? error))
				} finally {
					setBusy('')
				}
			}
			const runOpenObsidian = async () => {
				if (obsidianHref === undefined || busy !== '') return
				setBusy('obsidian')
				setToast('')
				try {
					await openObsidianExternal(obsidianHref)
				} catch (error) {
					setToast(String(error?.message ?? error))
				} finally {
					setBusy('')
				}
			}

			return h('div', { className: 'tng-page' },
				h('div', { className: 'tng-bar' },
					h('span', { className: 'tng-bar-title' }, '关联任务'),
					obsidianHref === undefined
						? null
						: h('button', {
							type: 'button', className: 'tng-btn', disabled: busy !== '',
							title: '在 Obsidian 中打开原文件',
							onClick: () => { void runOpenObsidian() },
						}, busy === 'obsidian' ? '打开中…' : '在 Obsidian 打开'),
					h('button', {
						type: 'button',
						className: 'tng-btn',
						disabled: relative === undefined,
						title: relative === undefined
							? '这个会话的工作目录不包含 Obsidian 库，原生预览无法定位该文件；从任务开的会话默认以库为工作目录'
							: '在右侧栏用 DSH 原生文件预览打开任务 md',
						onClick: () => { if (relative !== undefined) props.openNative(relative) },
					}, '原生预览'),
					h('button', { type: 'button', className: 'tng-btn', onClick: () => props.openGraph(task.path) }, 'Task Graph'),
					h('button', {
						type: 'button',
						className: 'tng-btn',
						disabled: busy !== '' || !unbindAvailable,
						title: '解除当前会话与这个任务的绑定',
						onClick: () => setConfirming({ kind: 'task', taskPath: task.path }),
					}, '解除任务绑定'),
				),
				toast === '' ? null : h('div', { className: 'tng-toast', role: 'status' }, toast),
				confirmation === ''
					? null
					: h('div', { className: 'tng-confirm', role: 'alertdialog', 'aria-label': '确认解除绑定' },
						h('span', { className: 'tng-confirm-text' }, confirmation),
						h('button', {
							type: 'button', className: 'tng-btn tng-btn-danger',
							disabled: busy !== '' || !unbindAvailable,
							onClick: () => { void runUnbind() },
						}, busy === 'unbind' ? '解除中…' : '确认解除'),
						h('button', {
							type: 'button', className: 'tng-btn',
							disabled: busy !== '',
							onClick: () => setConfirming(null),
						}, '取消'),
					),
				state.tasks.length > 1
					? h('div', { className: 'tng-bar', style: { borderTop: 'none', paddingTop: 0 } },
						h('span', { className: 'tng-bar-title' }, `关联任务 ${state.tasks.length}`),
						state.tasks.map((item) => h('button', {
							key: item.path,
							type: 'button',
							className: 'tng-btn',
							style: item.path === activePath
								? { borderColor: 'var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)' }
								: undefined,
							title: item.path,
							onClick: () => setActivePath(item.path),
						}, String(item.title ?? item.path).slice(0, 18))),
					)
					: null,
				relatedSessions.length > 1
					? h('div', {
						className: 'tng-bar',
						style: {
							borderTop: state.tasks.length > 1 ? 'none' : undefined,
							paddingTop: state.tasks.length > 1 ? 0 : undefined,
						},
					},
						h('span', { className: 'tng-bar-title' }, `关联会话 ${relatedSessions.length}`),
						relatedSessions.map((item) => h('span', {
							key: item.id,
							className: 'tng-session-switch',
							style: { display: 'inline-flex', alignItems: 'center', gap: '2px', maxWidth: '100%' },
						},
							h('button', {
								type: 'button',
								className: 'tng-btn',
								'aria-current': item.current ? 'true' : undefined,
								style: {
									maxWidth: '220px',
									overflow: 'hidden',
									textOverflow: 'ellipsis',
									...(item.current ? {
										borderColor: 'var(--dsw-alias-brand-primary)',
										color: 'var(--dsw-alias-brand-primary)',
									} : null),
								},
								title: item.current
									? `当前会话：${item.title}（${item.statusText}）`
									: `切换到关联会话：${item.title}（${item.statusText}）`,
								onClick: () => {
									if (item.current) return
									if (typeof props.openSession === 'function') props.openSession(item.id)
								},
							},
								h('span', {
									'aria-hidden': true,
									style: {
										display: 'inline-block',
										width: '6px',
										height: '6px',
										borderRadius: '50%',
										marginRight: '5px',
										background: item.color,
										verticalAlign: 'middle',
									},
								}),
								item.title,
							),
							item.canUnbind && item.id !== sessionId
								? h('button', {
									type: 'button',
									className: 'tng-icon-btn',
									disabled: busy !== '' || !unbindAvailable,
									title: `解除会话「${item.title}」与该任务的绑定`,
									'aria-label': `解除会话「${item.title}」与该任务的绑定`,
									onClick: () => setConfirming({
										kind: 'session',
										taskPath: task.path,
										sessionId: item.id,
										title: item.title,
									}),
								}, '×')
								: null,
						)),
					)
					: null,
				h('div', { className: 'tng-detail' },
					h('h1', null, task.title),
					h('dl', { className: 'tng-meta' },
						h('dt', null, '状态'), h('dd', null, task.status),
						h('dt', null, '优先级'), h('dd', null, task.priority ?? '—'),
						h('dt', null, '文件'), h('dd', null, `${state.vaultPath}\\${String(task.path).replace(/\//g, '\\')}`),
						projects.length > 0 ? h('dt', null, '项目') : null,
						projects.length > 0 ? h('dd', null, projects.join('、')) : null,
						dependencies.length > 0 ? h('dt', null, '被阻塞于') : null,
						dependencies.length > 0 ? h('dd', null, dependencies.join('、')) : null,
					),
					h('div', { className: 'tng-section' },
						h('div', { className: 'tng-section-title' }, '任务内容'),
						h('div', { className: 'tng-md' },
							task.details ? renderMarkdown(task.details) : h('div', { className: 'tng-muted' }, '（这个任务没有正文）')),
					),
				),
			)
		}


		/**
		 * 齿轮打开的设置侧边栏：任务筛选、节点间距和分支继承诊断。
		 * @param props - 显示开关、间距、诊断记录及关闭回调。
		 */
		function GraphSettings(props) {
			const {
				showDone, setShowDone, showSessions, setShowSessions,
				showLegend, setShowLegend, spacing, changeSpacing, forkLog, onClose,
			} = props
			return h('div', { className: 'tng-pane' },
				h('div', { className: 'tng-pane-head' },
					h('span', { className: 'tng-pane-title' }, '显示设置'),
					h('button', { type: 'button', className: 'tng-icon-btn', title: '关闭', onClick: onClose }, '×'),
				),
				h('div', { className: 'tng-detail' },
					h('div', { className: 'tng-section' },
						h('div', { className: 'tng-section-title' }, '显示选项'),
						h('label', {
							className: 'tng-row',
							title: '只影响关系图：关闭时关系图隐藏已完成任务；看板始终显示全部任务',
						},
							h('input', { type: 'checkbox', checked: showDone, onChange: (event) => setShowDone(event.target.checked) }), '关系图含已完成',
						),
						h('label', {
							className: 'tng-row',
							title: '在关系图显示关联的 DSH 会话卫星及其连线；关闭后只保留任务节点',
						},
							h('input', { type: 'checkbox', checked: showSessions, onChange: (event) => setShowSessions(event.target.checked) }), '显示会话节点',
						),
					),
					h('div', { className: 'tng-section' },
						h('div', { className: 'tng-section-title' }, '说明'),
						h('label', { className: 'tng-row' },
							h('input', { type: 'checkbox', checked: showLegend, onChange: (event) => setShowLegend(event.target.checked) }), '显示左下角说明',
						),
					),
					h('div', { className: 'tng-section' },
						h('div', { className: 'tng-section-title' }, '节点间距'),
						h('div', { className: 'tng-row' },
							h('input', {
								type: 'range', min: GAP_MIN, max: GAP_MAX, step: GAP_STEP, value: spacing,
								'aria-label': '节点间距', style: { flex: '1 1 auto' },
								onChange: (event) => changeSpacing(event.target.value),
							}),
							h('span', { style: { minWidth: '24px', textAlign: 'right' } }, String(spacing)),
						),
					),
					h('div', { className: 'tng-section' },
						h('div', { className: 'tng-section-title' }, '诊断'),
						forkLog === undefined
							? h('div', { className: 'tng-muted' }, '正在读取诊断记录…')
							: forkLog.length === 0
								? h('div', { className: 'tng-muted' }, '还没有记录：插件没收到任何 session/created 事件（或刚重载过）。')
								: forkLog.map((entry, index) => h('div', {
									key: index, className: 'tng-muted',
									style: { fontFamily: 'monospace', fontSize: '11px' },
								}, `${entry.at ?? ''} ${entry.stage ?? ''} ${entry.sessionId ?? ''} ${entry.detail ?? ''}`)),
					),
				),
			)
		}

		/* ------------------------------------------------------------------ */
		/* 主区页面                                                            */
		/* ------------------------------------------------------------------ */

		/** Task Graph 主页面：关系图/看板 + 右侧详情栏。 */
		function TaskGraphPage(props) {
			const [state, setState] = useState({ phase: 'loading', data: undefined, error: '' })
			const [tab, setTab] = useState('kanban')
			const [query, setQuery] = useState('')
			const [showDone, setShowDone] = useState(() => readStoredFlag(SHOW_DONE_KEY, false))
			const [showSessions, setShowSessions] = useState(() => readStoredFlag(SHOW_SESSIONS_KEY, true))
			const [showLegend, setShowLegend] = useState(() => readStoredFlag(LEGEND_KEY, true))
			const [fitSignal, setFitSignal] = useState(0)
			const [focusSignal, setFocusSignal] = useState(0)
			const [selectedPath, setSelectedPath] = useState('')
			const [toast, setToast] = useState('')
			const [movingPath, setMovingPath] = useState('')
			const [spacing, setSpacing] = useState(() => readStoredGap())
			const [forkLog, setForkLog] = useState(undefined)
			const [settingsOpen, setSettingsOpen] = useState(false)
			const sessions = typeof props.useSessions === 'function'
				? props.useSessions((snapshot) => snapshot)
				: undefined
			// 归档集合来自 workspace 快照（sessions.list 里仍然包含归档会话）。
			const archivedIds = typeof props.useWorkspaces === 'function'
				? props.useWorkspaces((snapshot) => snapshot.archivedSessionIds)
				: undefined
			// 会话运行状态表：running / pendingInteraction / completionUnread。
			const statusTable = typeof props.useSessionStatus === 'function'
				? props.useSessionStatus((snapshot) => snapshot)
				: undefined
			// 可选工作区（「开新会话」时可以指定，不选就是 Obsidian 库目录）。
			const workspaceItems = typeof props.useWorkspaces === 'function'
				? props.useWorkspaces((snapshot) => snapshot.items)
				: undefined

			const load = useCallback(async () => {
				try {
					const value = await apiGet('/state')
					setState({ phase: 'ready', data: value, error: '' })
					return true
				} catch (error) {
					setState((current) => ({ phase: 'error', data: current.data, error: String(error?.message ?? error) }))
					return false
				}
			}, [])

			useEffect(() => { void load() }, [load])

			// 会话「任务」页签的 Task Graph 跳转：切到关系图并选中请求的任务。
			useEffect(() => {
				const consume = () => {
					const path = takePendingGraphTask()
					if (path === '') return
					setTab('graph')
					setQuery('')
					setSelectedPath(path)
					setFocusSignal((value) => value + 1)
					setSettingsOpen(false)
				}
				graphTaskOpenListeners.add(consume)
				consume()
				return () => { graphTaskOpenListeners.delete(consume) }
			}, [])

			// 实时更新：Host 侧监听 vault 里的 .md 变更并推进 revision，
			// 这里只轮询版本号，变了才拉快照；页面不可见时跳过，重新可见时立刻对齐。
			useEffect(() => {
				let stopped = false
				let timer
				let seen
				const tick = async () => {
					if (stopped) return
					const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
					if (!hidden) {
						try {
							const version = await apiGet('/version')
							if (seen === undefined) seen = version.revision
							else if (version.revision !== seen && await load()) seen = version.revision
						} catch {
							// 下一轮再试：连接恢复后自动跟上。
						}
					}
					if (!stopped) timer = setTimeout(tick, LIVE_POLL_MS)
				}
				const onVisible = () => {
					if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
					clearTimeout(timer)
					void tick()
				}
				timer = setTimeout(tick, LIVE_POLL_MS)
				if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
				return () => {
					stopped = true
					clearTimeout(timer)
					if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
				}
			}, [load])

			const data = state.data
			const index = useMemo(() => buildIndex(data?.tasks ?? []), [data])
			const statuses = data?.statuses ?? []
			// 看板只应用标题搜索（含全部状态）；关系图再叠加「关系图含已完成」筛选。
			const searchFiltered = useMemo(() => filterTasksByQuery(data?.tasks ?? [], query), [data, query])
			const graphTasks = useMemo(() => {
				// 关闭「关系图含已完成」时选中已完成任务：只展开该任务的关联子图，不改设置。
				if (showDone !== true && selectedPath !== '') {
					const selected = searchFiltered.find((task) => task.path === selectedPath)
					if (selected !== undefined && statusTier(selected, statuses) === TIER_DONE) {
						return tasksConnectedTo(searchFiltered, index, selectedPath)
					}
				}
				return filterGraphTasks(searchFiltered, statuses, showDone)
			}, [searchFiltered, index, statuses, selectedPath, showDone])
			const graphSelectedPath = selectedPath !== '' && graphTasks.some((task) => task.path === selectedPath)
				? selectedPath
				: ''

			const openTask = (path) => {
				setSelectedPath(path)
				setSettingsOpen(false)
			}

			// 间距：节点之间保持的最小距离，值越小整张图越往中心收。
			const changeSpacing = (value) => {
				const next = spacingOf(value)
				setSpacing(next)
				writeStoredGap(next)
			}

			// 左下角说明：勾选状态跨刷新保留。
			const changeShowLegend = (value) => {
				setShowLegend(value)
				writeStoredFlag(LEGEND_KEY, value)
			}

			// 其余显示开关同样写入 localStorage，刷新后保留。
			const changeShowDone = (value) => {
				setShowDone(value)
				writeStoredFlag(SHOW_DONE_KEY, value)
			}
			const changeShowSessions = (value) => {
				setShowSessions(value)
				writeStoredFlag(SHOW_SESSIONS_KEY, value)
			}

			// 诊断记录在设置侧栏打开时按需读取。
			const loadForkLog = async () => {
				setForkLog(undefined)
				try {
					const value = await apiGet('/fork-log')
					setForkLog(value?.entries ?? [])
				} catch (error) {
					setForkLog([{ stage: 'error', detail: String(error?.message ?? error) }])
				}
			}

			const moveTask = async (path, status) => {
				setMovingPath(path)
				try {
					await apiPost('/status', { path, status })
					setToast('状态已更新')
					await load()
				} catch (error) {
					setToast(String(error?.message ?? error))
				} finally {
					setMovingPath('')
				}
			}

			if (state.phase === 'loading') return h('div', { className: 'tng-page' }, h('div', { className: 'tng-empty' }, '正在读取 TaskNotes…'))
			if (state.phase === 'error' && data === undefined) {
				if (state.error.includes('token')) {
					return h('div', { className: 'tng-page' }, h(TokenSetup, {
						onSave: async (token) => {
							await apiPost('/token', { token })
							await load()
						},
					}))
				}
				return h('div', { className: 'tng-page' },
					h('div', { className: 'tng-error' }, state.error),
					h('div', { className: 'tng-empty' }, h('button', { type: 'button', className: 'tng-btn', onClick: () => void load() }, '重试')),
				)
			}

			return h('div', { className: 'tng-page' },
				h('div', { className: 'tng-bar' },
					h('span', { className: 'tng-bar-title' }, 'Task Graph'),
					h('div', { className: 'tng-tabs' },
						h('button', { type: 'button', className: 'tng-tab', 'data-active': tab === 'graph', onClick: () => setTab('graph') }, '关系图'),
						h('button', { type: 'button', className: 'tng-tab', 'data-active': tab === 'kanban', onClick: () => setTab('kanban') }, '看板'),
					),
					h('input', {
						className: 'tng-input', style: { flex: '0 1 180px' }, placeholder: '按标题过滤', value: query,
						onChange: (event) => setQuery(event.target.value),
					}),
					h('button', {
						type: 'button', className: 'tng-icon-btn', style: { marginLeft: 'auto' },
						title: '居中并铺满画布', 'aria-label': '居中并铺满画布',
						onClick: () => setFitSignal((value) => value + 1),
					}, h('svg', {
						width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none',
						stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
						'aria-hidden': true,
					}, h('path', { d: 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4' }))),
					h('button', {
						type: 'button', className: 'tng-icon-btn', style: { color: settingsOpen ? 'var(--dsw-alias-brand-primary)' : undefined },
						title: settingsOpen ? '收起显示设置' : '显示设置', 'aria-label': '显示设置',
						'aria-expanded': settingsOpen,
						onClick: () => {
							if (settingsOpen) { setSettingsOpen(false); return }
							setSettingsOpen(true)
							void loadForkLog()
						},
					}, '⚙'),
				),
				toast === '' ? null : h('div', { className: 'tng-toast', role: 'status' }, toast),
				data?.sessionFieldConfigured === false
					? h('div', { className: 'tng-toast' }, '还没有创建 dsh_sessions 用户字段：会话绑定会写不进去。到 TaskNotes → 设置 → Properties → Custom user fields 新建 List 类型字段，Property Name 填 dsh_sessions。')
					: null,
				state.phase === 'error' ? h('div', { className: 'tng-error' }, state.error) : null,
				h('div', { className: 'tng-main' },
					h('div', { className: 'tng-canvas' },
						tab === 'graph'
							? h(GraphView, {
								tasks: graphTasks, statuses, index, selectedPath: graphSelectedPath, focusSignal,
								onSelect: openTask, showSessions, showLegend, fitSignal, spacing,
								sessions, sessionStatus: statusTable, archivedIds,
								onOpenSession: props.openSession,
							})
							: h(KanbanView, {
								tasks: searchFiltered, statuses, selectedPath, onOpen: openTask, onMove: moveTask, movingPath,
								sessions, sessionStatus: statusTable, archivedIds,
							}),
					),
					settingsOpen
						? h(GraphSettings, {
							showDone, setShowDone: changeShowDone,
							showSessions, setShowSessions: changeShowSessions,
							showLegend, setShowLegend: changeShowLegend,
							spacing, changeSpacing, forkLog,
							onClose: () => setSettingsOpen(false),
						})
						: selectedPath !== ''
							? h(TaskDetail, {
								taskPath: selectedPath,
								sessions,
								sessionStatus: statusTable,
								archivedIds,
								workspaces: workspaceItems,
								vaultPath: data?.vaultPath ?? '',
								version: data?.generatedAt,
								onClose: () => setSelectedPath(''),
								openSession: props.openSession,
								startTaskSession: props.startTaskSession,
								bindSession: props.bindSession,
								unbindSession: props.unbindSession,
								restoreSession: props.restoreSession,
							})
							: h(GraphOverview, {
								tasks: graphTasks,
								statuses,
								index,
								showSessions,
								archivedIds,
								onSelect: openTask,
							}),
				),
			)
		}

		/* ------------------------------------------------------------------ */
		/* 插件主体                                                            */
		/* ------------------------------------------------------------------ */

		/** 需要注入的客户端服务。 */
		const inject = ['slots', 'uiWorkspace', 'sessions', 'workspaces', 'sidebarRight', 'layout', 'uiSession.sessionStatus']

		/**
		 * 注册左侧栏入口与主区页面。
		 * @param ctx - 浏览器上下文。
		 */
		function apply(ctx) {
			ctx.effect(() => {
				const style = document.createElement('style')
				style.id = 'dsh-tasknotes-graph-style'
				style.textContent = CSS
				document.head.appendChild(style)
				return () => style.remove()
			}, 'dsh-tasknotes-graph: styles')

			const openSession = (sessionId) => { ctx.uiWorkspace.openSession(sessionId) }
			const bindSession = (taskPath, sessionId) => apiPost('/bind', { path: taskPath, sessionId })
			const unbindSession = (taskPath, sessionId) => apiPost('/bind', { path: taskPath, sessionId, remove: true })
			const restoreSession = (sessionId) => ctx.uiWorkspace.unarchiveSession(sessionId)

			ctx.slots.inject('main', () => ctx.slots.register({
				name: 'main',
				key: PANEL_ID,
				inject: () => ({
					openSession,
					bindSession,
					unbindSession,
					restoreSession,
					startTaskSession: (task, workspaceId) => startTaskSession(ctx, task, workspaceId),
				}),
			}, PageRoot))

			ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
				name: 'sidebar.panellist',
				id: PANEL_ID,
				order: 5,
				label: 'Task Graph',
			}, PanelIcon))


			// 会话 View 页签：当前会话绑定了任务时，可直接切过来看任务文档。
			ctx.slots.inject('conversation.view', () => ctx.slots.register({
				name: 'conversation.view',
				id: TASK_VIEW_ID,
				order: 20,
				label: '任务',
				inject: (sessionId) => ({
					openNative: (relativePath) => {
						ctx.sidebarRight.openResource(fileAddress(sessionId, relativePath))
					},
					openGraph: (taskPath) => {
						if (typeof taskPath === 'string' && taskPath !== '') requestGraphTask(taskPath)
						ctx.layout.selectPanel(PANEL_ID)
					},
					openSession: (targetSessionId) => { ctx.uiWorkspace.openSession(targetSessionId) },
					unbindSession: (taskPath, targetSessionId) => unbindSession(taskPath, targetSessionId),
				}),
			}, TaskView))
		}

		/**
		 * 为任务开一个新会话：只建会话并绑定任务，不发消息。
		 * 用户发第一句话时，Host 的 agent/pre-step 会把任务内容自动注入并保持关联。
		 * @param ctx - 浏览器上下文。
		 * @param task - 任务对象（含 details）。
		 * @param workspaceId - 指定的工作区；空值时用 vault 目录（找不到就创建）。
		 * @returns 结果提示文本。
		 */
		async function startTaskSession(ctx, task, workspaceId) {
			const state = await apiGet('/state')
			const vaultPath = String(state?.vaultPath ?? '')
			const target = typeof workspaceId === 'string' && workspaceId !== ''
				? workspaceId
				: await ensureWorkspace(ctx, vaultPath)
			const before = new Set(ctx.sessions.list.getSnapshot().ids ?? [])
			ctx.uiWorkspace.startSession(target)
			const sessionId = await waitForNewSession(ctx, before, SESSION_WAIT_MS)
			if (sessionId === undefined) return '已打开新会话，但没有捕获到会话 id，可在下方选择会话手动绑定'
			await apiPost('/bind', { path: task.path, sessionId, newSession: true })
			return '已新建会话并关联任务；发第一句话时会自动带上任务内容'
		}

		/**
		 * 找到或创建 vault 对应的 workspace。
		 * @param ctx - 浏览器上下文。
		 * @param vaultPath - vault 绝对路径。
		 * @returns workspace id。
		 */
		async function ensureWorkspace(ctx, vaultPath) {
			const snapshot = ctx.workspaces.list.getSnapshot()
			const items = snapshot?.items ?? []
			const normalize = (value) => String(value ?? '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
			const hit = items.find((item) => normalize(item.path) === normalize(vaultPath))
			if (hit !== undefined) return hit.workspaceId
			const created = await ctx.workspaces.create({ path: vaultPath })
			return created.workspaceId
		}

		/**
		 * 等待会话列表里出现一个新会话。
		 * @param ctx - 浏览器上下文。
		 * @param before - 之前的会话 id 集合。
		 * @param timeoutMs - 超时。
		 * @returns 新会话 id，或 undefined。
		 */
		function waitForNewSession(ctx, before, timeoutMs) {
			return new Promise((resolve) => {
				const list = ctx.sessions.list
				let settled = false
				const finish = (value) => {
					if (settled) return
					settled = true
					clearTimeout(timer)
					try { unsubscribe() } catch { /* 已取消的订阅无需处理 */ }
					resolve(value)
				}
				const check = () => {
					const ids = list.getSnapshot().ids ?? []
					const found = ids.find((id) => !before.has(id))
					if (found !== undefined) finish(found)
				}
				const timer = setTimeout(() => finish(undefined), timeoutMs)
				const unsubscribe = list.subscribe(check)
				check()
			})
		}

		return {
			inject,
			apply,
			__internals: {
				layoutGraph, labelLines, linkTarget, buildIndex, GraphView, separateNodes,
				GraphOverview, TaskGraphPage, TaskView, nativeRelativePath, fileAddress, partitionSessions, resolveFocus,
				pushAway, stepSessions, trimmedSegment, pushOffSegment, stripDatePrefix, spacingOf,
				statusTier, statusColorOf, nodeRadius, summarizeTaskGraph, planLabels, fittedSpacing, obsidianUri,
				GraphSettings, fitViewTransform, indexTasksBySession, sessionStatusView, sessionColorOfState,
				mergeGraphLinks, buildScene3D, meshKindOfTier, createProjector3D, baseDistanceForScene,
				copyCameraState, assignCameraState, sessionIdsOf, latestTaskSessionId, sessionGlowOfState,
				taskSessionGlowState, KanbanView, taskNodeColor, rotate3, makeRotation,
				filterTasksByQuery, filterGraphTasks, tasksConnectedTo, readStoredFlag, writeStoredFlag,
				stepBaseDistance, syncVisualScene, stepVisualScene,
				taskSessionSwitchRows, requestGraphTask, takePendingGraphTask,
			},
		}
	},
})
