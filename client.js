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
		/** 布局变化时的位移动画时长。 */
		const MOVE_MS = 520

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
.tng-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 6px; border: none; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 15px; line-height: 1; }
.tng-icon-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.tng-main { flex: 1 1 auto; min-height: 0; display: flex; }
.tng-canvas { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.tng-pane { flex: 0 0 400px; width: 400px; max-width: 46%; min-height: 0; border-left: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; background: var(--dsw-alias-bg-layer-1); }
.tng-pane-head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.tng-pane-title { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin-right: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tng-empty { padding: 24px 16px; color: var(--dsw-alias-label-secondary); line-height: 1.7; }
.tng-error { margin: 8px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); font-size: 12px; white-space: pre-wrap; }
.tng-graph-wrap { position: relative; flex: 1 1 auto; min-height: 280px; overflow: hidden; }
.tng-graph { width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
.tng-graph[data-dragging='true'] { cursor: grabbing; }
.tng-legend { position: absolute; left: 10px; bottom: 10px; display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: var(--dsw-alias-label-secondary); background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent); border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 6px 9px; pointer-events: none; }
.tng-legend-row { display: flex; align-items: center; gap: 6px; }
.tng-legend-swatch { width: 12px; height: 2px; border-radius: 1px; }
/* 圈层示意：外圈 + 实心内点，表示「越往内优先级越高」。 */
.tng-legend-ring { width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid var(--dsw-alias-brand-primary); flex: 0 0 auto; }
/* 标签平时半透明，只当提示用，不压住节点与连线；悬停/选中时才完全显形。 */
.tng-node-label { font-size: 10px; fill: var(--dsw-alias-label-primary); pointer-events: none; user-select: none; opacity: .5; transition: opacity .16s ease; }
.tng-node[data-focus='true'] .tng-node-label { opacity: 1; }
.tng-node[data-soft='true'] .tng-node-label { opacity: .3; }
.tng-node { transition: opacity .16s ease, filter .16s ease; }
.tng-edge { transition: opacity .16s ease, stroke-width .16s ease; }
.tng-float { animation: tng-drift 6s ease-in-out infinite; will-change: transform; }
@keyframes tng-drift {
  0%, 100% { transform: translate(0, 0); }
  50% { transform: translate(1.2px, -2.6px); }
}
/* 会话节点：正在执行时呼吸，边流动 */
@keyframes tng-breathe {
  0%, 100% { opacity: .45; }
  50% { opacity: 1; }
}
@keyframes tng-flow {
  to { stroke-dashoffset: -24; }
}
.tng-pulse-node { animation: tng-breathe 1.9s ease-in-out infinite; }
.tng-pulse-edge {
  stroke-dasharray: 5 5;
  animation: tng-flow .7s linear infinite;
}
.tng-session-node { cursor: pointer; }
.tng-session-label { font-size: 9px; fill: var(--dsw-alias-label-secondary); pointer-events: none; user-select: none; }
@media (prefers-reduced-motion: reduce) {
  .tng-pulse-node, .tng-pulse-edge { animation: none; }
  .tng-float { animation: none; }
  .tng-node, .tng-edge, .tng-node-label { transition: none; }
}
.tng-kanban { flex: 1 1 auto; min-height: 0; display: flex; gap: 10px; padding: 10px 12px; overflow-x: auto; align-items: flex-start; }
.tng-column { flex: 0 0 220px; max-height: 100%; display: flex; flex-direction: column; min-height: 60px; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; }
.tng-column[data-over='true'] { border-color: var(--dsw-alias-brand-primary); }
.tng-column-head { display: flex; align-items: center; gap: 6px; padding: 7px 9px; font-size: 12px; font-weight: 600; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.tng-count { color: var(--dsw-alias-label-secondary); font-weight: 400; }
.tng-dot { width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; }
.tng-cards { overflow-y: auto; padding: 7px; display: flex; flex-direction: column; gap: 7px; min-height: 40px; }
.tng-card { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); border-radius: 8px; padding: 7px 9px; cursor: pointer; }
.tng-card:hover { border-color: var(--dsw-alias-border-l2); }
.tng-card[data-selected='true'] { border-color: var(--dsw-alias-brand-primary); }
.tng-card-title { font-size: 12px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.tng-card-meta { margin-top: 5px; font-size: 11px; color: var(--dsw-alias-label-secondary); display: flex; gap: 6px; flex-wrap: wrap; }
.tng-detail { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 10px 12px 28px; }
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
.tng-session { display: flex; align-items: center; gap: 8px; padding: 6px 7px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); margin-bottom: 6px; background: var(--dsw-alias-bg-base); }
.tng-session-main { flex: 1 1 auto; min-width: 0; cursor: pointer; }
.tng-session-title { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tng-session-sub { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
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

		/** 优先级档位：数字越小越靠内圈。 */
		const TIER_DONE = 0
		const TIER_RUNNING = 1
		const TIER_DELAYED = 2
		const TIER_OPEN = 3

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
		 * 读上次的「显示左下角说明」选择。
		 * @returns 是否显示；没存过时默认显示。
		 */
		function readShowLegend() {
			try {
				return window.localStorage.getItem(LEGEND_KEY) !== '0'
			} catch {
				return true
			}
		}

		/**
		 * 记住「显示左下角说明」选择。
		 * @param value - 是否显示。
		 */
		function writeShowLegend(value) {
			try {
				window.localStorage.setItem(LEGEND_KEY, value ? '1' : '0')
			} catch {
				// 隐私模式或配额不足时只是不记忆偏好。
			}
		}

		/**
		 * 任务状态的优先级档位：已完成在最内圈，其次正在执行、延迟，最后是未开始的。
		 * 状态按 TaskNotes 的默认取值识别（`done` / `in-progress` / `delay`），
		 * 自定义状态按 `isCompleted` 与关键字归位，认不出来的算作未开始。
		 * @param task - 任务对象。
		 * @param statuses - TaskNotes 的状态定义。
		 * @returns 0..3 的档位。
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
		 * 圈层按「优先级（任务状态）为主序、父子层级为次序」排序：内圈优先级更高，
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

			// 圈层：每个优先级一档——已完成在最内圈，其次是正在执行、延迟，未开始的在最外圈。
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
		function GraphView(props) {
			const {
				tasks, statuses, index, selectedPath, onSelect, showDeps, showProjects, showLegend, fitSignal,
				sessions, sessionStatus, archivedIds, onOpenSession,
			} = props
			// 节点间距：布局与每帧的防堆叠推挤用同一个值。
			const spacing = spacingOf(props.spacing)
			const wrapRef = useRef(null)
			const dragRef = useRef(null)
			const [size, setSize] = useState({ width: 720, height: 520 })
			const [view, setView] = useState({ k: 1, x: 0, y: 0 })
			const [dragging, setDragging] = useState(false)
			const [hovered, setHovered] = useState('')
			// 当前屏幕坐标（随布局变化做补间），key 为任务路径。
			// 当前屏幕上的节点条目（位置、透明度、关联边），key 为任务路径。
			const nodesRef = useRef(new Map())
			// 会话节点条目，key 为 `s:<sessionId>`，与任务节点走同一套补间/淡入淡出。
			const sessionRef = useRef(new Map())
			// 用户手动缩放/平移之前，画布或布局变化都重新适配；之后保留用户视图。
			const userAdjusted = useRef(false)
			// 当前渲染的缩放/平移，以及最近一次请求的目标值；缩放与自动适配都走短补间。
			const viewRef = useRef({ k: 1, x: 0, y: 0 })
			const viewTargetRef = useRef({ k: 1, x: 0, y: 0 })
			const viewAnimRef = useRef(0)
			const viewFrameRef = useRef(0)
			const [, forceRender] = useState(0)

			// 指数缓动：每帧朝目标靠近固定比例，连续滚轮时目标可随时更新，
			// 画面始终从当前位置继续追，带一点延迟感，不会重新起跳。
			const settleView = () => {
				const target = viewTargetRef.current
				const current = viewRef.current
				const now = typeof performance === 'undefined' ? Date.now() : performance.now()
				const elapsed = viewFrameRef.current === 0 ? 16 : Math.max(1, Math.min(64, now - viewFrameRef.current))
				viewFrameRef.current = now
				const alpha = 1 - Math.exp(-elapsed / 160)
				const next = {
					k: current.k + (target.k - current.k) * alpha,
					x: current.x + (target.x - current.x) * alpha,
					y: current.y + (target.y - current.y) * alpha,
				}
				const settled = Math.abs(target.k - next.k) < 0.0005
					&& Math.abs(target.x - next.x) < 0.2
					&& Math.abs(target.y - next.y) < 0.2
				const value = settled ? target : next
				viewRef.current = value
				setView(value)
				viewAnimRef.current = settled ? 0 : requestAnimationFrame(settleView)
			}

			const followView = () => {
				if (viewAnimRef.current !== 0) return
				viewFrameRef.current = 0
				viewAnimRef.current = requestAnimationFrame(settleView)
			}

			useEffect(() => () => cancelAnimationFrame(viewAnimRef.current), [])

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
				// 父关系始终参与分层：关掉“项目”只是藏边，不改变同心圆结构。
				const parentOf = new Map()
				for (const task of tasks) {
					for (const project of projectsOf(task)) {
						const parent = resolveLink(index, project)
						if (parent === undefined || parent.path === task.path) continue
						if (!parentOf.has(task.path)) parentOf.set(task.path, parent.path)
						if (showProjects) links.push({ source: parent.path, target: task.path, type: 'project' })
					}
					if (showDeps) {
						for (const dependency of blockedByOf(task)) {
							const blocker = resolveLink(index, dependency)
							if (blocker !== undefined && blocker.path !== task.path) {
								links.push({ source: blocker.path, target: task.path, type: 'dep' })
							}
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
				// 优先级档位决定圈层：已完成在内、未开始在外。
				const tierOf = new Map()
				for (const node of nodes) tierOf.set(node.id, statusTier(node.task, statuses))
				// 节点多到画布放不下时按画布收紧间距，圈层关系不变。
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
			}, [tasks, index, statuses, spacing, showDeps, showProjects, size.width, size.height])

			// 会话状态：running / pendingInteraction / completionUnread。
			const statusOf = (sessionId) => {
				const table = sessionStatus
				const entry = table === undefined || table === null ? undefined : table.get?.(sessionId)
				return entry ?? undefined
			}

			// 与左侧会话列表同源的会话主状态：待处理（仅侧栏会展示的类型）→
			// 自身或直属子代理执行中 → 未读完成 → 空闲。
			const sessionViewOf = (sessionId) => {
				const status = statusOf(sessionId)
				const running = (status?.running ?? sessions?.byId?.[sessionId]?.running) === true
				const runningSubagents = runningSubagentCount(sessions, sessionStatus, sessionId)
				return { status, running, runningSubagents, state: sessionState(status, running, runningSubagents) }
			}

			// 会话 → 它关联的所有任务（来自任务 customProperties.dsh_sessions）。
			// 一个会话可以绑多个任务，所以这里是共享节点：一张图里只画一次。
			const tasksBySession = useMemo(() => {
				const archived = new Set(archivedIds ?? [])
				const map = new Map()
				for (const node of graph.nodes) {
					const raw = node.task?.customProperties?.dsh_sessions
					const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw !== '' ? [raw] : []
					for (const id of list) {
						if (archived.has(id)) continue
						const bucket = map.get(id)
						if (bucket === undefined) map.set(id, [node.id])
						else if (!bucket.includes(node.id)) bucket.push(node.id)
					}
				}
				return map
			}, [graph.nodes, archivedIds])

			// 会话目标位置：关联任务当前位置的质心外侧；同一组任务上的多个会话按角度散开。
			// 传入一份任务条目用于计算（自动适配时传最终位置，避免用补间中的位置估算）。
			const desiredSessions = (taskEntries = nodesRef.current) => {
				const out = new Map()
				const totals = new Map()
				for (const taskPaths of tasksBySession.values()) {
					const signature = [...taskPaths].sort().join('|')
					totals.set(signature, (totals.get(signature) ?? 0) + 1)
				}
				const seen = new Map()
				for (const [sessionId, taskPaths] of tasksBySession) {
					const anchors = taskPaths.map((taskPath) => taskEntries.get(taskPath)).filter((entry) => entry !== undefined)
					if (anchors.length === 0) continue
					const centerX = anchors.reduce((sum, anchor) => sum + anchor.x, 0) / anchors.length
					const centerY = anchors.reduce((sum, anchor) => sum + anchor.y, 0) / anchors.length
					let angle = Math.atan2(centerY - size.height / 2, centerX - size.width / 2)
					const signature = [...taskPaths].sort().join('|')
					const total = totals.get(signature) ?? 1
					const index = seen.get(signature) ?? 0
					seen.set(signature, index + 1)
					if (total > 1) angle += (index - (total - 1) / 2) * 0.55
					const distance = Math.max(...anchors.map((anchor) => anchor.radius)) + 34
					out.set(`s:${sessionId}`, {
						sessionId,
						x: centerX + Math.cos(angle) * distance,
						y: centerY + Math.sin(angle) * distance,
						radius: 4.5,
						anchors: taskPaths,
					})
				}
				// 目标点先做一次避让（只移动会话）：补间过程中也不会压到任务、彼此或连线。
				const points = [...out.values()]
				const taskItems = [...taskEntries.values()]
				const segments = []
				for (const link of graph.links) {
					const a = taskEntries.get(link.source)
					const b = taskEntries.get(link.target)
					if (a === undefined || b === undefined) continue
					segments.push({ a, b, pair: [link.source, link.target] })
				}
				// 会话自己的连线也要算进去：别的会话不能压在它上面。
				for (const point of points) {
					for (const anchorPath of point.anchors) {
						const anchor = taskEntries.get(anchorPath)
						if (anchor === undefined) continue
						segments.push({ a: anchor, b: point, pair: [], owner: point.sessionId })
					}
				}
				for (let pass = 0; pass < 4; pass += 1) {
					for (const point of points) {
						for (const task of taskItems) pushAway(task, point, task.radius + point.radius + 14)
						for (const other of points) {
							if (other === point) continue
							pushAway(other, point, point.radius * 2 + 12)
						}
						for (const segment of segments) {
							if (segment.owner === point.sessionId) continue
							// 自己的关联任务之间的连线不推（会话本来就是从那里连出去的）。
							if (segment.pair.every((taskPath) => point.anchors.includes(taskPath))) continue
							pushOffSegment(point, segment.a, segment.b, point.radius + 7)
						}
					}
				}
				return out
			}

			// 让关系图居中并铺满画布：按任务的最终布局位置和随之算出的会话位置求包围盒。
			const fitViewToCanvas = () => {
				const targetEntries = new Map()
				for (const node of graph.nodes) {
					const target = graph.byPath.get(node.id)
					if (target === undefined) continue
					const degree = graph.degree.get(node.id) ?? 0
					const depth = graph.depths.get(node.id) ?? 0
					targetEntries.set(node.id, {
						x: target.x,
						y: target.y,
						radius: 6 + Math.min(7, degree * 1.1) + (depth === 0 ? 2 : 0),
					})
				}
				const fitted = fitViewTransform(
					[...targetEntries.values(), ...desiredSessions(targetEntries).values()],
					size.width,
					size.height,
				)
				if (fitted === undefined) return
				viewTargetRef.current = fitted
				followView()
			}

			// 工具栏的「居中并铺满画布」按钮：重置为自动适配并立即适配一次。
			useEffect(() => {
				if (fitSignal <= 0) return
				userAdjusted.current = false
				fitViewToCanvas()
			}, [fitSignal])

			// 正在执行的任务：自身 + 祖先链都要呼吸，形成“整条关联路径”。
			const pulsingTasks = useMemo(() => {
				const set = new Set()
				for (const [sessionId, taskPaths] of tasksBySession) {
					if (sessionViewOf(sessionId).state !== 'running') continue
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

			// 悬停聚焦：任务 → 自身 + 相邻任务 + 这些任务上的会话；会话 → 自身 + 关联任务的上溯链。
			const focus = useMemo(
				() => resolveFocus(hovered, graph.adjacency, graph.parentOf, tasksBySession),
				[hovered, graph.adjacency, graph.parentOf, tasksBySession],
			)

			// 节点太多时关掉漂浮动画，避免上百个 SVG 动画拖慢渲染。
			const drifting = graph.nodes.length <= 250

			// 布局/筛选变化：位置补间 + 新任务渐入、离开的任务渐出，边跟着端点一起淡。
			// 会话节点走同一套补间与淡入淡出，并和任务一起做不重叠推挤。
			useEffect(() => {
				const live = nodesRef.current
				const liveSessions = sessionRef.current
				const targets = graph.byPath
				const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
				const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

				// 本帧的边挂到两端条目上，节点淡出时它的边跟着淡。
				const edgesByPath = new Map()
				for (const link of graph.links) {
					const key = `${link.type}|${link.source}|${link.target}`
					for (const path of [link.source, link.target]) {
						if (!edgesByPath.has(path)) edgesByPath.set(path, [])
						edgesByPath.get(path).push({ key, source: link.source, target: link.target, type: link.type })
					}
				}

				const origin = new Map()
				for (const node of graph.nodes) {
					const target = targets.get(node.id)
					if (target === undefined) continue
					const degree = graph.degree.get(node.id) ?? 0
					const depth = graph.depths.get(node.id) ?? 0
					const radius = 6 + Math.min(7, degree * 1.1) + (depth === 0 ? 2 : 0)
					const entry = live.get(node.id)
					if (entry === undefined) {
						live.set(node.id, {
							task: node.task, radius, depth,
							x: target.x, y: target.y, opacity: 0, targetOpacity: 1, leaving: false,
							edges: edgesByPath.get(node.id) ?? [],
						})
						origin.set(node.id, { x: target.x, y: target.y, opacity: 0 })
					} else {
						entry.task = node.task
						entry.radius = radius
						entry.depth = depth
						entry.leaving = false
						entry.targetOpacity = 1
						entry.edges = edgesByPath.get(node.id) ?? []
						origin.set(node.id, { x: entry.x, y: entry.y, opacity: entry.opacity })
					}
				}

				// 被筛掉的任务：留在原地淡出，结束再移除。
				for (const [path, entry] of live) {
					if (targets.has(path)) continue
					entry.leaving = true
					entry.targetOpacity = 0
					origin.set(path, { x: entry.x, y: entry.y, opacity: entry.opacity })
				}

				// 会话条目：出现时从 0 渐入，消失时淡出后再移除。
				const sessionOrigin = new Map()
				for (const sessionId of tasksBySession.keys()) {
					const key = `s:${sessionId}`
					const entry = liveSessions.get(key)
					if (entry === undefined) {
						liveSessions.set(key, {
							key, sessionId, radius: 4.5,
							x: 0, y: 0, placed: false,
							opacity: 0, targetOpacity: 1, leaving: false,
						})
						sessionOrigin.set(key, { opacity: 0 })
					} else {
						entry.leaving = false
						entry.targetOpacity = 1
						// 变化前的位置必须一起记下来，否则补间基准缺 x/y 会算出 NaN（节点会漂到原点）。
						sessionOrigin.set(key, { x: entry.x, y: entry.y, opacity: entry.opacity })
					}
				}
				for (const [key, entry] of liveSessions) {
					if (tasksBySession.has(entry.sessionId)) continue
					entry.leaving = true
					entry.targetOpacity = 0
					sessionOrigin.set(key, { opacity: entry.opacity })
				}


				// 用户还没手动缩放/平移时，按当前最终布局让节点刚好铺满画布；
				// 画布尺寸或任务变化后重新适配，避免初始尺寸偏差导致偏移。
				if (!userAdjusted.current && targets.size > 0) {
					const element = wrapRef.current
					const measured = element !== null
						&& Math.abs(element.clientWidth - size.width) <= 1
						&& Math.abs(element.clientHeight - size.height) <= 1
					if (measured) fitViewToCanvas()
				}

				if (reduced) {
					for (const [path, entry] of live) {
						const target = targets.get(path)
						if (target !== undefined && !entry.leaving) { entry.x = target.x; entry.y = target.y }
						entry.opacity = entry.targetOpacity
						if (entry.leaving) live.delete(path)
					}
					for (const [key, target] of desiredSessions()) {
						const entry = liveSessions.get(key)
						if (entry === undefined) continue
						entry.x = target.x
						entry.y = target.y
						entry.placed = true
					}
					for (const [key, entry] of liveSessions) {
						entry.opacity = entry.targetOpacity
						if (entry.leaving) liveSessions.delete(key)
					}
					forceRender((value) => value + 1)
					return undefined
				}

				const start = now()
				let frame = 0
				const step = () => {
					const progress = Math.min(1, (now() - start) / MOVE_MS)
					const eased = 1 - (1 - progress) ** 3
					for (const [path, entry] of [...live]) {
						const from = origin.get(path) ?? { x: entry.x, y: entry.y, opacity: entry.opacity }
						const target = targets.get(path)
						if (target !== undefined && !entry.leaving) {
							entry.x = from.x + (target.x - from.x) * eased
							entry.y = from.y + (target.y - from.y) * eased
						}
						entry.opacity = from.opacity + (entry.targetOpacity - from.opacity) * eased
						if (entry.leaving && progress >= 1) live.delete(path)
					}
					// 移动途中也不允许堆叠：任务之间先互相推开（保持原来的力导向结果），
					// 再算会话目标点——这样会话避让用的是本帧最终的节点位置，不会算完又被挤歪。
					separateNodes([...live.values()], graph.gap, live.size > 120 ? 2 : 5, { width: size.width, height: size.height })
					const desired = desiredSessions()
					stepSessions(liveSessions, desired, sessionOrigin, eased)
					for (const [key, entry] of [...liveSessions]) {
						if (entry.leaving && progress >= 1) liveSessions.delete(key)
					}
					forceRender((value) => value + 1)
					if (progress < 1) frame = requestAnimationFrame(step)
				}
				frame = requestAnimationFrame(step)
				return () => cancelAnimationFrame(frame)
			}, [graph, tasksBySession, size.width, size.height])

			useEffect(() => {
				const element = wrapRef.current
				if (element === null) return undefined
				const onWheel = (event) => {
					event.preventDefault()
					userAdjusted.current = true
					const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
					const base = viewTargetRef.current
					const nextK = Math.min(2.6, Math.max(0.4, base.k * factor))
					const rect = element.getBoundingClientRect()
					const px = event.clientX - rect.left
					const py = event.clientY - rect.top
					const ratio = nextK / base.k
					const target = { k: nextK, x: px - (px - base.x) * ratio, y: py - (py - base.y) * ratio }
					viewTargetRef.current = target
					followView()
				}
				element.addEventListener('wheel', onWheel, { passive: false })
				return () => element.removeEventListener('wheel', onWheel)
			}, [])

			const taskStatusColor = (status) => {
				const hit = (statuses ?? []).find((entry) => entry.value === status || entry.id === status)
				return hit?.color ?? 'var(--dsw-alias-label-secondary)'
			}

			// 只有背景（画布矩形）能起拖拽，节点保留自己的点击。
			const onPointerDown = (event) => {
				const target = event.target
				const onCanvas = target === event.currentTarget || target?.dataset?.canvas === '1'
				if (!onCanvas) return
				userAdjusted.current = true
				cancelAnimationFrame(viewAnimRef.current)
				viewAnimRef.current = 0
				viewFrameRef.current = 0
				viewTargetRef.current = viewRef.current
				dragRef.current = { x: event.clientX, y: event.clientY, startX: viewRef.current.x, startY: viewRef.current.y }
				setDragging(true)
				event.currentTarget.setPointerCapture?.(event.pointerId)
			}
			const onPointerMove = (event) => {
				const drag = dragRef.current
				if (drag === null) return
				const next = {
					k: viewRef.current.k,
					x: drag.startX + (event.clientX - drag.x),
					y: drag.startY + (event.clientY - drag.y),
				}
				viewRef.current = next
				viewTargetRef.current = next
				setView(next)
			}
			const endDrag = () => { dragRef.current = null; setDragging(false) }
			// 离开画布时同时收掉拖拽与悬停高亮。
			const leaveCanvas = () => { endDrag(); setHovered('') }

			if (graph.nodes.length === 0 && nodesRef.current.size === 0) {
				return h('div', { className: 'tng-empty' }, '当前过滤条件下没有任务。')
			}

			// 渲染用当前屏幕条目（含正在淡出的任务），边按端点去重。
			// 首帧（effect 还没跑）按布局结果先建一份透明条目，随后由 effect 渐入。
			if (nodesRef.current.size === 0 && graph.nodes.length > 0) {
				for (const node of graph.nodes) {
					const target = graph.byPath.get(node.id)
					if (target === undefined) continue
					const degree = graph.degree.get(node.id) ?? 0
					const depth = graph.depths.get(node.id) ?? 0
					nodesRef.current.set(node.id, {
						task: node.task,
						radius: 6 + Math.min(7, degree * 1.1) + (depth === 0 ? 2 : 0),
						depth,
						x: target.x,
						y: target.y,
						opacity: 0,
						targetOpacity: 1,
						leaving: false,
						edges: [],
					})
				}
			}
			// 渲染用当前屏幕条目（含正在淡出的任务），边按端点去重。
			const entries = [...nodesRef.current.values()]
			const drawnEdges = []
			const seenEdges = new Set()
			for (const entry of entries) {
				for (const edge of entry.edges) {
					if (seenEdges.has(edge.key)) continue
					seenEdges.add(edge.key)
					drawnEdges.push(edge)
				}
			}
			if (drawnEdges.length === 0) {
				for (const link of graph.links) {
					drawnEdges.push({ key: `${link.type}|${link.source}|${link.target}`, source: link.source, target: link.target, type: link.type })
				}
			}

			// 首帧同样先给会话条目落位（与任务一样透明起始，随后由 effect 渐入）。
			if (sessionRef.current.size === 0 && tasksBySession.size > 0) {
				for (const [sessionId, taskPaths] of tasksBySession) {
					const anchors = taskPaths.map((taskPath) => nodesRef.current.get(taskPath)).filter((entry) => entry !== undefined)
					if (anchors.length === 0) continue
					const centerX = anchors.reduce((sum, anchor) => sum + anchor.x, 0) / anchors.length
					const centerY = anchors.reduce((sum, anchor) => sum + anchor.y, 0) / anchors.length
					const outX = centerX - size.width / 2
					const outY = centerY - size.height / 2
					const length = Math.hypot(outX, outY) || 1
					const distance = Math.max(...anchors.map((anchor) => anchor.radius)) + 34
					sessionRef.current.set(`s:${sessionId}`, {
						key: `s:${sessionId}`,
						sessionId,
						radius: 4.5,
						x: centerX + (outX / length) * distance,
						y: centerY + (outY / length) * distance,
						placed: true,
						opacity: 0,
						targetOpacity: 1,
						leaving: false,
					})
				}
			}

			// 同一对任务的「依赖 + 项目」两条边只画一条（依赖优先），否则会完全重合。
			{
				const byPair = new Map()
				const merged = []
				for (const link of drawnEdges) {
					const pairKey = [link.source, link.target].sort().join('|')
					const existing = byPair.get(pairKey)
					if (existing === undefined) {
						const copy = { ...link, pairKey }
						byPair.set(pairKey, copy)
						merged.push(copy)
						continue
					}
					if (link.type === 'dep' && existing.type !== 'dep') {
						existing.type = 'dep'
						existing.key = `${existing.key}|dep`
					}
				}
				drawnEdges.length = 0
				drawnEdges.push(...merged)
			}

			// 会话节点：一个会话只画一次（共享节点），位置来自补间后的条目，
			// 再分别连线到它关联的每个任务——一对多时是星形。
			const sessionNodes = []
			for (const entry of sessionRef.current.values()) {
				const taskPaths = tasksBySession.get(entry.sessionId)
				if (taskPaths === undefined) continue
				const anchors = taskPaths.map((taskPath) => nodesRef.current.get(taskPath)).filter((anchor) => anchor !== undefined)
				if (anchors.length === 0) continue
				const view = sessionViewOf(entry.sessionId)
				sessionNodes.push({
					key: entry.key,
					sessionId: entry.sessionId,
					title: sessions?.byId?.[entry.sessionId]?.displayTitle ?? entry.sessionId,
					x: entry.x,
					y: entry.y,
					anchors,
					anchorPaths: taskPaths,
					opacity: entry.opacity,
					status: view.status,
					running: view.running,
					runningSubagents: view.runningSubagents,
					state: view.state,
				})
			}
			const sessionColor = (node) => {
				switch (node.state) {
					case 'pending': return 'var(--dsw-alias-state-warn-primary)'
					case 'running': return 'var(--dsw-alias-brand-primary)'
					case 'done': return 'var(--dsw-alias-state-success-primary)'
					case 'failed': return 'var(--dsw-alias-state-error-primary)'
					default: return 'var(--dsw-alias-border-l2)'
				}
			}

			// 标签：沿半径朝外贴在节点旁。图是圆的，文字也朝外散开，比全部堆在
			// 圆点正下方更不容易互相压住。
			const { labels: labelsByPath, soft: softLabels } = planLabels(
				entries,
				view.k,
				(path) => (path === hovered ? 0 : path === selectedPath ? 1 : pulsingTasks.has(path) ? 2 : 3),
			)

			return h('div', { className: 'tng-graph-wrap', ref: wrapRef },
				h('svg', {
					className: 'tng-graph',
					viewBox: `0 0 ${size.width} ${size.height}`,
					'data-dragging': dragging,
					onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerLeave: leaveCanvas,
				},
					h('defs', null,
						h('marker', { id: 'tng-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' },
							h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: 'var(--dsw-alias-state-warn-primary)' }),
						),
					),
					h('rect', {
						'data-canvas': '1', x: 0, y: 0, width: size.width, height: size.height, fill: 'transparent',
					}),
					h('g', { transform: `translate(${view.x} ${view.y}) scale(${view.k})` },
						drawnEdges.map((link) => {
							const a = nodesRef.current.get(link.source)
							const b = nodesRef.current.get(link.target)
							if (a === undefined || b === undefined) return null
							const related = focus !== null && (focus.tasks.has(link.source) || focus.tasks.has(link.target))
							const dimmed = focus !== null && !related
							// 执行中的会话会把「任务 → 祖先任务」这条关联路径点亮并流动。
							const flowing = link.type === 'project'
								&& pulsingTasks.has(link.source) && pulsingTasks.has(link.target)
								&& (graph.parentOf.get(link.source) === link.target || graph.parentOf.get(link.target) === link.source)
							const base = dimmed ? 0.06 : related ? 1 : 0.85
							// 直线，但按两端半径裁短：线只画在两个圆点之间，不压在节点上。
							const segment = trimmedSegment(
								a, b,
								a.radius * (0.7 + 0.3 * a.opacity),
								b.radius * (0.7 + 0.3 * b.opacity) + (link.type === 'dep' ? 3 : 0),
							)
							if (segment === undefined) return null
							return h('line', {
								key: link.key,
								className: flowing ? 'tng-edge tng-pulse-edge' : 'tng-edge',
								x1: segment.x1, y1: segment.y1, x2: segment.x2, y2: segment.y2,
								stroke: flowing
									? 'var(--dsw-alias-brand-primary)'
									: link.type === 'dep' ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-border-l2)',
								strokeWidth: flowing ? 2 : related ? 2.4 : link.type === 'dep' ? 1.6 : 1,
								strokeDasharray: link.type === 'dep' ? undefined : '4 3',
								strokeLinecap: 'round',
								markerEnd: link.type === 'dep' ? 'url(#tng-arrow)' : undefined,
								opacity: base * Math.min(a.opacity, b.opacity),
							})
						}),
						entries.map((entry, nodeIndex) => {
							const path = entry.task.path
							// 淡入时圆点由小变大，淡出时缩回去。
							const radius = entry.radius * (0.7 + 0.3 * entry.opacity)
							const active = path === selectedPath
							const label = labelsByPath.get(path)
							const lines = label?.lines ?? []
							const isHovered = path === hovered
							const isRelated = focus !== null && focus.tasks.has(path)
							const dimmed = focus !== null && !isRelated
							return h('g', {
								key: path,
								className: 'tng-node',
								transform: `translate(${entry.x} ${entry.y})`,
								// 悬停 / 选中 / 聚焦时标签才完全显形，平时半透明（见 CSS）。
								'data-focus': isHovered || active || isRelated,
								'data-soft': softLabels.has(path),
								style: {
									cursor: 'pointer',
									opacity: (dimmed ? 0.14 : 1) * entry.opacity,
									filter: dimmed
										? 'grayscale(1)'
										: isHovered
											? 'drop-shadow(0 0 6px var(--dsw-alias-brand-primary))'
											: isRelated ? 'drop-shadow(0 0 3px var(--dsw-alias-brand-primary))' : undefined,
								},
								onPointerEnter: () => setHovered(path),
								onPointerLeave: () => setHovered((current) => (current === path ? '' : current)),
								onPointerDown: (event) => event.stopPropagation(),
								onClick: (event) => { event.stopPropagation(); onSelect(path) },
							},
								// 漂浮：外层负责定位，内层只做缓慢位移，互不覆盖。
								h('g', {
									className: drifting ? 'tng-float' : undefined,
									style: drifting ? {
										animationDuration: `${(5.5 + (nodeIndex % 6) * 0.8).toFixed(1)}s`,
										animationDelay: `-${((nodeIndex * 1.7) % 9).toFixed(2)}s`,
									} : undefined,
								},
									h('title', null, entry.task.title),
									h('circle', {
										r: radius, fill: taskStatusColor(entry.task.status),
										stroke: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-base)',
										strokeWidth: active ? 2.5 : 1.5,
									}),
									pulsingTasks.has(path) ? h('circle', {
										className: 'tng-pulse-node',
										r: radius + 6,
										fill: 'none',
										stroke: 'var(--dsw-alias-brand-primary)',
										strokeWidth: 1.4,
										pointerEvents: 'none',
									}) : null,
									// 透明命中区：悬停/点击不必精确点到圆点。
									h('circle', { r: radius + 8, fill: 'transparent' }),
									lines.length === 0 ? null : h('text', {
										className: 'tng-node-label',
										// 标签位置按画布算好后换成节点内的相对坐标。
										x: label.x - entry.x,
										y: label.y - entry.y,
										textAnchor: label.anchor,
										style: { paintOrder: 'stroke', stroke: 'var(--dsw-alias-bg-base)', strokeWidth: 3, strokeLinejoin: 'round' },
									}, lines.map((line, lineIndex) => h('tspan', {
										key: lineIndex,
										x: label.x - entry.x,
										dy: lineIndex === 0 ? 0 : 11,
									}, line))),
								),
							)
						}),
						// 任务 ↔ 会话的关联路径：同样裁到两端边缘，不覆盖节点。
						// 从会话画到任务，虚线动画（stroke-dashoffset 递减）就是「会话 → 任务」的方向。
						sessionNodes.map((node) => {
							const running = node.state === 'running'
							const related = focus === null
								|| focus.sessions.has(node.sessionId)
								|| node.anchorPaths.some((taskPath) => focus.tasks.has(taskPath))
							const sessionRadius = 4.5 * (0.7 + 0.3 * node.opacity)
							return node.anchors.map((anchor, index) => {
								const segment = trimmedSegment(
									node, anchor,
									sessionRadius,
									anchor.radius * (0.7 + 0.3 * anchor.opacity) + 3,
								)
								if (segment === undefined) return null
								return h('line', {
									key: `se|${node.key}|${index}`,
									className: running ? 'tng-edge tng-pulse-edge' : 'tng-edge',
									x1: segment.x1, y1: segment.y1, x2: segment.x2, y2: segment.y2,
									stroke: sessionColor(node),
									strokeWidth: related && focus !== null ? 2 : running ? 1.6 : 1,
									strokeDasharray: running ? undefined : '2 3',
									strokeLinecap: 'round',
									opacity: (focus !== null && !related ? 0.06 : 0.9) * node.opacity,
								})
							})
						}),
						sessionNodes.map((node) => {
							const running = node.state === 'running'
							const isHovered = hovered === `s:${node.sessionId}`
							const related = focus === null
								|| focus.sessions.has(node.sessionId)
								|| node.anchorPaths.some((taskPath) => focus.tasks.has(taskPath))
							const dimmed = focus !== null && !related
							// 与任务节点一致：淡入时由小变大，淡出时缩回去。
							const radius = 4.5 * (0.7 + 0.3 * node.opacity)
							return h('g', {
								key: `sn|${node.key}`,
								className: 'tng-session-node',
								transform: `translate(${node.x} ${node.y})`,
								style: {
									opacity: (dimmed ? 0.14 : 1) * node.opacity,
									filter: dimmed
										? 'grayscale(1)'
										: isHovered
											? 'drop-shadow(0 0 6px var(--dsw-alias-brand-primary))'
											: related && focus !== null ? 'drop-shadow(0 0 3px var(--dsw-alias-brand-primary))' : undefined,
								},
								onPointerDown: (event) => event.stopPropagation(),
								onPointerEnter: () => setHovered(`s:${node.sessionId}`),
								onPointerLeave: () => setHovered((current) => (current === `s:${node.sessionId}` ? '' : current)),
								onClick: (event) => {
									event.stopPropagation()
									if (typeof onOpenSession === 'function') onOpenSession(node.sessionId)
								},
							},
								h('title', null, `${node.title} · ${sessionStatusText(node)}`),
									running ? h('circle', {
										className: 'tng-pulse-node',
										r: radius + 4.5,
										fill: 'none',
										stroke: sessionColor(node),
										strokeWidth: 1,
										pointerEvents: 'none',
									}) : null,
									h('circle', {
										r: radius,
										fill: sessionColor(node),
										stroke: 'var(--dsw-alias-bg-base)',
										strokeWidth: 1,
									}),
								h('circle', { r: 9, fill: 'transparent' }),
							)
						}),
					),
				),
				showLegend === false ? null : h('div', { className: 'tng-legend' },
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-swatch', style: { background: 'var(--dsw-alias-state-warn-primary)' } }), '阻塞依赖（箭头指向被阻塞方）'),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-swatch', style: { background: 'var(--dsw-alias-border-l2)' } }), '项目 / 子任务'),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-ring' }), '内圈优先级更高：已完成 → 进行中 → 延迟 → 未开始'),
					h('div', { className: 'tng-legend-row' }, h('span', null, '同一优先级里：父任务靠内 · 子任务靠外')),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-swatch', style: { background: 'var(--dsw-alias-brand-primary)', borderRadius: '50%' } }), '小圆点 = 关联会话（执行中呼吸）'),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-swatch', style: { background: 'var(--dsw-alias-state-success-primary)', borderRadius: '50%' } }), '绿 = 有未读完成'),
					h('div', { className: 'tng-legend-row' }, h('span', { className: 'tng-legend-swatch', style: { background: 'var(--dsw-alias-state-warn-primary)', borderRadius: '50%' } }), '黄 = 待审核 / 待选择'),
					h('div', { className: 'tng-legend-row' }, h('span', null, `节点 ${graph.nodes.length} · 会话 ${sessionNodes.length} · 边 ${graph.links.length}`)),
				),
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
		 * @returns `{ labels, soft, boxes }`：路径 → `{ lines, anchor, x, y }`（画布坐标）、
		 *   被迫压暗的路径集合，以及每个标签最终占用的矩形（用于核对不压节点、不互相重叠）。
		 */
		function planLabels(entries, scale, priorityOf) {
			const labels = new Map()
			const soft = new Set()
			const placed = new Map()
			if (entries.length === 0) return { labels, soft, boxes: placed }
			const candidates = []
			for (const entry of entries) {
				const lines = labelLines(entry.task?.title, scale)
				if (lines.length === 0) continue
				candidates.push({ entry, lines, priority: priorityOf?.(entry.task.path) ?? 3 })
			}
			candidates.sort((a, b) => a.priority - b.priority)
			// 其它节点的占位圆：标签压上去会挡住节点，所以先拿它做排除。
			const footprints = entries.map((entry) => ({
				path: entry.task?.path,
				x: entry.x,
				y: entry.y,
				radius: entry.radius * (0.7 + 0.3 * entry.opacity) + 4,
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
			/** 放在节点左右两侧：`rightward` 决定文字往哪边排，多行时整块垂直居中。 */
			const besideSpot = (entry, rightward, lineCount, width, height, radius) => {
				const edge = rightward ? entry.x + radius + 6 : entry.x - radius - 6
				const top = entry.y - height / 2
				return {
					anchor: rightward ? 'start' : 'end',
					x: edge,
					y: top + 9 + ((lineCount - 1) * 11) / 2,
					box: { x1: rightward ? edge : edge - width, x2: rightward ? edge + width : edge, y1: top, y2: top + height },
				}
			}
			/** 放在节点上方或下方，横向居中。 */
			const stackedSpot = (entry, below, lineCount, width, height, radius) => {
				const top = below ? entry.y + radius + 2 : entry.y - radius - 2 - height
				return {
					anchor: 'middle',
					x: entry.x,
					y: below ? top + 11 : top + 9 - (lineCount - 1) * 11,
					box: { x1: entry.x - width / 2, x2: entry.x + width / 2, y1: top, y2: top + height },
				}
			}
			for (const { entry, lines } of candidates) {
				const path = entry.task.path
				const radius = entry.radius * (0.7 + 0.3 * entry.opacity)
				const width = Math.max(...lines.map((line) => line.length)) * 10 + 8
				const height = lines.length * 11 + 2
				// 朝外：先顺着离中心更远的那个轴放，另一个方向作为备选。
				const rightward = entry.x >= centre.x
				const below = entry.y >= centre.y
				const beside = () => besideSpot(entry, rightward, lines.length, width, height, radius)
				const stacked = () => stackedSpot(entry, below, lines.length, width, height, radius)
				const horizontalFirst = Math.abs(entry.x - centre.x) >= Math.abs(entry.y - centre.y)
				const spots = horizontalFirst ? [beside(), stacked()] : [stacked(), beside()]
				// 先找不压节点的位置；这个位置又和别的标签撞了就干脆不画。
				const free = spots.find((spot) => !coversNode(spot.box, path))
				if (free === undefined) {
					// 两个方向都躲不开节点：保留标签但压暗，仍然不许压到已放好的标签。
					const fallback = spots.find((spot) => !overlapsLabel(spot.box))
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
			const { tasks, statuses, selectedPath, onOpen, onMove, movingPath } = props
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
							items.map((task) => h('div', {
								key: task.path,
								className: 'tng-card',
								'data-selected': task.path === selectedPath,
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
							)),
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

		/** 右侧详情栏：任务正文 + 关联会话。 */
		function TaskDetail(props) {
			const { taskPath, sessions, archivedIds, workspaces, vaultPath, version, onClose } = props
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
				return {
					id,
					title: summary?.displayTitle ?? summary?.title ?? id,
					cwd: summary?.cwd ?? '',
					archived,
					deleted: summary === undefined && !archived,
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
						: h('a', {
							className: 'tng-btn',
							href: obsidianHref,
							title: '在 Obsidian 中打开原文件',
						}, '在 Obsidian 打开'),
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

		/** 会话视图：显示绑定到当前会话的任务，并可交给 DSH 原生预览打开文件。 */
		function TaskView(props) {
			const sessionId = props.sessionId
			const [state, setState] = useState({ phase: 'loading', tasks: [], vaultPath: '', error: '' })
			const [task, setTask] = useState(undefined)
			const [toast, setToast] = useState('')
			const [activePath, setActivePath] = useState('')
			const cwd = typeof props.useSessions === 'function'
				? props.useSessions((snapshot) => snapshot.byId?.[sessionId]?.cwd)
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

			useEffect(() => {
				if (activePath === '') {
					setTask(undefined)
					return undefined
				}
				let cancelled = false
				void (async () => {
					try {
						const detail = await apiGet(`/task?path=${encodeURIComponent(activePath)}`)
						if (!cancelled) setTask(detail?.task)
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

			const relative = nativeRelativePath(cwd, state.vaultPath, task.path)
			const obsidianHref = obsidianUri(state.vaultPath, task.path ?? activePath)
			const projects = projectsOf(task)
			const dependencies = blockedByOf(task)

			return h('div', { className: 'tng-page' },
				h('div', { className: 'tng-bar' },
					h('span', { className: 'tng-bar-title' }, '关联任务'),
					obsidianHref === undefined
						? null
						: h('a', {
							className: 'tng-btn',
							href: obsidianHref,
							title: '在 Obsidian 中打开原文件',
						}, '在 Obsidian 打开'),
					h('button', {
						type: 'button',
						className: 'tng-btn',
						disabled: relative === undefined,
						title: relative === undefined
							? '这个会话的工作目录不包含 Obsidian 库，原生预览无法定位该文件；从任务开的会话默认以库为工作目录'
							: '在右侧栏用 DSH 原生文件预览打开任务 md',
						onClick: () => { if (relative !== undefined) props.openNative(relative) },
					}, '原生预览'),
					h('button', { type: 'button', className: 'tng-btn', onClick: () => props.openGraph() }, 'Task Graph'),
				),
				toast === '' ? null : h('div', { className: 'tng-toast', role: 'status' }, toast),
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
			const { showDone, setShowDone, showDeps, setShowDeps, showProjects, setShowProjects, showLegend, setShowLegend, spacing, changeSpacing, forkLog, onClose } = props
			return h('div', { className: 'tng-pane' },
				h('div', { className: 'tng-pane-head' },
					h('span', { className: 'tng-pane-title' }, '显示设置'),
					h('button', { type: 'button', className: 'tng-icon-btn', title: '关闭', onClick: onClose }, '×'),
				),
				h('div', { className: 'tng-detail' },
					h('div', { className: 'tng-section' },
						h('div', { className: 'tng-section-title' }, '筛选'),
						h('label', { className: 'tng-row' },
							h('input', { type: 'checkbox', checked: showDone, onChange: (event) => setShowDone(event.target.checked) }), '含已完成',
						),
						h('label', { className: 'tng-row' },
							h('input', { type: 'checkbox', checked: showDeps, onChange: (event) => setShowDeps(event.target.checked) }), '依赖',
						),
						h('label', { className: 'tng-row' },
							h('input', { type: 'checkbox', checked: showProjects, onChange: (event) => setShowProjects(event.target.checked) }), '项目',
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
			const [tab, setTab] = useState('graph')
			const [query, setQuery] = useState('')
			const [showDone, setShowDone] = useState(false)
			const [showDeps, setShowDeps] = useState(true)
			const [showProjects, setShowProjects] = useState(true)
			const [showLegend, setShowLegend] = useState(readShowLegend)
			const [fitSignal, setFitSignal] = useState(0)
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
			const filtered = useMemo(() => (data?.tasks ?? []).filter((task) => {
				if (task.archived === true) return false
				if (!showDone) {
					const status = statuses.find((entry) => entry.value === task.status || entry.id === task.status)
					if (status?.isCompleted === true) return false
				}
				if (query.trim() !== '') {
					const needle = query.trim().toLowerCase()
					if (!String(task.title ?? '').toLowerCase().includes(needle)) return false
				}
				return true
			}), [data, showDone, query, statuses])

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
				writeShowLegend(value)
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
								tasks: filtered, statuses, index, selectedPath,
								onSelect: openTask, showDeps, showProjects, showLegend, fitSignal, spacing,
								sessions, sessionStatus: statusTable, archivedIds,
								onOpenSession: props.openSession,
							})
							: h(KanbanView, {
								tasks: filtered, statuses, selectedPath, onOpen: openTask, onMove: moveTask, movingPath,
							}),
					),
					settingsOpen
						? h(GraphSettings, {
							showDone, setShowDone,
							showDeps, setShowDeps,
							showProjects, setShowProjects,
							showLegend, setShowLegend: changeShowLegend,
							spacing, changeSpacing, forkLog,
							onClose: () => setSettingsOpen(false),
						})
						: h(TaskDetail, {
							taskPath: selectedPath,
							sessions,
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
					openGraph: () => { ctx.layout.selectPanel(PANEL_ID) },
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
				TaskView, nativeRelativePath, fileAddress, partitionSessions, resolveFocus, pushAway, stepSessions,
				trimmedSegment, pushOffSegment, stripDatePrefix, spacingOf, statusTier, planLabels, fittedSpacing, obsidianUri, GraphSettings, fitViewTransform,
			},
		}
	},
})
