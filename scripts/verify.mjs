/**
 * 端到端验证（不依赖浏览器）：
 * 1) Host 半部：用假 ctx 捕获路由，真实调用 TaskNotes，覆盖 state/create/status/task/bind。
 * 2) Client 半部：把 client.js 装进假 window，用 react-dom/server 渲染组件，确认不抛错。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')
const harnessRequire = createRequire('D:/repository/code/personal/deepseek-harness/packages/client/ui-primitives/package.json')
const TOKEN = process.env.TN_TOKEN

let failures = 0
const check = (label, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : ` -- ${detail}`}`)
	if (!ok) failures += 1
}

/* ---------------- Host half ---------------- */

const routes = new Map()
/** 监听器捕获 + 可替换的“live agent 会话”，用于分支继承测试。 */
const listeners = new Map()
const provided = new Map()
const agentSessions = { parent: undefined }
/** startTaskSession 用的假宿主能力：建会话请求与各会话收到的消息。 */
const createdSessionRequests = []
const dispatchSessions = new Map()
/** 仅供权限配置测试读取的会话对象表。 */
const sessionRegistry = new Map()
/** permissionPresets.set 的调用记录。 */
const permissionPresetSets = []
/** 工具注册捕获。 */
const tools = new Map()
const fakeTools = {
	register(definition) {
		tools.set(definition.name, definition)
		return () => { tools.delete(definition.name) }
	},
}
/** 假工作区注册表。 */
const workspaces = [
	{ id: 'ws-vault', path: 'D:\\Document\\Obsidian' },
	{ id: 'ws-other', path: 'D:\\repo\\demo' },
]

const mockCtx = {
	reflect: {
		provide(serviceName, value) {
			provided.set(serviceName, value)
			return () => { provided.delete(serviceName) }
		},
	},
	get(name) {
		if (name === 'credentials') return {
			readRecord: async () => undefined,
			modifyRecord: async () => ({ kind: 'grant', payload: {} }),
		}
		if (name === 'agents') {
			return {
				list: () => (agentSessions.parent === undefined ? [] : [{ session: agentSessions.parent }]),
				get: (sessionId) => dispatchSessions.get(sessionId)?.agent,
			}
		}
		if (name === 'sessions') {
			return {
				get: (sessionId) => sessionRegistry.get(sessionId),
			}
		}
		if (name === 'permissionPresets') {
			return {
				resolve(preset) {
					if (preset !== 'workspace-write' && preset !== 'danger-full-access') {
						throw new Error(`unknown preset "${preset}"`)
					}
					return { sandbox: preset === 'danger-full-access' ? 'danger-full-access' : 'workspace-write' }
				},
				set(session, preset) {
					permissionPresetSets.push({ sessionId: session?.id, preset })
				},
			}
		}
		if (name === 'sessionController') {
			return {
				async create(request) {
					createdSessionRequests.push(request)
					const sessionId = `session-svc-${createdSessionRequests.length}`
					const sent = []
					const session = { id: sessionId }
					dispatchSessions.set(sessionId, {
						sent,
						agent: { session, send(message) { sent.push(message) } },
					})
					sessionRegistry.set(sessionId, session)
					return { sessionId }
				},
			}
		}
		if (name === 'tools') {
			return fakeTools
		}
		if (name === 'workspaceRegistry') {
			return {
				list: () => workspaces,
				get: (id) => workspaces.find((workspace) => workspace.id === id),
			}
		}
		return undefined
	},
	on(event, handler) {
		listeners.set(event, handler)
		return () => { listeners.delete(event) }
	},
	effect(fn) {
		fn()
		return { dispose: async () => {} }
	},
	inject(deps, callback) {
		if (Array.isArray(deps) && deps.includes('tools')) callback({ ...mockCtx, tools: fakeTools })
		return { dispose: async () => {} }
	},
	connection: {
		fetch: {
			register(route) {
				const key = `${route.path} ${route.methods.join(',')}`
				if (routes.has(key)) throw new Error(`duplicate route ${key}`)
				routes.set(key, route)
				return () => { routes.delete(key) }
			},
		},
	},
}

const host = await import(pathToFileURL(path.join(pluginDir, 'index.js')).href)
host.apply(mockCtx, { baseUrl: 'http://127.0.0.1:8080', token: TOKEN })

check('routes registered', routes.size === 10, `${routes.size} routes`)

const settle = (ms = 220) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * 轮询任务上的绑定，直到出现目标会话或超时。
 * @param taskPath - 任务路径。
 * @param sessionId - 期望出现的会话 id。
 * @param timeoutMs - 超时。
 * @returns 最近一次读到的会话 id 列表。
 */
/**
 * 轮询任务详情，直到 TaskNotes 真的写盘可读（新建后立刻读可能 404）。
 * @param taskPath - 任务路径。
 * @param timeoutMs - 超时。
 * @returns 是否读到。
 */
const waitForTask = async (taskPath, timeoutMs = 5000) => {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		const read = await callRoute('/api/tasknotes-graph/task GET', {
			url: `http://local/api/tasknotes-graph/task?path=${encodeURIComponent(taskPath)}`,
		})
		if (read.payload.ok === true) return true
		await settle(150)
	}
	return false
}

const waitForBinding = async (taskPath, sessionId, timeoutMs = 4000) => {
	const deadline = Date.now() + timeoutMs
	let sessions = []
	while (Date.now() < deadline) {
		const after = await callRoute('/api/tasknotes-graph/task GET', {
			url: `http://local/api/tasknotes-graph/task?path=${encodeURIComponent(taskPath)}`,
		})
		sessions = after.payload.value?.sessions ?? []
		if (sessions.includes(sessionId)) return sessions
		await settle(200)
	}
	return sessions
}

const callRoute = async (routeKey, { url, body } = {}) => {
	const route = routes.get(routeKey)
	if (route === undefined) throw new Error(`missing route ${routeKey}`)
	const request = new Request(url ?? `http://local${routeKey.split(' ')[0]}`, body === undefined ? { method: 'GET' } : {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})
	const response = await route.fetch(request)
	const payload = await response.json()
	return { status: response.status, payload }
}

const state = await callRoute('/api/tasknotes-graph/state GET')
check('state ok', state.payload.ok === true, JSON.stringify(state.payload).slice(0, 120))
const tasks = state.payload.value?.tasks ?? []
check('state has tasks', tasks.length > 0, `${tasks.length} tasks`)
check('state has statuses', (state.payload.value?.statuses ?? []).length > 0)
check('state reports session field', typeof state.payload.value?.sessionFieldConfigured === 'boolean',
	`sessionFieldConfigured=${state.payload.value?.sessionFieldConfigured}`)
check('state has vault path', String(state.payload.value?.vaultPath ?? '') !== '', state.payload.value?.vaultPath)

const version = await callRoute('/api/tasknotes-graph/version GET')
check('version ok', version.payload.ok === true && typeof version.payload.value?.revision === 'number', JSON.stringify(version.payload))
check('file watcher active', version.payload.value?.watching === true, JSON.stringify(version.payload.value))

const sample = tasks[0]
const detail = await callRoute('/api/tasknotes-graph/task GET', { url: `http://local/api/tasknotes-graph/task?path=${encodeURIComponent(sample.path)}` })
check('task detail ok', detail.payload.ok === true && detail.payload.value?.task?.path === sample.path)
check('task detail has body field', 'details' in (detail.payload.value?.task ?? {}), `details=${typeof detail.payload.value?.task?.details}`)

const created = await callRoute('/api/tasknotes-graph/create POST', { body: { title: `__tng_verify_${Date.now()}`, status: 'open' } })
check('create ok', created.payload.ok === true, created.payload.value?.task?.title)
const createdPath = created.payload.value?.task?.path

// 文件监听：新建任务写盘后，版本号必须推进（客户端据此自动刷新）。
// fs.watch 有延迟，轮询到推进为止（最多 6 秒）。
let versionAfter = await callRoute('/api/tasknotes-graph/version GET')
for (let attempt = 0; attempt < 12 && !(versionAfter.payload.value?.revision > version.payload.value?.revision); attempt += 1) {
	await settle(500)
	versionAfter = await callRoute('/api/tasknotes-graph/version GET')
}
check('watcher bumped revision', versionAfter.payload.value?.revision > version.payload.value?.revision,
	`${version.payload.value?.revision} -> ${versionAfter.payload.value?.revision}`)

