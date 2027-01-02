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
const harnessRoot = process.env.DSH_HARNESS_ROOT ?? path.resolve(pluginDir, '../deepseek-harness')
const harnessRequire = createRequire(path.join(harnessRoot, 'packages/client/ui-primitives/package.json'))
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
const workspaceDirs = new Map([
	['env-vault', 'D:\\Document\\Obsidian'],
	['env-other', 'D:\\repo\\demo'],
])
const workspaces = [
	{ id: 'ws-vault', defaultEnvironmentId: 'env-vault' },
	{ id: 'ws-other', defaultEnvironmentId: 'env-other' },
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
				environments: { mainDirectory: (id) => workspaceDirs.get(id) ?? '' },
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

check('routes registered', routes.size === 11, `${routes.size} routes`)
check('workspace path resolves from environment when entity has no path',
	host.workspacePathOf(mockCtx.get('workspaceRegistry'), workspaces[0]) === 'D:\\Document\\Obsidian'
		&& host.workspacePathOf({}, { path: 'D:\\direct' }) === 'D:\\direct',
	`${host.workspacePathOf(mockCtx.get('workspaceRegistry'), workspaces[0])}`)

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

const winObsidian = host.obsidianLaunchSpec('obsidian://open?vault=Test&file=Tasks%2Fdemo', 'win32')
const macObsidian = host.obsidianLaunchSpec('obsidian://open?vault=Test&file=Tasks%2Fdemo', 'darwin')
const linuxObsidian = host.obsidianLaunchSpec('obsidian://open?vault=Test&file=Tasks%2Fdemo', 'linux')
check('obsidian launch spec picks platform protocol handler',
	winObsidian.command === 'rundll32.exe'
		&& winObsidian.args.length === 2 && winObsidian.args[0] === 'url.dll,FileProtocolHandler'
		&& winObsidian.args[1].startsWith('obsidian://')
		&& macObsidian.command === 'open' && linuxObsidian.command === 'xdg-open',
	JSON.stringify({ win: winObsidian, mac: macObsidian, linux: linuxObsidian }))

const launched = []
await host.openObsidianUri('obsidian://open?vault=Test&file=Tasks%2Fdemo', 'linux', async (command, args) => {
	launched.push({ command, args })
})
check('obsidian opener delegates to system launcher',
	launched.length === 1 && launched[0].command === 'xdg-open'
		&& launched[0].args[0].startsWith('obsidian://open?'),
	JSON.stringify(launched))

let unsafeObsidianError = ''
try {
	host.obsidianLaunchSpec('https://example.com/obsidian', 'linux')
} catch (error) {
	unsafeObsidianError = String(error?.message ?? error)
}
check('obsidian launcher rejects non-obsidian URI',
	unsafeObsidianError.includes('obsidian://'), unsafeObsidianError || 'no error raised')

const rejectedObsidian = await callRoute('/api/tasknotes-graph/open-obsidian POST', {
	body: { uri: 'file:///C:/Windows/System32/calc.exe' },
})
check('open-obsidian route rejects non-obsidian URI',
	rejectedObsidian.payload.ok === false && String(rejectedObsidian.payload.error ?? '').includes('obsidian://'),
	JSON.stringify(rejectedObsidian.payload))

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

			// 执行会话结束 → 默认不回写任务状态（任务完成须由用户明确确认）。
			listeners.get('session/event')({ id: startedSession }, { type: 'turn/end', turn: 1, reason: { kind: 'completed' } })
			await settle(600)
			const finished = await service.getTask(probePath)
			check('service leaves the status unchanged after a dispatched run by default',
				finished?.status === 'open', String(finished?.status))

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

// 显式配置 taskStatusOnDone 时，才在派发执行会话 turn/end 后回写状态。
if (typeof host.apply === 'function' && provided.has('tasknotes')) {
	const autoServices = new Map()
	const autoListeners = new Map()
	const autoCtx = {
		logger: { warn: () => {} },
		effect(fn) { fn(); return { dispose: async () => {} } },
		on(event, handler) { autoListeners.set(event, handler); return () => { autoListeners.delete(event) } },
		inject() { return { dispose: async () => {} } },
		connection: { fetch: { register() { return () => {} } } },
		reflect: { provide(name, value) { autoServices.set(name, value); return () => {} } },
		get(name) { return mockCtx.get(name) },
	}
	host.apply(autoCtx, {
		baseUrl: 'http://127.0.0.1:8080',
		token: TOKEN,
		dispatchWorkspacePath: 'D:\\Document\\Obsidian',
		taskStatusOnDone: 'done',
	})
	const autoService = autoServices.get('tasknotes')
	const autoProbe = await callRoute('/api/tasknotes-graph/create POST', {
		body: { title: `__tng_autostatus_${Date.now()}`, status: 'open' },
	})
	const autoPath = autoProbe.payload.value?.task?.path
	if (autoPath !== undefined && autoService !== undefined) {
		try {
			await waitForTask(autoPath)
			const started = await autoService.startTaskSession(autoPath, {})
			autoListeners.get('session/event')({ id: started.sessionId }, { type: 'turn/end', turn: 1, reason: { kind: 'completed' } })
			let finished = await autoService.getTask(autoPath)
			for (let attempt = 0; attempt < 12 && finished?.status !== 'done'; attempt += 1) {
				await settle(300)
				finished = await autoService.getTask(autoPath)
			}
			check('explicit taskStatusOnDone still writes status after a dispatched run',
				finished?.status === 'done', String(finished?.status))
		} finally {
			await fetch(`http://127.0.0.1:8080/api/tasks/${encodeURIComponent(autoPath)}`, {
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
check('client opens Obsidian through the host route',
	source.includes("apiPost('/open-obsidian', { uri })")
		&& (source.match(/await openObsidianExternal\(/g) ?? []).length === 2,
	'both task detail and task tab use host opener')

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
		showSessions: true, setShowSessions() {},
		showLegend: true, setShowLegend() {},
		spacing: 64, changeSpacing() {},
		forkLog: [], onClose() {},
	}))
	check('settings sidebar holds graph/session toggles, spacing and diagnostics',
		settingsHtml.includes('关系图含已完成') && settingsHtml.includes('显示会话节点')
			&& settingsHtml.includes('节点间距') && settingsHtml.includes('诊断') && settingsHtml.includes('显示左下角说明'),
		'sections present')
	check('settings sidebar no longer offers dependency/project edge toggles',
		!settingsHtml.includes('依赖边') && !settingsHtml.includes('项目 / 子任务边') && !settingsHtml.includes('阻塞关系'),
		'no dependency/project toggles')
	check('settings sidebar defaults session nodes to visible',
		/checked=""[^>]*>显示会话节点/.test(settingsHtml),
		'session toggle checked by default')
}

if (typeof internals.filterTasksByQuery === 'function') {
	const filterStatuses = [
		{ value: 'open', color: '#808080', isCompleted: false },
		{ value: 'in-progress', color: '#f6b74d', isCompleted: false },
		{ value: 'done', color: '#4ade80', isCompleted: true },
	]
	const allTasks = [
		{ path: 'Tasks/A.md', title: '进行中的任务', status: 'in-progress' },
		{ path: 'Tasks/B.md', title: 'Done 标题', status: 'done' },
		{ path: 'Tasks/C.md', title: '另一个完成', status: 'done' },
		{ path: 'Tasks/D.md', title: '归档的 Done', status: 'done', archived: true },
	]
	const searched = internals.filterTasksByQuery(allTasks, '')
	check('title filter keeps all statuses except archived tasks',
		searched.map((task) => task.path).join(',') === 'Tasks/A.md,Tasks/B.md,Tasks/C.md',
		searched.map((task) => task.path).join(','))
	check('title filter matches case-insensitively',
		internals.filterTasksByQuery(allTasks, 'done').map((task) => task.path).join(',') === 'Tasks/B.md',
		internals.filterTasksByQuery(allTasks, 'done').map((task) => task.path).join(','))
	const kanbanTasks = searched
	const graphHidden = internals.filterGraphTasks(kanbanTasks, filterStatuses, false)
	const graphShown = internals.filterGraphTasks(kanbanTasks, filterStatuses, true)
	check('completed filter applies only to graph task list',
		kanbanTasks.length === 3 && graphHidden.map((task) => task.path).join(',') === 'Tasks/A.md'
			&& graphShown.length === 3,
		`kanban=${kanbanTasks.length}, graph off=${graphHidden.length}, graph on=${graphShown.length}`)
	if (typeof internals.tasksConnectedTo === 'function' && typeof internals.buildIndex === 'function') {
		const linkedTasks = [
			{ path: 'Tasks/A.md', title: '已完成焦点', status: 'done', blockedBy: ['Tasks/B.md'] },
			{ path: 'Tasks/B.md', title: '关联进行中', status: 'in-progress', projects: ['[[Tasks/C]]'] },
			{ path: 'Tasks/C.md', title: '间接关联完成', status: 'done' },
			{ path: 'Tasks/D.md', title: '无关进行中', status: 'in-progress' },
		]
		const linkedIndex = internals.buildIndex(linkedTasks)
		const connected = internals.tasksConnectedTo(linkedTasks, linkedIndex, 'Tasks/A.md')
		check('completed focus expands only the connected subgraph',
			connected.map((task) => task.path).join(',') === 'Tasks/A.md,Tasks/B.md,Tasks/C.md',
			connected.map((task) => task.path).join(','))
		check('completed focus ignores missing focus paths',
			internals.tasksConnectedTo(linkedTasks, linkedIndex, 'Tasks/missing.md').length === 0,
			'expected empty result')
	}
}

if (typeof internals.readStoredFlag === 'function') {
	const storage = new Map()
	fakeWindow.localStorage = {
		getItem: (key) => (storage.has(key) ? storage.get(key) : null),
		setItem: (key, value) => storage.set(key, String(value)),
	}
	check('stored flags use their default when unset',
		internals.readStoredFlag('missing.false', false) === false
			&& internals.readStoredFlag('missing.true', true) === true,
		'fallbacks')
	internals.writeStoredFlag('flag.test', true)
	check('stored flags persist true',
		internals.readStoredFlag('flag.test', false) === true && storage.get('flag.test') === '1',
		storage.get('flag.test'))
	internals.writeStoredFlag('flag.test', false)
	check('stored flags persist false',
		internals.readStoredFlag('flag.test', true) === false && storage.get('flag.test') === '0',
		storage.get('flag.test'))
	const originalGetItem = fakeWindow.localStorage.getItem
	fakeWindow.localStorage.getItem = () => { throw new Error('storage unavailable') }
	check('stored flags fall back when storage is unavailable',
		internals.readStoredFlag('flag.test', true) === true,
		'fallback after read error')
	fakeWindow.localStorage.getItem = originalGetItem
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

if (typeof internals.stepBaseDistance === 'function') {
	const mid = internals.stepBaseDistance(10, 20, 0.1, false)
	check('camera base distance eases toward target without snapping',
		mid > 10 && mid < 20
			&& internals.stepBaseDistance(mid, 20, 0.1, false) > mid
			&& internals.stepBaseDistance(null, 5, 0.1, false) === 5
			&& internals.stepBaseDistance(10, 20, 0.1, true) === 20,
		`mid=${mid.toFixed(3)}`)
}

if (typeof internals.syncVisualScene === 'function') {
	const sceneNodes = new Map([
		['Tasks/A.md', { path: 'Tasks/A.md', task: {}, mesh: 'icosahedron', seed: 0.1, radius: 0.04, x: 100, y: 20, z: 0 }],
		['Tasks/B.md', { path: 'Tasks/B.md', task: {}, mesh: 'icosahedron', seed: 0.2, radius: 0.04, x: 300, y: 20, z: 0 }],
	])
	const withSession = {
		nodes: sceneNodes,
		sessions: new Map([['s:s1', {
			key: 's:s1', sessionId: 's1', anchors: ['Tasks/A.md', 'Tasks/B.md'],
			radius: 0.03, x: 200, y: 160, z: 0, seed: 0.5,
		}]]),
	}
	const visual = { scene: null, nodes: new Map(), sessions: new Map() }
	internals.syncVisualScene(visual, withSession)
	const entering = visual.sessions.get('s:s1')
	check('new session starts at anchor center with transparent small body',
		entering.x === 200 && entering.y === 20 && entering.opacity === 0
			&& entering.targetX === 200 && entering.targetY === 160
			&& entering.radius < entering.targetRadius,
		`start=(${entering.x}, ${entering.y}) radius=${entering.radius}`)
	internals.stepVisualScene(visual, 0.12, false)
	check('entering session moves outward while fading in',
		entering.x === 200 && entering.y > 20 && entering.y < 160
			&& entering.opacity > 0 && entering.opacity < 1
			&& entering.radius > 0.009,
		`y=${entering.y.toFixed(1)} opacity=${entering.opacity.toFixed(2)}`)
	internals.syncVisualScene(visual, { nodes: sceneNodes, sessions: new Map() })
	check('hidden session retracts toward anchors and fades out',
		entering.leaving === true && entering.targetOpacity === 0
			&& entering.targetX === 200 && entering.targetY === 20
			&& entering.targetRadius < entering.radius,
		`target=(${entering.targetX}, ${entering.targetY}) radius=${entering.targetRadius}`)
	for (let step = 0; step < 80; step += 1) internals.stepVisualScene(visual, 0.05, false)
	check('leaving session is removed after fade out', !visual.sessions.has('s:s1'), 'removed')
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
		const statuses = [{ value: 'open', color: '#808080' }, { value: 'done', color: '#00aa00', isCompleted: true }]
		const makeSceneGraph = (taskList, links = []) => {
			const nodes = taskList.map((task) => ({ id: task.path, task }))
			const byPath = new Map(nodes.map((node, index) => [node.id, {
				x: 400 + (index % 3) * 80,
				y: 300 + Math.floor(index / 2) * 70,
			}]))
			const degree = new Map(nodes.map((node) => [node.id, 0]))
			for (const link of links) {
				degree.set(link.source, (degree.get(link.source) ?? 0) + 1)
				degree.set(link.target, (degree.get(link.target) ?? 0) + 1)
			}
			const depths = new Map(nodes.map((node) => [node.id, 0]))
			return { nodes, byPath, degree, depths, links }
		}
		const view = React.createElement(internals.GraphView, {
			tasks,
			statuses,
			index: internals.buildIndex(tasks),
			selectedPath: '',
			onSelect() {},
		})
		const html = renderToStaticMarkup(view)
		check('graph renders a 3D canvas surface', /<canvas[^>]*class="tng-graph"/.test(html), 'canvas present')
		check('graph renders focusable task hit targets',
			(html.match(/class="tng-node-hit"/g) ?? []).length === 3,
			`${(html.match(/class="tng-node-hit"/g) ?? []).length} task buttons`)
		check('graph renders 3D legend and interaction hint',
			html.includes('class="tng-legend"') && html.includes('拖拽空白旋转视角') && html.includes('右键平移')
				&& html.includes('点空白复原'),
			'legend + hint')
		check('graph legend explains crystal shapes',
			html.includes('黑曜石=完成') && html.includes('晶簇=未开始'),
			'shape legend')
		const noLegendHtml = renderToStaticMarkup(React.createElement(internals.GraphView, {
			tasks,
			statuses,
			index: internals.buildIndex(tasks),
			selectedPath: '',
			onSelect() {},
			showLegend: false,
		}))
		check('legend hidden when configured off', !noLegendHtml.includes('class="tng-legend"'), 'no legend')
		const sessionTasks = tasks.map((task) => (task.path === 'Tasks/Child.md'
			? { ...task, customProperties: { dsh_sessions: ['s-1'] } }
			: task))
		const sessionSnapshot = { ids: ['s-1'], byId: { 's-1': { displayTitle: '会话一', updatedAt: 1 } } }
		const sessionGraphProps = {
			tasks: sessionTasks,
			statuses,
			index: internals.buildIndex(sessionTasks),
			selectedPath: '',
			onSelect() {},
			sessions: sessionSnapshot,
			sessionStatus: new Map(),
		}
		const sessionsOnHtml = renderToStaticMarkup(React.createElement(internals.GraphView, sessionGraphProps))
		const sessionsOffHtml = renderToStaticMarkup(React.createElement(internals.GraphView, {
			...sessionGraphProps,
			showSessions: false,
		}))
		check('graph shows session nodes by default',
			(sessionsOnHtml.match(/tng-session-hit/g) ?? []).length === 1 && sessionsOnHtml.includes('会话 1'),
			'session node + count present')
		check('showSessions off hides session nodes and count',
			(sessionsOffHtml.match(/tng-session-hit/g) ?? []).length === 0 && sessionsOffHtml.includes('会话 0'),
			'no session node, count 0')

		check('tier chooses 3D crystal meshes',
			internals.meshKindOfTier(0) === 'octahedron'
				&& internals.meshKindOfTier(1) === 'tetrahedron'
				&& internals.meshKindOfTier(2) === 'icosahedron'
				&& internals.meshKindOfTier(3) === 'obsidian',
			'octahedron / tetrahedron / icosahedron / obsidian')
		const swappedStatuses = [
			...statuses,
			{ value: 'none', color: '#cccccc', isCompleted: false },
		]
		check('completed and none task nodes swap colors',
			internals.taskNodeColor({ status: 'done' }, swappedStatuses) === '#cccccc'
				&& internals.taskNodeColor({ status: 'none' }, swappedStatuses) === '#a5e6a3'
				&& internals.taskNodeColor({ status: 'open' }, swappedStatuses) === '#808080',
			`done=${internals.taskNodeColor({ status: 'done' }, swappedStatuses)}, none=${internals.taskNodeColor({ status: 'none' }, swappedStatuses)}`)
		check('completed node falls back to light gray without a none status',
			internals.taskNodeColor({ status: 'done' }, statuses) === '#cccccc',
			internals.taskNodeColor({ status: 'done' }, statuses))
		const graph3 = makeSceneGraph(tasks, [
			{ source: 'Tasks/Parent.md', target: 'Tasks/Child.md', type: 'project' },
			{ source: 'Tasks/Parent.md', target: 'Tasks/Child2.md', type: 'project' },
			{ source: 'Tasks/Child.md', target: 'Tasks/Child2.md', type: 'dep' },
		])
		const scene3 = internals.buildScene3D(graph3, new Map(), statuses, 800, 600)
		const zValues = [...scene3.nodes.values()].map((node) => node.z)
		check('3D scene distributes tasks in depth',
			Math.max(...zValues) - Math.min(...zValues) > 0.04 && scene3.boundRadius >= 1,
			`z spread ${(Math.max(...zValues) - Math.min(...zValues)).toFixed(2)}, bound ${scene3.boundRadius.toFixed(2)}`)
		check('3D scene keeps node crystals and links',
			scene3.nodes.size === 3 && scene3.links.length === 3 && [...scene3.nodes.values()].every((node) => node.radius > 0),
			`${scene3.nodes.size} nodes / ${scene3.links.length} links`)
		const sizedTasks = [
			{ path: 'Tasks/Run.md', title: '进行中', status: 'in-progress' },
			{ path: 'Tasks/Open.md', title: '未开始', status: 'open' },
			{ path: 'Tasks/Delay.md', title: '延迟', status: 'delay' },
			{ path: 'Tasks/Done.md', title: '已完成', status: 'done' },
		]
		const sizedScene = internals.buildScene3D(makeSceneGraph(sizedTasks), new Map(), statuses, 800, 600)
		const sizeOf = (path) => sizedScene.nodes.get(path).radius
		check('only in-progress task nodes keep the enlarged size',
			Math.abs(sizeOf('Tasks/Run.md') / sizeOf('Tasks/Open.md') - 2) < 1e-9
				&& sizeOf('Tasks/Open.md') === sizeOf('Tasks/Delay.md')
				&& sizeOf('Tasks/Open.md') === sizeOf('Tasks/Done.md'),
			`running=${sizeOf('Tasks/Run.md').toFixed(4)}, others=${sizeOf('Tasks/Open.md').toFixed(4)}`)
		check('completed task node uses obsidian mesh', sizedScene.nodes.get('Tasks/Done.md').mesh === 'obsidian',
			sizedScene.nodes.get('Tasks/Done.md').mesh)

		const twinLinks = internals.mergeGraphLinks([
			{ source: 'Tasks/TwinA.md', target: 'Tasks/TwinB.md', type: 'project' },
			{ source: 'Tasks/TwinB.md', target: 'Tasks/TwinA.md', type: 'dep' },
			{ source: 'Tasks/TwinA.md', target: 'Tasks/TwinC.md', type: 'project' },
		])
		check('duplicate edge between one pair is merged', twinLinks.length === 2 && twinLinks.some((link) => link.type === 'dep'),
			`${twinLinks.length} links`)

		const projector = internals.createProjector3D(800, 600, { yaw: 0, pitch: 0, zoom: 1, target: { x: 0, y: 0, z: 0 } }, 4)
		const nearPoint = projector.project({ x: 0.2, y: 0, z: 1 })
		const farPoint = projector.project({ x: 0.2, y: 0, z: -1 })
		check('perspective makes nearer nodes larger',
			nearPoint !== undefined && farPoint !== undefined && nearPoint.scale > farPoint.scale,
			`${nearPoint?.scale.toFixed(0)} > ${farPoint?.scale.toFixed(0)}`)
		check('camera fits the 3D scene bounds',
			internals.baseDistanceForScene({ boundRadius: 1.2 }, 1000, 800) > 1.2,
			internals.baseDistanceForScene({ boundRadius: 1.2 }, 1000, 800).toFixed(2))
		const snapshotSource = { yaw: 0.4, pitch: 0.2, zoom: 0.8, target: { x: 1, y: 2, z: 3 } }
		const snapshot = internals.copyCameraState(snapshotSource)
		snapshotSource.target.x = 9
		snapshotSource.zoom = 1.4
		const restoredCamera = { yaw: 0, pitch: 0, zoom: 1, target: { x: 0, y: 0, z: 0 } }
		internals.assignCameraState(restoredCamera, snapshot)
		check('focus camera snapshot survives later camera changes',
			snapshot.target.x === 1 && snapshot.zoom === 0.8
				&& restoredCamera.yaw === 0.4 && restoredCamera.zoom === 0.8 && restoredCamera.target.z === 3,
			`${restoredCamera.zoom} / ${restoredCamera.target.x},${restoredCamera.target.y},${restoredCamera.target.z}`)

		if (typeof internals.planLabels === 'function') {
			const screenPlan = internals.planLabels(
				[
					{ task: { path: 'Tasks/A.md', title: '屏幕空间标签 A 测试标题很长' }, x: 200, y: 180, radius: 12, opacity: 1 },
					{ task: { path: 'Tasks/B.md', title: '屏幕空间标签 B' }, x: 260, y: 190, radius: 12, opacity: 1 },
				],
				1.2,
				() => 3,
				{ x1: 0, y1: 0, x2: 640, y2: 480 },
				true,
			)
			check('screen-space labels stay inside the canvas',
				screenPlan.labels.size > 0 && [...screenPlan.boxes.values()].every((box) => box.x1 >= 0 && box.x2 <= 640 && box.y1 >= 0 && box.y2 <= 480),
				`${screenPlan.labels.size} labels`)
		}

		const boundTasks = tasks.map((task) => (task.path === 'Tasks/Child.md'
			? { ...task, customProperties: { dsh_sessions: ['s-run', 's-unread', 's-pending'] } }
			: task))
		const statusTable = new Map([
			['s-run', { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
			['s-unread', { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
			['s-pending', { running: false, pendingInteraction: { kind: 'approval', id: 'p1' }, completionUnread: false, completionFailed: false }],
		])
		const sessionIndex = internals.indexTasksBySession(boundTasks, [])
		const sessionScene = internals.buildScene3D(makeSceneGraph(boundTasks), sessionIndex, statuses, 800, 600)
		check('3D scene draws session satellites', sessionScene.sessions.size === 3,
			`${sessionScene.sessions.size} session satellites`)
		check('3D scene drops archived sessions',
			internals.indexTasksBySession(boundTasks, ['s-run']).has('s-run') === false
				&& internals.buildScene3D(makeSceneGraph(boundTasks), internals.indexTasksBySession(boundTasks, ['s-run']), statuses, 800, 600).sessions.size === 2,
			'archived excluded')
		check('session colors follow state',
			internals.sessionColorOfState('running') === '#60a5fa'
				&& internals.sessionColorOfState('done') === '#4ade80'
				&& internals.sessionColorOfState('pending') === '#f5b94a',
			'running / done / pending palette')
		const unreadView = internals.sessionStatusView('s-unread', { ids: [], byId: {} }, statusTable)
		const pendingView = internals.sessionStatusView('s-pending', { ids: [], byId: {} }, statusTable)
		const runView = internals.sessionStatusView('s-run', { ids: [], byId: {} }, statusTable)
		check('session status parity: pending, running and unread',
			pendingView.state === 'pending' && runView.state === 'running' && unreadView.state === 'done'
				&& internals.sessionColorOfState(unreadView.state) === '#4ade80',
			`${pendingView.state} / ${runView.state} / ${unreadView.state}`)

		const paritySessions = { ids: [], byId: {} }
		const otherPending = internals.sessionStatusView('s-a', paritySessions, new Map([
			['s-a', { running: false, pendingInteraction: { kind: 'custom' }, completionUnread: true, completionFailed: false }],
		]))
		check('a non-listed pending kind keeps the unread session green',
			otherPending.state === 'done' && internals.sessionColorOfState(otherPending.state) === '#4ade80',
			otherPending.state)
		const rowRunning = internals.sessionStatusView('s-a',
			{ ids: ['s-a'], byId: { 's-a': { id: 's-a', running: true } } },
			new Map([['s-a', { running: undefined, pendingInteraction: undefined, completionUnread: true, completionFailed: false }]]))
		check('status running falls back to the session row and outranks unread',
			rowRunning.state === 'running' && internals.sessionColorOfState(rowRunning.state) === '#60a5fa',
			rowRunning.state)
		const childRunning = internals.sessionStatusView('s-a',
			{
				ids: ['s-a'],
				byId: { 's-a': { id: 's-a', running: false }, 's-child': { id: 's-child', running: true } },
				projectionsBySession: { 's-a': { values: { subagentCatalog: [{ id: 's-child' }] } } },
			},
			new Map([['s-a', { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }]]))
		check('a running child subagent shows ongoing like the sidebar',
			childRunning.state === 'running' && internals.sessionColorOfState(childRunning.state) === '#60a5fa' && childRunning.runningSubagents === 1,
			childRunning.state)

		const sharedTasks = [
			{ path: 'Tasks/A.md', title: '任务 A', status: 'open', customProperties: { dsh_sessions: ['s-shared'] } },
			{ path: 'Tasks/B.md', title: '任务 B', status: 'open', customProperties: { dsh_sessions: ['s-shared'] } },
		]
		const sharedScene = internals.buildScene3D(makeSceneGraph(sharedTasks), internals.indexTasksBySession(sharedTasks, []), statuses, 800, 600)
		const sharedSession = sharedScene.sessions.get('s:s-shared')
		check('shared session drawn once with two anchors',
			sharedScene.sessions.size === 1 && sharedSession !== undefined && sharedSession.anchors.length === 2,
			`${sharedScene.sessions.size} session / ${sharedSession?.anchors.length ?? 0} anchors`)
	}

if (typeof internals.taskSessionGlowState === 'function') {
	const sessions = {
		ids: ['s-tie-done', 's-tie-run', 's-run', 's-pending', 's-failed', 's-idle', 's-archived'],
		byId: {
			's-old-run': { id: 's-old-run', updatedAt: 10 },
			's-new-done': { id: 's-new-done', updatedAt: 30 },
			's-run': { id: 's-run', updatedAt: 20 },
			's-pending': { id: 's-pending', updatedAt: 40 },
			's-failed': { id: 's-failed', updatedAt: 50 },
			's-idle': { id: 's-idle', updatedAt: 60 },
			's-archived': { id: 's-archived', updatedAt: 99 },
			's-tie-done': { id: 's-tie-done', updatedAt: 7 },
			's-tie-run': { id: 's-tie-run', updatedAt: 7 },
		},
	}
	const glowStatus = new Map([
		['s-old-run', { running: true, completionUnread: false, completionFailed: false }],
		['s-new-done', { running: false, completionUnread: true, completionFailed: false }],
		['s-run', { running: true, completionUnread: false, completionFailed: false }],
		['s-pending', { running: false, pendingInteraction: { kind: 'approval' }, completionUnread: false, completionFailed: false }],
		['s-failed', { running: false, completionUnread: true, completionFailed: true }],
		['s-idle', { running: false, completionUnread: false, completionFailed: false }],
		['s-archived', { running: true, completionUnread: false, completionFailed: false }],
		['s-tie-done', { running: false, completionUnread: true, completionFailed: false }],
		['s-tie-run', { running: true, completionUnread: false, completionFailed: false }],
	])
	const taskOf = (ids) => ({ path: 'Tasks/Glow.md', title: '光晕测试', status: 'open', customProperties: { dsh_sessions: ids } })
	check('latest running session makes task card breathe',
		internals.taskSessionGlowState(taskOf(['s-run']), sessions, glowStatus, []) === 'running')
	check('latest unread-done session wins over older running',
		internals.taskSessionGlowState(taskOf(['s-old-run', 's-new-done']), sessions, glowStatus, []) === 'done')
	check('latest pending and failed states win',
		internals.taskSessionGlowState(taskOf(['s-run', 's-pending']), sessions, glowStatus, []) === 'pending'
			&& internals.taskSessionGlowState(taskOf(['s-new-done', 's-failed']), sessions, glowStatus, []) === 'failed')
	check('active session outranks a newer idle session',
		internals.taskSessionGlowState(taskOf(['s-old-run', 's-idle']), sessions, glowStatus, []) === 'running'
			&& internals.taskSessionGlowState(taskOf(['s-new-done', 's-idle']), sessions, glowStatus, []) === 'done')
	check('task with only idle sessions stays unlit',
		internals.taskSessionGlowState(taskOf(['s-idle']), sessions, glowStatus, []) === '')
	check('archived sessions do not drive task card glow',
		internals.taskSessionGlowState(taskOf(['s-run', 's-archived']), sessions, glowStatus, ['s-archived']) === 'running')
	check('same updatedAt falls back to session list order',
		internals.sessionIdsOf(taskOf('s-run')).join(',') === 's-run'
			&& internals.latestTaskSessionId(taskOf(['s-tie-run', 's-tie-done']), sessions, []) === 's-tie-done'
			&& internals.taskSessionGlowState(taskOf(['s-tie-run', 's-tie-done']), sessions, glowStatus, []) === 'done')
	check('idle state maps to no glow',
		internals.sessionGlowOfState('idle') === '' && internals.sessionGlowOfState('failed') === 'failed')

	const kanbanTasks = [
		{ path: 'Tasks/Run.md', title: '执行中卡片', status: 'open', customProperties: { dsh_sessions: ['s-old-run', 's-new-done'] } },
		{ path: 'Tasks/Pending.md', title: '待审核卡片', status: 'open', customProperties: { dsh_sessions: ['s-pending'] } },
		{ path: 'Tasks/Failed.md', title: '失败卡片', status: 'open', customProperties: { dsh_sessions: ['s-failed'] } },
		{ path: 'Tasks/Idle.md', title: '空闲卡片', status: 'open', customProperties: { dsh_sessions: ['s-idle'] } },
		{ path: 'Tasks/UnreadWithNewerIdle.md', title: '未读后建空闲', status: 'open', customProperties: { dsh_sessions: ['s-new-done', 's-idle'] } },
	]
	const kanbanHtml = renderToStaticMarkup(React.createElement(internals.KanbanView, {
		tasks: kanbanTasks,
		statuses: [{ value: 'open', color: '#808080' }],
		selectedPath: '',
		onOpen() {},
		onMove() {},
		movingPath: '',
		sessions,
		sessionStatus: glowStatus,
		archivedIds: [],
	}))
	const cardGlows = [...kanbanHtml.matchAll(/class="tng-card"[^>]*data-glow="([^"]+)"/g)].map((match) => match[1])
	check('kanban cards carry latest session glow attributes',
		cardGlows.join(',') === 'done,pending,failed,done',
		cardGlows.join(',') || 'none')
}

if (typeof internals.GraphOverview === 'function') {
	const overviewTasks = [
		{ path: 'Tasks/OverviewA.md', title: '2026-12-19-关系枢纽任务', status: 'open', customProperties: { dsh_sessions: ['s-hub'] } },
		{ path: 'Tasks/OverviewB.md', title: '子任务 B', status: 'done', projects: ['[[Tasks/OverviewA]]'] },
	]
	const overviewHtml = renderToStaticMarkup(React.createElement(internals.GraphOverview, {
		tasks: overviewTasks,
		statuses: [{ value: 'open', color: '#808080' }, { value: 'done', color: '#00aa00' }],
		index: internals.buildIndex(overviewTasks),
		archivedIds: [],
		onSelect() {},
	}))
	check('graph overview shows stats, hubs and interaction hints',
		overviewHtml.includes('任务关系图谱') && overviewHtml.includes('连接枢纽')
			&& overviewHtml.includes('class="tng-hub"') && overviewHtml.includes('关系枢纽任务')
			&& overviewHtml.includes('拖拽空白旋转视角') && overviewHtml.includes('点击空白取消聚焦'),
		overviewHtml.slice(0, 100))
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

	// 状态决定圈层：进行中在最内圈，其次延迟、未开始，已完成的在最外圈。
	const tiered = [
		{ id: 'running' }, { id: 'delayed' }, { id: 'open' }, { id: 'done' },
	]
	const tierMap = new Map([['running', 0], ['delayed', 1], ['open', 2], ['done', 3]])
	const zeroDepths = new Map(tiered.map((node) => [node.id, 0]))
	const tieredPositions = internals.layoutGraph(tiered, [], 900, 700, zeroDepths, { spacing: 40, tierOf: tierMap })
	const tierRadius = (id) => {
		const index = tiered.findIndex((node) => node.id === id)
		return Math.hypot(tieredPositions[index].x - 450, tieredPositions[index].y - 350)
	}
	check('completed tasks sit on the outermost ring',
		tierRadius('running') < tierRadius('delayed') && tierRadius('delayed') < tierRadius('open')
			&& tierRadius('open') < tierRadius('done'),
		['running', 'delayed', 'open', 'done'].map((id) => `${id}=${tierRadius(id).toFixed(0)}`).join(' < '))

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
	check('task status sets the ring tier with completed outermost', tiers.join(',') === '3,0,1,2,2', tiers.join(','))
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

if (typeof internals.taskSessionSwitchRows === 'function') {
	const sessions = {
		ids: ['s-old', 's-current', 's-other', 's-archived'],
		byId: {
			's-old': { displayTitle: '旧会话', updatedAt: 1 },
			's-current': { displayTitle: '当前会话', updatedAt: 3 },
			's-other': { displayTitle: '另一会话', updatedAt: 2 },
			's-archived': { displayTitle: '归档会话', updatedAt: 4 },
		},
	}
	const status = new Map([
		['s-current', { running: true, completionUnread: false, completionFailed: false }],
		['s-old', { running: false, completionUnread: true, completionFailed: false }],
		['s-other', { running: false, completionUnread: false, completionFailed: false }],
	])
	const rows = internals.taskSessionSwitchRows(
		['s-old', 's-current', 's-other', 's-archived', 's-deleted'],
		's-current', sessions, status, ['s-archived'],
	)
	check('task view session switcher filters and orders related sessions',
		rows.map((row) => row.id).join(',') === 's-current,s-old,s-other'
			&& rows[0].current === true && rows[0].canUnbind === false && rows[0].state === 'running' && rows[0].color === '#60a5fa'
			&& rows[1].state === 'done' && rows[1].color === '#4ade80' && rows[1].canUnbind === true
			&& rows[2].state === 'idle' && rows[2].title === '另一会话' && rows[2].canUnbind === true,
		rows.map((row) => `${row.id}:${row.state}`).join(','))
	const fallback = internals.taskSessionSwitchRows(['missing-current'], 'missing-current', { ids: [], byId: {} }, new Map(), [])
	check('task view session switcher keeps current missing session as fallback',
		fallback.length === 1 && fallback[0].id === 'missing-current'
			&& fallback[0].title === 'missing-current' && fallback[0].current === true && fallback[0].canUnbind === false,
		JSON.stringify(fallback))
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

if (typeof internals.requestGraphTask === 'function' && typeof internals.takePendingGraphTask === 'function') {
	internals.requestGraphTask('Tasks/focus.md')
	const pending = internals.takePendingGraphTask()
	check('graph task request is consumed once',
		pending === 'Tasks/focus.md' && internals.takePendingGraphTask() === '',
		`${pending} -> ${internals.takePendingGraphTask()}`)
}

const components = new Map()
const componentSpecs = new Map()
let selectedPanel = ''
const clientCtx = {
	effect(fn) { fn(); return { dispose: async () => {} } },
	slots: {
		inject(key, callback) {
			const effect = callback()
			return () => { if (typeof effect === 'function') effect() }
		},
		register(spec, component) {
			componentSpecs.set(`${spec.name}:${spec.key ?? spec.id ?? ''}`, spec)
			components.set(`${spec.name}:${spec.key ?? spec.id ?? ''}`, component)
			return () => {}
		},
	},
	sidebarRightTabs: { register: () => () => {} },
	sidebarRight: { openTab() {}, openResource() {}, mounted: { getSnapshot: () => undefined } },
	layout: { selectPanel(id) { selectedPanel = id } },
	uiWorkspace: { openSession() {}, startSession() {} },
	sessions: { list: { getSnapshot: () => ({ ids: [], byId: {} }), subscribe: () => () => {} } },
	workspaces: { list: { getSnapshot: () => ({ items: [] }) }, create: async () => ({ workspaceId: 'w1' }) },
}

try {
	plugin.apply(clientCtx)
	check('client apply ran', components.size >= 2, [...components.keys()].join(','))
	const taskViewSpec = componentSpecs.get('conversation.view:tasknotes-task')
	const taskViewInjected = typeof taskViewSpec?.inject === 'function' ? taskViewSpec.inject('verify-session') : undefined
	check('task view injects session unbind action', typeof taskViewInjected?.unbindSession === 'function',
		Object.keys(taskViewInjected ?? {}).join(','))
	taskViewInjected?.openGraph?.('Tasks/focus.md')
	check('task view opens graph with task selected',
		selectedPanel === 'taskgraph' && internals.takePendingGraphTask() === 'Tasks/focus.md',
		`${selectedPanel}/${internals.takePendingGraphTask()}`)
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