if (createdPath !== undefined) {
	const moved = await callRoute('/api/tasknotes-graph/status POST', { body: { path: createdPath, status: 'in-progress' } })
	check('status update ok', moved.payload.ok === true && moved.payload.value?.task?.status === 'in-progress', moved.payload.value?.task?.status)

	const bound = await callRoute('/api/tasknotes-graph/bind POST', { body: { path: createdPath, sessionId: 'verify-session-1' } })
	if (state.payload.value?.sessionFieldConfigured === true) {
		check('bind ok', bound.payload.ok === true && (bound.payload.value?.sessions ?? []).includes('verify-session-1'), JSON.stringify(bound.payload))
		const lookup = await callRoute('/api/tasknotes-graph/bound-task GET', {
			url: 'http://local/api/tasknotes-graph/bound-task?sessionId=verify-session-1',
		})
		check('bound-task reverse lookup', lookup.payload.ok === true
			&& (lookup.payload.value?.tasks ?? []).some((task) => task.path === createdPath)
			&& String(lookup.payload.value?.vaultPath ?? '') !== '',
		`${(lookup.payload.value?.tasks ?? []).length} task(s)`)
		const unbound = await callRoute('/api/tasknotes-graph/bind POST', { body: { path: createdPath, sessionId: 'verify-session-1', remove: true } })
		check('unbind ok', unbound.payload.ok === true && !(unbound.payload.value?.sessions ?? []).includes('verify-session-1'), JSON.stringify(unbound.payload))
	} else {
		check('bind reports missing user field', bound.payload.ok === false && bound.payload.error === 'session-field-missing', JSON.stringify(bound.payload))
	}

	const removed = await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(createdPath)}`, {
		method: 'DELETE',
		headers: { Authorization: `Bearer ${TOKEN}` },
	})
	check('cleanup probe task', removed.ok, String(removed.status))
}

// 分支继承 A：历史里带着「开新会话」写下的文件路径时，不依赖父会话直接补绑。
if (listeners.has('session/created') && state.payload.value?.sessionFieldConfigured === true) {
	const probe = await callRoute('/api/tasknotes-graph/create POST', {
		body: { title: `__tng_fork_hist_${Date.now()}`, status: 'open' },
	})
	const probePath = probe.payload.value?.task?.path
	if (probePath !== undefined) {
		try {
			await waitForTask(probePath)
			const vaultPath = String(state.payload.value?.vaultPath ?? '')
			const historyEvents = [
				{
					seq: 0,
					time: 1,
					type: 'user/message',
					data: {
						text: [
							'我在 DSH 里接手一个 TaskNotes 任务，请把下面的任务内容作为本次会话的上下文。',
							`文件：${vaultPath}\\${String(probePath).replace(/\//g, '\\')}`,
							'--- 任务笔记正文 ---',
						],
					},
				},
				// 更新的一处指向已删除任务：应被跳过，而不是让整次继承失败。
				{
					seq: 1,
					time: 2,
					type: 'user/message',
					data: { text: [`文件：${vaultPath}\\raw\\tasks\\__tng_missing_${Date.now()}.md`, '--- 任务笔记正文 ---'] },
				},
				{ seq: 2, time: 3, type: 'session/title', data: { title: '历史路径分支', messageSeqs: [0] } },
			]
			const child = {
				id: 'fork-child-history',
				header: { isSeeded: true },
				inheritedEventCount: 3,
				snapshotEvents: () => [...historyEvents, { seq: 3, time: 4, type: 'session/end-seed', data: { inherited: true } }],
			}
			listeners.get('session/created')(child)
			const sessions = await waitForBinding(probePath, 'fork-child-history')
			check('fork inherits task from inherited prompt path', sessions.includes('fork-child-history'), JSON.stringify(sessions))
		} finally {
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
		}
	}
}

// 分支继承 B：没有历史路径时，退回「父会话反查」。
if (listeners.has('session/created') && state.payload.value?.sessionFieldConfigured === true) {
	const probe = await callRoute('/api/tasknotes-graph/create POST', {
		body: { title: `__tng_fork_${Date.now()}`, status: 'open' },
	})
	const probePath = probe.payload.value?.task?.path
	if (probePath !== undefined) {
		try {
			await waitForTask(probePath)
			await callRoute('/api/tasknotes-graph/bind POST', { body: { path: probePath, sessionId: 'fork-parent-session' } })
			await settle()
			const parentEvents = [
				{ seq: 0, time: 1, type: 'user/message', data: { text: 'hi' } },
				{ seq: 1, time: 2, type: 'session/title', data: { title: '分支测试', messageSeqs: [0] } },
			]
			const childEvents = [...parentEvents, { seq: 2, time: 3, type: 'session/end-seed', data: { inherited: true } }]
			agentSessions.parent = { id: 'fork-parent-session', snapshotEvents: () => parentEvents }
			const child = {
				id: 'fork-child-session',
				header: { isSeeded: true },
				inheritedEventCount: 2,
				snapshotEvents: () => childEvents,
			}
			listeners.get('session/created')(child)
			const sessions = await waitForBinding(probePath, 'fork-child-session')
			const reverse = await callRoute('/api/tasknotes-graph/bound-task GET', {
				url: 'http://local/api/tasknotes-graph/bound-task?sessionId=fork-child-session',
			})
			const back = (reverse.payload.value?.tasks ?? []).map((task) => task.path)
			const log = await callRoute('/api/tasknotes-graph/fork-log GET', { url: 'http://local/api/tasknotes-graph/fork-log' })
			const stages = (log.payload.value?.entries ?? []).slice(0, 6).map((entry) => `${entry.stage}:${entry.detail ?? ''}`).join(' | ')
			check('fork child inherits parent task binding',
				sessions.includes('fork-parent-session') && sessions.includes('fork-child-session'),
				`${JSON.stringify(sessions)} reverse=${JSON.stringify(back)} probe=${probePath} :: ${stages}`)
		} finally {
			agentSessions.parent = undefined
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
		}
	}
}

// 自动注入：agent/pre-step 第 1 步把绑定任务的正文追加成一条用户消息，内容不变时跳过。
if (listeners.has('agent/pre-step') && state.payload.value?.sessionFieldConfigured === true) {
	const probe = await callRoute('/api/tasknotes-graph/create POST', {
		body: { title: `__tng_inject_${Date.now()}`, status: 'open' },
	})
	const probePath = probe.payload.value?.task?.path
	if (probePath !== undefined) {
		try {
			await waitForTask(probePath)
			// 先写正文（POST /tasks 不保证接受 details），再绑定，保证首轮就能看到正文。
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
				body: JSON.stringify({ details: 'BODY-TOKEN-注入测试' }),
			})
			await callRoute('/api/tasknotes-graph/bind POST', { body: { path: probePath, sessionId: 'inject-session-1' } })
			const payload = {
				agent: { session: { id: 'inject-session-1' } },
				turn: 1,
				step: 1,
				signal: { aborted: false },
			}
			const run = async () => listeners.get('agent/pre-step')(payload, async () => ({ kind: 'enter', messages: [] }))
			const first = await run()
			const injected = (first?.messages ?? [])[0]
			const text = injected?.content?.[0]?.text ?? ''
			check('auto-injects task context on first step',
				injected !== undefined && text.includes('BODY-TOKEN-注入测试') && text.includes('__tng_inject_'),
				`${(first?.messages ?? []).length} message(s), ${text.length} chars`)
			const second = await run()
			check('skips injection when content unchanged', (second?.messages ?? []).length === 0,
				`${(second?.messages ?? []).length} message(s)`)
			// 正文变化后应重新注入。
			const detail = await callRoute('/api/tasknotes-graph/task GET', {
				url: `http://local/api/tasknotes-graph/task?path=${encodeURIComponent(probePath)}`,
			})
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
				body: JSON.stringify({ details: `${detail.payload.value?.task?.details ?? ''}\nCHANGED-TOKEN` }),
			})
			// TaskNotes 落盘是异步的：内容没到之前会走“内容未变”分支，这里轮询到注入发生为止。
			let third = await run()
			for (let attempt = 0; attempt < 10 && (third?.messages ?? []).length === 0; attempt += 1) {
				await settle(250)
				third = await run()
			}
			check('re-injects after task content changes',
				((third?.messages ?? [])[0]?.content?.[0]?.text ?? '').includes('CHANGED-TOKEN'),
				`${(third?.messages ?? []).length} message(s)`)
			// 非第 1 步不注入。
			const later = await listeners.get('agent/pre-step')({ ...payload, step: 2 }, async () => ({ kind: 'enter', messages: [] }))
			check('does not inject on later steps', (later?.messages ?? []).length === 0)

			// 首条消息里已经带着任务内容（「开新会话」直接发送的场景）时不重复注入。
			await callRoute('/api/tasknotes-graph/bind POST', { body: { path: probePath, sessionId: 'inject-session-2' } })
			await settle()
			const already = await listeners.get('agent/pre-step')({
				agent: {
					session: {
						id: 'inject-session-2',
						snapshotEvents: () => [{
							type: 'user/message',
							data: { content: [{ type: 'text', text: `我在 DSH 里接手一个 TaskNotes 任务。\n文件：${probePath}\nCHANGED-TOKEN` }] },
						}],
					},
				},
				turn: 1,
				step: 1,
				signal: { aborted: false },
			}, async () => ({ kind: 'enter', messages: [] }))
			check('skips injection when the prompt already carries the task', (already?.messages ?? []).length === 0,
				`${(already?.messages ?? []).length} message(s)`)
		} finally {
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
		}
	}
}

// 能力接缝：对外提供 tasknotes 服务（读取 / 绑定 / 改状态 / 渲染派发稿）。
if (provided.has('tasknotes') && state.payload.value?.sessionFieldConfigured === true) {
	const service = provided.get('tasknotes')
	const probe = await callRoute('/api/tasknotes-graph/create POST', {
		body: { title: `__tng_service_${Date.now()}`, status: 'open' },
	})
	const probePath = probe.payload.value?.task?.path
	if (probePath !== undefined) {
		try {
			await waitForTask(probePath)
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
				body: JSON.stringify({ details: 'SERVICE-BODY-TOKEN' }),
			})
			await settle()
			const detail = await service.getTask(probePath)
			check('service exposes the task', detail?.path === probePath, String(detail?.path))
			const brief = await service.renderBrief(probePath)
			check('service renders a dispatch brief',
				brief.includes('SERVICE-BODY-TOKEN') && brief.includes('## 任务：'), brief.slice(0, 40))
			const bound = await service.bindSession(probePath, 'service-session-1')
			check('service binds a session', Array.isArray(bound) && bound.includes('service-session-1'), JSON.stringify(bound))
			const listed = await service.listTasksForSession('service-session-1')
			check('service reverse-looks-up bound tasks',
				Array.isArray(listed) && listed.some((task) => task.path === probePath), `${listed.length} task(s)`)
			const updated = await service.setStatus(probePath, 'done')
			check('service writes the task status', updated?.status === 'done', String(updated?.status))

			// Task Graph 自己负责启动执行会话：建会话 → 绑定 → 投递任务稿。
			await service.setStatus(probePath, 'open')
			await settle()
			const started = await service.startTaskSession(probePath, { workspaceId: 'ws-test' })
			const startedSession = started?.sessionId
			const startedSent = dispatchSessions.get(startedSession)?.sent ?? []
			check('service starts an execution session',
				typeof startedSession === 'string' && createdSessionRequests.at(-1)?.workspaceId === 'ws-test',
				JSON.stringify(createdSessionRequests.at(-1)))
			check('service sends the brief into that session',
				(startedSent[0]?.content?.[0]?.text ?? '').includes('SERVICE-BODY-TOKEN'),
				(startedSent[0]?.content?.[0]?.text ?? '').slice(0, 24))
			check('service returns the task title', String(started?.title ?? '').startsWith('__tng_service_'), String(started?.title))
			const boundAgain = await service.listTasksForSession(startedSession)
			check('service binds the started session to the task',
				boundAgain.some((task) => task.path === probePath), `${boundAgain.length} task(s)`)

			// 执行会话结束 → 由 Task Graph 回写任务状态（写盘有延迟，轮询到变更为止）。
			listeners.get('session/event')({ id: startedSession }, { type: 'turn/end', turn: 1, reason: { kind: 'completed' } })
			let finished = await service.getTask(probePath)
			for (let attempt = 0; attempt < 12 && finished?.status !== 'done'; attempt += 1) {
				await settle(300)
				finished = await service.getTask(probePath)
			}
			check('service writes the status after the dispatched run', finished?.status === 'done', String(finished?.status))

			const foundTasks = await service.findTasks({ query: '__tng_service_', limit: 10 })
			check('service findTasks searches task titles',
				Array.isArray(foundTasks) && foundTasks.some((task) => task.path === probePath),
				`${foundTasks?.length} task(s)`)
			const createdByService = await service.createTask({
				title: `__tng_service_new_${Date.now()}`,
				status: 'open',
				details: 'SERVICE-NEW-BODY',
			})
			check('service createTask creates a task',
				typeof createdByService?.path === 'string' && createdByService.path.endsWith('.md'),
				String(createdByService?.path))
			if (typeof createdByService?.path === 'string') {
				try {
					await waitForTask(createdByService.path)
					const before = dispatchSessions.get(startedSession)?.sent.length ?? 0
					const again = await service.resolveTaskSession(probePath, {
						preferSessionId: startedSession,
						deliverBrief: false,
					})
					check('service resolveTaskSession reuses the preferred session without sending a brief',
						again?.sessionId === startedSession && again?.reused === true
							&& (dispatchSessions.get(startedSession)?.sent.length ?? -1) === before,
						`${startedSession} -> ${again?.sessionId}`)
					const fresh = await service.resolveTaskSession(probePath, { fresh: true })
					check('service resolveTaskSession creates a fresh bound session without a brief',
						typeof fresh?.sessionId === 'string' && fresh.sessionId !== startedSession
							&& fresh.created === true
							&& (dispatchSessions.get(fresh.sessionId)?.sent.length ?? -1) === 0,
						`${startedSession} -> ${fresh?.sessionId}`)
					check('resolveTaskSession left the reused session untouched',
						(dispatchSessions.get(startedSession)?.sent.length ?? -1) === before)
					const normalId = 'normal-session-verify'
					const normalSent = []
					dispatchSessions.set(normalId, {
						sent: normalSent,
						agent: { session: { id: normalId }, send(message) { normalSent.push(message) } },
					})
					const boundExisting = await service.resolveTaskSession(probePath, { bindSessionId: normalId })
					const boundTasks = await service.listTasksForSession(normalId)
					check('service resolveTaskSession can bind an existing normal session',
						boundExisting?.sessionId === normalId && boundExisting?.reused === true
							&& boundTasks.some((task) => task.path === probePath),
						`${normalId} / ${boundTasks.length} task(s)`)
				} finally {
					await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(createdByService.path)}`, {
						method: 'DELETE',
						headers: { Authorization: `Bearer ${TOKEN}` },
					})
				}
			}
		} finally {
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
		}
	}
}

// 给模型用的两个工具：建任务（含子任务）与给任务开会话。
if (tools.has('create_task') && tools.has('open_task_session')) {
	const createResult = JSON.parse(await tools.get('create_task').execute({
		title: `__tng_tool_parent_${Date.now()}`,
		status: 'open',
		details: '父任务正文',
	}))
	const parentPath = createResult?.path
	if (parentPath !== undefined) {
		const child = JSON.parse(await tools.get('create_task').execute({
			title: `__tng_tool_child_${Date.now()}`,
			status: 'open',
			parentTaskPath: parentPath,
		}))
		check('create_task returns the new task path', typeof child?.path === 'string' && child.path.endsWith('.md'), String(child?.path))
		check('create_task links the parent task',
			Array.isArray(child?.projects) && child.projects.some((link) => String(link).includes(parentPath.replace(/\.md$/i, ''))),
			JSON.stringify(child?.projects))

		const opened = JSON.parse(await tools.get('open_task_session').execute({
			taskPath: child.path,
			workspaceId: 'ws-vault',
		}))
		const sent = dispatchSessions.get(opened?.sessionId)?.sent ?? []
		check('open_task_session starts a bound session',
			typeof opened?.sessionId === 'string' && createdSessionRequests.at(-1)?.workspaceId === 'ws-vault',
			String(opened?.sessionId))
		check('open_task_session reports the resolved workspace',
			opened?.workspaceId === 'ws-vault' && opened?.workspacePath === 'D:\\Document\\Obsidian',
			`${opened?.workspaceId} / ${opened?.workspacePath}`)
		check('open_task_session sends the brief',
			(sent[0]?.content?.[0]?.text ?? '').includes('## 任务：'), (sent[0]?.content?.[0]?.text ?? '').slice(0, 24))

		const listed = JSON.parse(await tools.get('list_workspaces').execute({}))
		check('list_workspaces flags the vault workspace',
			Array.isArray(listed) && listed.some((item) => item.workspaceId === 'ws-vault' && item.vault === true)
				&& listed.some((item) => item.workspaceId === 'ws-other' && item.vault === false),
			JSON.stringify(listed))

		const selfBind = JSON.parse(await tools.get('bind_current_session').execute(
			{ taskPath: child.path },
			{ agent: { session: { id: 'self-bind-session' } } },
		))
		check('bind_current_session binds the calling session',
			Array.isArray(selfBind?.sessions) && selfBind.sessions.includes('self-bind-session'),
			JSON.stringify(selfBind?.sessions))
		check('bind_current_session reports the task path', selfBind?.taskPath === child.path, String(selfBind?.taskPath))

		for (const path of [child.path, parentPath]) {
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(path)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
		}
	}
} else {
	check('task tools registered', false, [...tools.keys()].join(','))
}

// 配置按**路径**指定工作区：能对上已注册工作区就挂过去，对不上就当工作目录。
if (typeof host.apply === 'function') {
	const pathServices = new Map()
	const pathCtx = {
		logger: { warn: () => {} },
		effect(fn) { fn(); return { dispose: async () => {} } },
		on() { return () => {} },
		inject(deps, callback) {
			if (Array.isArray(deps) && deps.includes('tools')) callback({ tools: fakeTools, get: mockCtx.get, effect: this.effect })
			return { dispose: async () => {} }
		},
		connection: { fetch: { register() { return () => {} } } },
		reflect: { provide(name, value) { pathServices.set(name, value); return () => {} } },
		get(name) { return mockCtx.get(name) },
	}
	host.apply(pathCtx, {
		baseUrl: 'http://127.0.0.1:8080',
		token: TOKEN,
		dispatchWorkspacePath: 'D:\\Document\\Obsidian',
	})
	const pathService = pathServices.get('tasknotes')
	const probe = await callRoute('/api/tasknotes-graph/create POST', {
		body: { title: `__tng_pathcfg_${Date.now()}`, status: 'open' },
	})
	const probePath = probe.payload.value?.task?.path
	if (probePath !== undefined && pathService !== undefined) {
		try {
			await waitForTask(probePath)
			const byPath = await pathService.startTaskSession(probePath, {})
			check('config path resolves to the registered workspace',
				byPath?.workspaceId === 'ws-vault' && byPath?.workspacePath === 'D:\\Document\\Obsidian',
				`${byPath?.workspaceId} / ${byPath?.workspacePath}`)

			pathServices.clear()
			host.apply({
				...pathCtx,
				reflect: { provide(name, value) { pathServices.set(name, value); return () => {} } },
			}, {
				baseUrl: 'http://127.0.0.1:8080',
				token: TOKEN,
				dispatchWorkspacePath: 'D:\\not-registered\\demo',
			})
			const cwdService = pathServices.get('tasknotes')
			const byCwd = await cwdService.startTaskSession(probePath, {})
			check('config path without a workspace falls back to cwd',
				byCwd?.workspaceId === '' && byCwd?.cwd === 'D:\\not-registered\\demo',
				`${byCwd?.workspaceId} / ${byCwd?.cwd}`)
		} finally {
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
		}
	}
}

// 派发任务稿的开场白可配置，支持 {{title}} / {{path}} 占位。
if (typeof host.apply === 'function') {
	const introServices = new Map()
	const introCtx = {
		logger: { warn: () => {} },
		effect(fn) { fn(); return { dispose: async () => {} } },
		on() { return () => {} },
		inject(deps, callback) {
			if (Array.isArray(deps) && deps.includes('tools')) callback({ tools: fakeTools, get: mockCtx.get, effect: this.effect })
			return { dispose: async () => {} }
		},
		connection: { fetch: { register() { return () => {} } } },
		reflect: { provide(name, value) { introServices.set(name, value); return () => {} } },
		get(name) { return mockCtx.get(name) },
	}
	host.apply(introCtx, {
		baseUrl: 'http://127.0.0.1:8080',
		token: TOKEN,
		dispatchBriefIntro: '任务「{{title}}」交给你：先给方案再动手。',
	})
	const introService = introServices.get('tasknotes')
	const probe = await callRoute('/api/tasknotes-graph/create POST', {
		body: { title: `__tng_intro_${Date.now()}`, status: 'open', details: 'INTRO-BODY' },
	})
	const probePath = probe.payload.value?.task?.path
	if (probePath !== undefined && introService !== undefined) {
		try {
			await waitForTask(probePath)
			const brief = await introService.renderBrief(probePath)
			check('brief intro is configurable',
				brief.startsWith('任务「__tng_intro_') && brief.includes('先给方案再动手'), brief.split('\n')[0])
			check('brief intro expands the path placeholder', brief.includes('先给方案再动手') && !brief.includes('{{'), 'no leftover placeholders')
		} finally {
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
		}
	}
}

// 新增会话默认权限：配置作用于服务新建会话和界面“开新会话”的 bind 请求。
if (typeof host.apply === 'function') {
	const permissionServices = new Map()
	const permissionRoutes = new Map()
	const permissionCtx = {
		logger: { warn: () => {} },
		effect(fn) { fn(); return { dispose: async () => {} } },
		on() { return () => {} },
		inject(deps, callback) {
			if (Array.isArray(deps) && deps.includes('tools')) callback({ tools: fakeTools, get: mockCtx.get, effect: this.effect })
			return { dispose: async () => {} }
		},
		connection: {
			fetch: {
				register(route) {
					const key = `${route.path} ${route.methods.join(',')}`
					permissionRoutes.set(key, route)
					return () => { permissionRoutes.delete(key) }
				},
			},
		},
		reflect: { provide(name, value) { permissionServices.set(name, value); return () => {} } },
		get(name) { return mockCtx.get(name) },
	}
	host.apply(permissionCtx, {
		baseUrl: 'http://127.0.0.1:8080',
		token: TOKEN,
		newSessionPermission: 'danger-full-access',
	})
	const permissionService = permissionServices.get('tasknotes')
	const probe = await callRoute('/api/tasknotes-graph/create POST', {
		body: { title: `__tng_permission_${Date.now()}`, status: 'open' },
	})
	const probePath = probe.payload.value?.task?.path
	if (probePath !== undefined && permissionService !== undefined) {
		try {
			await waitForTask(probePath)
			const started = await permissionService.startTaskSession(probePath, { workspaceId: 'ws-test' })
			const startSet = permissionPresetSets.at(-1)
			check('config newSessionPermission applies to a service-created session',
				typeof started?.sessionId === 'string' && startSet?.sessionId === started.sessionId
					&& startSet?.preset === 'danger-full-access',
				JSON.stringify({ sessionId: started?.sessionId, startSet }))
			const uiSession = { id: 'perm-ui-session' }
			sessionRegistry.set(uiSession.id, uiSession)
			const bindRoute = permissionRoutes.get('/api/tasknotes-graph/bind POST')
			const bind = async (body) => {
				const response = await bindRoute.fetch(new Request('http://local/api/tasknotes-graph/bind', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body),
				}))
				return response.json()
			}
			const beforeUi = permissionPresetSets.length
			const uiPayload = await bind({ path: probePath, sessionId: uiSession.id, newSession: true })
			const uiSet = permissionPresetSets.at(-1)
			check('config newSessionPermission applies to a Task Graph new-session bind',
				uiPayload.ok === true && permissionPresetSets.length === beforeUi + 1
					&& uiSet?.sessionId === uiSession.id && uiSet?.preset === 'danger-full-access',
				JSON.stringify({ uiPayload, uiSet }))
			const beforeManual = permissionPresetSets.length
			const manualPayload = await bind({ path: probePath, sessionId: uiSession.id })
			check('manual bind of an existing session does not change permission',
				manualPayload.ok === true && permissionPresetSets.length === beforeManual,
				JSON.stringify({ manualPayload, sets: permissionPresetSets.length - beforeManual }))
			const badServices = new Map()
			const badCtx = {
				...permissionCtx,
				connection: { fetch: { register() { return () => {} } } },
				reflect: { provide(name, value) { badServices.set(name, value); return () => {} } },
			}
			host.apply(badCtx, {
				baseUrl: 'http://127.0.0.1:8080',
				token: TOKEN,
				newSessionPermission: 'not-a-preset',
			})
			const badService = badServices.get('tasknotes')
			let invalidPermissionError = ''
			try {
				await badService.startTaskSession(probePath, { workspaceId: 'ws-test' })
			} catch (error) {
				invalidPermissionError = String(error?.message ?? error)
			}
			check('invalid newSessionPermission fails before creating a session',
				invalidPermissionError.includes('unknown preset'), invalidPermissionError || 'no error raised')
		} finally {
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(probePath)}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
		}
	}
}

/* ---------------- Client half ---------------- */

const source = readFileSync(path.join(pluginDir, 'client.js'), 'utf8')
let registration
const fakeWindow = { __ModuleLoader__: { load: (entry) => { registration = entry } }, alert() {} }
const fakeDocument = {
	head: { appendChild() {}, removeChild() {} },
	getElementById: () => null,
	createElement: () => ({ style: {}, remove() {} }),
}
new Function('window', 'document', source)(fakeWindow, fakeDocument)
check('client registers module', registration?.id === 'dsh-tasknotes-graph', registration?.id)
check('client marks Task Graph-created sessions as new when binding',
	source.includes("apiPost('/bind', { path: task.path, sessionId, newSession: true })"),
	'bind call includes newSession flag')

const React = harnessRequire('react')
const { renderToStaticMarkup } = harnessRequire('react-dom/server')
const plugin = registration.factory((specifier) => {
	if (specifier === 'react') return React
	throw new Error(`unexpected module ${specifier}`)
})
check('client exports apply/inject', typeof plugin.apply === 'function' && Array.isArray(plugin.inject), plugin.inject?.join(','))

const internals = plugin.__internals ?? {}

if (typeof internals.GraphSettings === 'function') {
	const settingsHtml = renderToStaticMarkup(React.createElement(internals.GraphSettings, {
		showDone: false, setShowDone() {},
		showDeps: true, setShowDeps() {},
		showProjects: true, setShowProjects() {},
		showLegend: true, setShowLegend() {},
		spacing: 64, changeSpacing() {},
		forkLog: [], onClose() {},
	}))
	check('settings sidebar holds filters, spacing and diagnostics',
		settingsHtml.includes('含已完成') && settingsHtml.includes('依赖') && settingsHtml.includes('项目')
			&& settingsHtml.includes('节点间距') && settingsHtml.includes('诊断') && settingsHtml.includes('显示左下角说明'),
		'sections present')
}

if (typeof internals.obsidianUri === 'function') {
	const uri = internals.obsidianUri('D:\\Document\\Obsidian', 'raw/tasks/任务 #1.md')
	check('obsidian uri opens the vault-relative file without .md',
		uri === 'obsidian://open?vault=Obsidian&file=raw/tasks/%E4%BB%BB%E5%8A%A1%20%231',
		String(uri))
	check('obsidian uri without a vault is omitted',
		internals.obsidianUri('', 'raw/tasks/a.md') === undefined, 'undefined')
	check('obsidian uri keeps paths already without .md',
		internals.obsidianUri('C:\\Notes', 'Inbox/daily') === 'obsidian://open?vault=Notes&file=Inbox/daily',
		String(internals.obsidianUri('C:\\Notes', 'Inbox/daily')))
}

if (typeof internals.fitViewTransform === 'function') {
	const fitted = internals.fitViewTransform([
		{ x: 100, y: 100, radius: 10 },
		{ x: 300, y: 200, radius: 10 },
	], 600, 400)
	const screen = (x, y) => ({ x: x * fitted.k + fitted.x, y: y * fitted.k + fitted.y })
	const left = screen(90, 0).x
	const right = screen(310, 0).x
	const top = screen(0, 90).y
	const bottom = screen(0, 210).y
	check('fit view fills the canvas width with padding',
		Math.abs(left - 28) < 0.01 && Math.abs(right - 572) < 0.01 && top >= 27.99 && bottom <= 372.01,
		`left=${left.toFixed(2)} right=${right.toFixed(2)} top=${top.toFixed(2)} bottom=${bottom.toFixed(2)}`)
	check('fit view ignores an empty graph',
		internals.fitViewTransform([], 600, 400) === undefined, 'undefined')
}

if (typeof internals.labelLines === 'function') {
	check('labels hidden when zoomed out', internals.labelLines('任务标题示例', 0.4).length === 0)
	const mid = internals.labelLines('2026-12-02-电子标推送接口卡在开始执行', 0.8)
	check('labels truncated at mid zoom', mid.length === 1 && mid[0].endsWith('…'), JSON.stringify(mid))
	const wide = internals.labelLines('2026-12-02-电子标推送接口卡在开始执行一段更长的标题用于换行', 1.5)
	check('labels full at high zoom', wide.length > 1 && wide.join('').length >= 16, JSON.stringify(wide))
}

	if (typeof internals.GraphView === 'function' && typeof internals.buildIndex === 'function') {
		const tasks = [
			{ path: 'Tasks/Parent.md', title: '项目父任务', status: 'open', projects: [] },
			{ path: 'Tasks/Child.md', title: '子任务一', status: 'open', projects: ['[[Tasks/Parent]]'] },
			{ path: 'Tasks/Child2.md', title: '子任务二', status: 'done', projects: ['[[Tasks/Parent]]'], blockedBy: [{ uid: 'Tasks/Child' }] },
		]
		const view = React.createElement(internals.GraphView, {
			tasks,
			statuses: [{ value: 'open', color: '#808080' }, { value: 'done', color: '#00aa00' }],
			index: internals.buildIndex(tasks),
			selectedPath: '',
			onSelect() {},
			showDeps: true,
			showProjects: true,
		})
		const html = renderToStaticMarkup(view)
		check('graph renders float groups', (html.match(/class="tng-float"/g) ?? []).length === 3)
		check('graph renders nodes', (html.match(/class="tng-node"/g) ?? []).length === 3, `${(html.match(/<circle/g) ?? []).length} circles`)
		check('graph renders edges', (html.match(/class="tng-edge"/g) ?? []).length === 3, `${(html.match(/class="tng-edge"/g) ?? []).length} edges`)
		check('graph renders labels', html.includes('tspan'), html.includes('项目父任务') ? 'parent label present' : 'no label')
		check('graph renders the legend by default', html.includes('class="tng-legend"'), 'legend present')
		const noLegendHtml = renderToStaticMarkup(React.createElement(internals.GraphView, {
			tasks,
			statuses: [{ value: 'open', color: '#808080' }, { value: 'done', color: '#00aa00' }],
			index: internals.buildIndex(tasks),
			selectedPath: '',
			onSelect() {},
			showDeps: true,
			showProjects: true,
			showLegend: false,
		}))
		check('legend hidden when configured off', !noLegendHtml.includes('class="tng-legend"'), 'no legend')

		// 同一对任务的依赖边 + 项目边只画一条，避免完全重合。
		const twinTasks = [
			{ path: 'Tasks/TwinA.md', title: '双关系 A', status: 'open' },
			{ path: 'Tasks/TwinB.md', title: '双关系 B', status: 'open', projects: ['[[Tasks/TwinA]]'], blockedBy: [{ uid: 'Tasks/TwinA' }] },
		]
		const twinHtml = renderToStaticMarkup(React.createElement(internals.GraphView, {
			tasks: twinTasks,
			statuses: [{ value: 'open', color: '#808080' }],
			index: internals.buildIndex(twinTasks),
			selectedPath: '',
			onSelect() {},
			showDeps: true,
			showProjects: true,
		}))
		const twinEdges = (twinHtml.match(/class="tng-edge"/g) ?? []).length
		const twinPaths = new Set((twinHtml.match(/d="M [^"]+"/g) ?? []))
		check('duplicate edge between one pair is merged', twinEdges === 1,
			`${twinEdges} edge(s), ${twinPaths.size} distinct path(s)`)

		// 连线保持直线，但两端按节点半径裁短，不压在节点上。
		const lineEdges = (html.match(/<line[^>]*class="tng-edge"/g) ?? []).length
		const curvedEdges = (html.match(/<path[^>]*class="tng-edge"/g) ?? []).length
		check('edges stay straight and stop at node edges', lineEdges === 3 && curvedEdges === 0,
			`${lineEdges} line edge(s), ${curvedEdges} curved edge(s)`)
		// 标签位置：不压别的节点、彼此不重叠；躲不开节点时压暗（soft）并允许压住节点。
		if (typeof internals.planLabels === 'function') {
			const labelEntries = Array.from({ length: 6 }, (unused, index) => ({
				task: { path: `Tasks/Crowded${index}.md`, title: `融合版并业会议系统升级优化检查迁移质量考评第${index}项` },
				x: 300 + (index % 3) * 50,
				y: 300 + Math.floor(index / 3) * 50,
				radius: 10,
				opacity: 1,
			}))
			const planned = internals.planLabels(labelEntries, 1.2, () => 3)
			const boxes = [...planned.boxes.entries()]
			let labelOverlap = 0
			let nodeCover = 0
			for (let i = 0; i < boxes.length; i += 1) {
				for (let j = i + 1; j < boxes.length; j += 1) {
					const a = boxes[i][1]
					const b = boxes[j][1]
					if (!(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2)) labelOverlap += 1
				}
				if (planned.soft.has(boxes[i][0])) continue
				for (const entry of labelEntries) {
					if (boxes[i][0] === entry.task.path) continue
					const near = entry.x + 12 > boxes[i][1].x1 && entry.x - 12 < boxes[i][1].x2
						&& entry.y + 12 > boxes[i][1].y1 && entry.y - 12 < boxes[i][1].y2
					if (near) nodeCover += 1
				}
			}
			check('labels avoid nodes and each other',
				planned.labels.size > 0 && planned.labels.size <= labelEntries.length && labelOverlap === 0 && nodeCover === 0,
				`${planned.labels.size} labels, ${labelOverlap} label overlaps, ${nodeCover} node covers, ${planned.soft.size} soft`)
		}

		// 会话节点：执行中呼吸 + 流动，未读绿、待审核黄。
		const boundTasks = tasks.map((task) => (task.path === 'Tasks/Child.md'
			? { ...task, customProperties: { dsh_sessions: ['s-run', 's-unread', 's-pending'] } }
			: task))
		const statusTable = new Map([
			['s-run', { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
			['s-unread', { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
			['s-pending', { running: false, pendingInteraction: { kind: 'approval', id: 'p1' }, completionUnread: false, completionFailed: false }],
		])
		const sessionHtml = renderToStaticMarkup(React.createElement(internals.GraphView, {
			tasks: boundTasks,
			statuses: [{ value: 'open', color: '#808080' }, { value: 'done', color: '#00aa00' }],
			index: internals.buildIndex(boundTasks),
			selectedPath: '',
			onSelect() {},
			showDeps: true,
			showProjects: true,
			sessions: { ids: [], byId: {} },
			sessionStatus: statusTable,
			onOpenSession() {},
		}))
		check('graph renders session nodes', (sessionHtml.match(/class="tng-session-node"/g) ?? []).length === 3,
			`${(sessionHtml.match(/class="tng-session-node"/g) ?? []).length} session nodes`)
		check('running session breathes and flows',
			sessionHtml.includes('tng-pulse-node') && sessionHtml.includes('tng-pulse-edge'),
			'pulse classes present')
		// 会话连线从会话画到任务：虚线动画（负的 dashoffset）因此朝任务流动。
		// 会话连线画在依赖/项目边之后，所以取最后一条流动边。
		const pulseLines = sessionHtml.match(/<line[^>]*class="tng-edge tng-pulse-edge"[^>]*>/g) ?? []
		const flowLine = pulseLines[pulseLines.length - 1]
		const flowNumbers = flowLine === undefined
			? []
			: (flowLine.match(/x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/) ?? []).slice(1).map(Number)
		// 会话画在任务外侧：从会话指向任务时，终点必须比起点更靠近布局中心。
		check('session edge flows from the session into the task',
			flowNumbers.length === 4
				&& Math.hypot(flowNumbers[0] - 360, flowNumbers[1] - 260) > Math.hypot(flowNumbers[2] - 360, flowNumbers[3] - 260),
			JSON.stringify(flowNumbers))
		check('unread session is green',
			sessionHtml.includes('fill="var(--dsw-alias-state-success-primary)"') && sessionHtml.includes('fill="var(--dsw-alias-state-warn-primary)"'),
			'green + amber fills present')

		// 与左侧会话列表一致：仅 approval / plan-review / question 三类待处理会盖住未读绿色；
		// 状态表 running 缺失时回退会话列表行；直属子代理在跑也算执行中。
		const parityTasks = [{ path: 'Tasks/Parity.md', title: '状态一致性', status: 'open', customProperties: { dsh_sessions: ['s-a'] } }]
		const renderParity = (statuses, sessions) => renderToStaticMarkup(React.createElement(internals.GraphView, {
			tasks: parityTasks,
			statuses: [{ value: 'open', color: '#808080' }],
			index: internals.buildIndex(parityTasks),
			selectedPath: '',
			onSelect() {},
			showDeps: true,
			showProjects: true,
			sessions,
			sessionStatus: statuses,
			onOpenSession() {},
		}))
		const emptySessions = { ids: [], byId: {} }
		const otherPending = renderParity(new Map([['s-a', { running: false, pendingInteraction: { kind: 'custom' }, completionUnread: true, completionFailed: false }]]), emptySessions)
		check('a non-listed pending kind keeps the unread session green',
			otherPending.includes('fill="var(--dsw-alias-state-success-primary)"') && otherPending.includes('已完成（未读）'),
			'green fill and unread title')
		const rowRunning = renderParity(new Map([['s-a', { running: undefined, pendingInteraction: undefined, completionUnread: true, completionFailed: false }]]),
			{ ids: ['s-a'], byId: { 's-a': { id: 's-a', running: true } } })
		check('status running falls back to the session row and outranks unread',
			rowRunning.includes('fill="var(--dsw-alias-brand-primary)"') && rowRunning.includes('tng-pulse-node') && !rowRunning.includes('fill="var(--dsw-alias-state-success-primary)"'),
			'brand pulse instead of green')
		const childRunning = renderParity(new Map([['s-a', { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }]]),
			{
				ids: ['s-a'],
				byId: { 's-a': { id: 's-a', running: false }, 's-child': { id: 's-child', running: true } },
				projectionsBySession: { 's-a': { values: { subagentCatalog: [{ id: 's-child' }] } } },
			})
		check('a running child subagent shows ongoing like the sidebar',
			childRunning.includes('fill="var(--dsw-alias-brand-primary)"') && childRunning.includes('tng-pulse-node') && !childRunning.includes('fill="var(--dsw-alias-state-success-primary)"'),
			'ongoing with running child')

		// 已归档的会话不上图。
		const archivedHtml = renderToStaticMarkup(React.createElement(internals.GraphView, {
			tasks: boundTasks,
			statuses: [{ value: 'open', color: '#808080' }, { value: 'done', color: '#00aa00' }],
			index: internals.buildIndex(boundTasks),
			selectedPath: '',
			onSelect() {},
			showDeps: true,
			showProjects: true,
			sessions: { ids: [], byId: {} },
			sessionStatus: statusTable,
			archivedIds: ['s-run'],
			onOpenSession() {},
		}))
		check('archived sessions are not drawn',
			(archivedHtml.match(/class="tng-session-node"/g) ?? []).length === 2,
			`${(archivedHtml.match(/class="tng-session-node"/g) ?? []).length} session nodes`)

		// 同一个会话绑多个任务：只画一个共享节点，向每个任务各连一条线。
		const sharedTasks = [
			{ path: 'Tasks/A.md', title: '任务 A', status: 'open', customProperties: { dsh_sessions: ['s-shared'] } },
			{ path: 'Tasks/B.md', title: '任务 B', status: 'open', customProperties: { dsh_sessions: ['s-shared'] } },
		]
		const sharedHtml = renderToStaticMarkup(React.createElement(internals.GraphView, {
			tasks: sharedTasks,
			statuses: [{ value: 'open', color: '#808080' }],
			index: internals.buildIndex(sharedTasks),
			selectedPath: '',
			onSelect() {},
			showDeps: true,
			showProjects: true,
			sessions: { ids: [], byId: {} },
			sessionStatus: new Map(),
			onOpenSession() {},
		}))
		check('shared session drawn once with two links',
			(sharedHtml.match(/class="tng-session-node"/g) ?? []).length === 1
				&& (sharedHtml.match(/stroke-dasharray="2 3"/g) ?? []).length === 2,
			`${(sharedHtml.match(/class="tng-session-node"/g) ?? []).length} node / ${(sharedHtml.match(/stroke-dasharray="2 3"/g) ?? []).length} links`)
	}

if (typeof internals.layoutGraph === 'function') {
	const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
	const links = [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]
	const depths = new Map([['a', 0], ['b', 1], ['c', 2]])
	const positions = internals.layoutGraph(nodes, links, 800, 600, depths, { spacing: 40 })
	const radiusOf = (index) => Math.hypot(positions[index].x - 400, positions[index].y - 300)
	const radii = [radiusOf(0), radiusOf(1), radiusOf(2)]
	check('parent task sits inner, children outward', radii[0] < radii[1] && radii[1] < radii[2],
		radii.map((value) => value.toFixed(1)).join(' < '))

	// 优先级决定圈层：已完成的在最内圈，其次进行中、延迟、未开始。
	const tiered = [
		{ id: 'done' }, { id: 'running' }, { id: 'delayed' }, { id: 'open' },
	]
	const tierMap = new Map([['done', 0], ['running', 1], ['delayed', 2], ['open', 3]])
	const zeroDepths = new Map(tiered.map((node) => [node.id, 0]))
	const tieredPositions = internals.layoutGraph(tiered, [], 900, 700, zeroDepths, { spacing: 40, tierOf: tierMap })
	const tierRadius = (id) => {
		const index = tiered.findIndex((node) => node.id === id)
		return Math.hypot(tieredPositions[index].x - 450, tieredPositions[index].y - 350)
	}
	check('higher priority tasks sit closer to the centre',
		tierRadius('done') < tierRadius('running') && tierRadius('running') < tierRadius('delayed')
			&& tierRadius('delayed') < tierRadius('open'),
		['done', 'running', 'delayed', 'open'].map((id) => `${id}=${tierRadius(id).toFixed(0)}`).join(' < '))

	// 间距可调：间距越大，整张图铺得越开。
	const tight = internals.layoutGraph(nodes, links, 800, 600, depths, { spacing: 24 })
	const loose = internals.layoutGraph(nodes, links, 800, 600, depths, { spacing: 80 })
	const spreadOf = (points) => Math.max(...points.map((point) => Math.hypot(point.x - 400, point.y - 300)))
	check('configured spacing sets the scale', spreadOf(loose) > spreadOf(tight),
		`${spreadOf(tight).toFixed(0)} -> ${spreadOf(loose).toFixed(0)}`)

	// 任务变多时节点不能堆叠：40 个同层节点在 800x600 画布上的最小间距。
	// 画布放不下时 fittedSpacing 会按画布收紧间距，所以这里用它算出的值。
	const many = Array.from({ length: 40 }, (_, index) => ({ id: `n${index}` }))
	const manyDepths = new Map(many.map((node) => [node.id, 1]))
	const gap = internals.fittedSpacing(many.map(() => 3), [...manyDepths.values()], 800, 600, 40)
	const crowded = internals.layoutGraph(many, [], 800, 600, manyDepths, { spacing: gap })
	let minDistance = Infinity
	for (let i = 0; i < crowded.length; i += 1) {
		for (let j = i + 1; j < crowded.length; j += 1) {
			minDistance = Math.min(minDistance, Math.hypot(crowded[i].x - crowded[j].x, crowded[i].y - crowded[j].y))
		}
	}
	check('nodes keep minimum spacing', minDistance >= gap - 1.5, `min distance ${minDistance.toFixed(1)}px (gap ${gap.toFixed(1)}px)`)
	const crampedGap = internals.fittedSpacing(Array.from({ length: 80 }, () => 3), Array.from({ length: 80 }, () => 0), 600, 400, 64)
	check('cramped canvas tightens the spacing', crampedGap < 64, `gap ${crampedGap.toFixed(1)}px for 80 nodes on 600x400`)

	// 任务数量变化时环半径随之变化：多节点的外扩半径应大于少节点。
	const few = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
	const fewPositions = internals.layoutGraph(few, [], 800, 600, new Map(few.map((node) => [node.id, 1])), { spacing: 40 })
	const fewRadius = Math.max(...fewPositions.map((point) => Math.hypot(point.x - 400, point.y - 300)))
	const manyRadius = Math.max(...crowded.map((point) => Math.hypot(point.x - 400, point.y - 300)))
	check('more tasks spread farther out', manyRadius > fewRadius, `${fewRadius.toFixed(0)} -> ${manyRadius.toFixed(0)}`)

	// 动画途中的推挤：三个几乎重合的点也必须被推开。
	if (typeof internals.separateNodes === 'function') {
		const points = [{ x: 100, y: 100 }, { x: 102, y: 101 }, { x: 101, y: 103 }]
		internals.separateNodes(points, 36, 60)
		let closest = Infinity
		for (let i = 0; i < points.length; i += 1) {
			for (let j = i + 1; j < points.length; j += 1) {
				closest = Math.min(closest, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y))
			}
		}
		check('mid-animation separation resolves overlaps', closest >= 35.5, `closest ${closest.toFixed(1)}px`)
	}
}

if (typeof internals.nativeRelativePath === 'function') {
	check('native path inside workspace',
		internals.nativeRelativePath('D:\\Document\\Obsidian', 'D:\\Document\\Obsidian', 'raw/tasks/a.md') === 'raw/tasks/a.md')
	check('native path outside workspace',
		internals.nativeRelativePath('D:\\repository\\x', 'D:\\Document\\Obsidian', 'raw/tasks/a.md') === undefined)
	const address = internals.fileAddress('s-1', 'raw/tasks/a b.md')
	check('file address shape', address === 'dsh-resource://file/session/s-1/raw/tasks/a%20b.md', address)
}

if (typeof internals.stripDatePrefix === 'function') {
	check('date prefix stripped', internals.stripDatePrefix('2026-12-02-电子标推送卡住') === '电子标推送卡住',
		internals.stripDatePrefix('2026-12-02-电子标推送卡住'))
	check('title without date kept', internals.stripDatePrefix('质量考评后续监督检查') === '质量考评后续监督检查')
	check('date-only title kept', internals.stripDatePrefix('2026-12-02') === '2026-12-02',
		internals.stripDatePrefix('2026-12-02'))
	const dated = internals.labelLines('2026-12-02-电子标推送接口卡在开始执行', 1.4)
	check('labels drop the date prefix', dated.length > 0 && !dated.join('').includes('2026'), JSON.stringify(dated))
}

if (typeof internals.statusTier === 'function') {
	const statuses = [
		{ value: 'open', isCompleted: false },
		{ value: 'delay', isCompleted: false },
		{ value: 'in-progress', isCompleted: false },
		{ value: 'done', isCompleted: true },
	]
	const tiers = ['done', 'in-progress', 'delay', 'open', 'custom-thing']
		.map((status) => internals.statusTier({ status }, statuses))
	check('task status sets the ring tier', tiers.join(',') === '0,1,2,3,3', tiers.join(','))
}

if (typeof internals.spacingOf === 'function') {
	const values = [internals.spacingOf(3), internals.spacingOf(999), internals.spacingOf('64'), internals.spacingOf(undefined)]
	check('gap setting is clamped and snapped', values.join(',') === '24,120,64,64', values.join(','))
}

if (typeof internals.partitionSessions === 'function') {
	const rows = [
		{ id: 'a' },
		{ id: 'b', archived: true },
		{ id: 'c' },
		{ id: 'd', deleted: true },
	]
	const hidden = internals.partitionSessions(rows, false)
	check('archived sessions hidden by default', hidden.visible.length === 2 && hidden.archived.length === 2,
		`visible=${hidden.visible.length} hidden=${hidden.archived.length}`)
	const shown = internals.partitionSessions(rows, true)
	check('archived sessions shown when enabled', shown.visible.length === 4 && shown.archived.length === 2,
		`visible=${shown.visible.length}`)
}

if (typeof internals.stepSessions === 'function') {
	// 第二轮补间：基准里只有 opacity（历史缺陷的形状），坐标必须仍然有限并落到目标点。
	const entries = new Map([['s:a', { key: 's:a', x: 10, y: 20, placed: true, opacity: 1, targetOpacity: 1, leaving: false }]])
	const desired = new Map([['s:a', { x: 300, y: 200 }]])
	internals.stepSessions(entries, desired, new Map([['s:a', { opacity: 1 }]]), 0.5)
	const patched = entries.get('s:a')
	check('session tween keeps finite coordinates',
		Number.isFinite(patched.x) && Number.isFinite(patched.y) && Math.abs(patched.x - 300) < 0.001,
		`x=${patched.x} y=${patched.y}`)

	// 正常补间：应从起点向目标插值。
	const normal = new Map([['s:b', { key: 's:b', x: 0, y: 0, placed: true, opacity: 1, targetOpacity: 1, leaving: false }]])
	internals.stepSessions(normal, new Map([['s:b', { x: 100, y: 40 }]]), new Map([['s:b', { x: 0, y: 0, opacity: 1 }]]), 0.5)
	const eased = normal.get('s:b')
	check('session tween interpolates from origin',
		Math.abs(eased.x - 50) < 0.001 && Math.abs(eased.y - 20) < 0.001,
		`x=${eased.x} y=${eased.y}`)
}

if (typeof internals.pushOffSegment === 'function') {
	// 正好压在连线中点上的点应被垂直推开。
	const onLine = { x: 50, y: 0, radius: 4.5 }
	internals.pushOffSegment(onLine, { x: 0, y: 0 }, { x: 100, y: 0 }, 11.5)
	const offset = Math.abs(onLine.y)
	check('point on a line is pushed off', offset >= 11.4 && Math.abs(onLine.x - 50) < 0.001, `y=${onLine.y.toFixed(2)}`)

	// 离连线足够远的点保持不动。
	const clear = { x: 50, y: 40, radius: 4.5 }
	internals.pushOffSegment(clear, { x: 0, y: 0 }, { x: 100, y: 0 }, 11.5)
	check('point clear of a line stays put', Math.abs(clear.y - 40) < 0.001, `y=${clear.y}`)
}

if (typeof internals.trimmedSegment === 'function') {
	const cut = internals.trimmedSegment({ x: 0, y: 0 }, { x: 100, y: 0 }, 10, 5)
	check('edge trimmed by node radii',
		cut !== undefined && Math.abs(cut.x1 - 12) < 0.001 && Math.abs(cut.x2 - 91) < 0.001,
		cut === undefined ? 'undefined' : `x1=${cut.x1} x2=${cut.x2}`)
	const tooClose = internals.trimmedSegment({ x: 0, y: 0 }, { x: 8, y: 0 }, 10, 5)
	check('edge dropped when nodes overlap', tooClose === undefined, String(tooClose))
}

if (typeof internals.pushAway === 'function') {
	const task = { x: 100, y: 100, radius: 10 }
	const session = { x: 101, y: 100, radius: 4.5 }
	const need = task.radius + session.radius + 14
	internals.pushAway(task, session, need)
	const distance = Math.hypot(session.x - task.x, session.y - task.y)
	check('session pushed out of task footprint', distance >= need - 0.001 && task.x === 100,
		`distance ${distance.toFixed(1)} (need ${need}), task stays put`)
}

if (typeof internals.resolveFocus === 'function') {
	const adjacency = new Map([['A', new Set(['B'])], ['B', new Set(['A'])]])
	const parentOf = new Map([['C', 'P'], ['P', 'ROOT']])
	const bySession = new Map([['s1', ['A']], ['s2', ['B']], ['s3', ['C']]])
	const onTask = internals.resolveFocus('A', adjacency, parentOf, bySession)
	check('hover task highlights related tasks and sessions',
		onTask.tasks.has('A') && onTask.tasks.has('B') && onTask.sessions.has('s1') && onTask.sessions.has('s2')
			&& !onTask.sessions.has('s3'),
		`tasks=${[...onTask.tasks].join(',')} sessions=${[...onTask.sessions].join(',')}`)
	const onSession = internals.resolveFocus('s:s3', adjacency, parentOf, bySession)
	check('hover session highlights its task chain',
		onSession.sessions.has('s3') && onSession.tasks.has('C') && onSession.tasks.has('P'),
		`tasks=${[...onSession.tasks].join(',')} sessions=${[...onSession.sessions].join(',')}`)
}

if (typeof internals.TaskView === 'function') {
	const html = renderToStaticMarkup(React.createElement(internals.TaskView, {
		sessionId: 's-1',
		useSessions: (selector) => selector({ ids: [], byId: {} }),
		openNative() {},
		openGraph() {},
	}))
	check('task view renders loading state', html.includes('正在查找'), html.slice(0, 80))
}

const components = new Map()
const clientCtx = {
	effect(fn) { fn(); return { dispose: async () => {} } },
	slots: {
		inject(key, callback) {
			const effect = callback()
			return () => { if (typeof effect === 'function') effect() }
		},
		register(spec, component) {
			components.set(`${spec.name}:${spec.key ?? spec.id ?? ''}`, component)
			return () => {}
		},
	},
	sidebarRightTabs: { register: () => () => {} },
	sidebarRight: { openTab() {}, openResource() {}, mounted: { getSnapshot: () => undefined } },
	layout: { selectPanel() {} },
	uiWorkspace: { openSession() {}, startSession() {} },
	sessions: { list: { getSnapshot: () => ({ ids: [], byId: {} }), subscribe: () => () => {} } },
	workspaces: { list: { getSnapshot: () => ({ items: [] }) }, create: async () => ({ workspaceId: 'w1' }) },
}

try {
	plugin.apply(clientCtx)
	check('client apply ran', components.size >= 2, [...components.keys()].join(','))
} catch (error) {
	check('client apply ran', false, String(error))
}

const sidebarIcon = components.get('sidebar.panellist:taskgraph')
if (sidebarIcon !== undefined) {
	const html = renderToStaticMarkup(React.createElement(sidebarIcon, {}))
	check('sidebar icon renders', html.includes('svg'), html.slice(0, 60))
}

const page = components.get('main:taskgraph')
if (page !== undefined) {
	// 用与真实渲染器一致的签名：selector 是必填函数，漏传就会抛错。
	const useSessions = (selector) => {
		if (typeof selector !== 'function') throw new TypeError('selector is not a function')
		return selector({ ids: [], byId: {}, phase: 'ready' })
	}
	const html = renderToStaticMarkup(React.createElement(page, { useSessions }))
	check('main page renders loading state', html.includes('正在读取'), html.slice(0, 80))
} else {
	check('main page registered', false, [...components.keys()].join(','))
}

console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
