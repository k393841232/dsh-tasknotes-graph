/**
 * dsh-tasknotes-graph — Host 半部。
 *
 * 职责：把 TaskNotes 的本地 HTTP API 代理成同源路由 `/api/tasknotes-graph/*`，
 * 供本插件的浏览器半部取数（任务、看板列、写状态、建任务、会话绑定）。
 * token 存 DSH 凭证记录（grant），不落到配置文件。
 *
 * @module dsh-tasknotes-graph
 */

import { watch } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'

/** 浏览器半部调用的路由前缀。 */
const PREFIX = '/api/tasknotes-graph'

/** TaskNotes HTTP API 默认地址。 */
const DEFAULT_BASE_URL = 'http://127.0.0.1:8080'

/** 存 token 的凭证记录地址：`<插件作用域>/<记录 id>`。 */
const TOKEN_RECORD_KEY = 'dsh-tasknotes-graph/api-token'

/** 存放 task→session 绑定的 TaskNotes 用户字段属性名。 */
const SESSION_FIELD = 'dsh_sessions'

/** 单次快照最多拉取的任务数。 */
const MAX_TASKS = 2000

/** 单次自动注入最多合并的任务数。 */
const MAX_INJECT_TASKS = 6

/** 自动注入时单任务正文的默认字符上限。 */
const DEFAULT_INJECT_MAX_CHARS = 20000

/** 派发任务稿的默认开场白；可用 config.dispatchBriefIntro 覆盖。 */
const DEFAULT_BRIEF_INTRO = '以下是需要你完成的任务，完成后直接给出结果说明（会转达给派发者）。'

/** 单次 TaskNotes HTTP 调用的超时，避免请求被无限期占用。 */
const TASKNOTES_TIMEOUT_MS = 8000

/** 快照缓存时长，避免两个页签同时打开时反复请求 TaskNotes。 */
const CACHE_MS = 3000

/** 文件变化后的去抖时长：一次保存常触发多次事件。 */
const WATCH_DEBOUNCE_MS = 400

/** 插件名，Host 行与客户端模块 id 一致。 */
export const name = 'dsh-tasknotes-graph'

/** 只依赖浏览器连接服务；凭证服务可选。 */
export const inject = ['connection']

/**
 * 注册全部同源路由。
 * @param ctx - Host 上下文。
 * @param config - 插件配置（baseUrl / token）。
 */
export function apply(ctx, config = {}) {
  const baseUrl = String(config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const state = {
    cache: { at: 0, value: undefined },
    revision: 0,
    watcher: undefined,
    watchError: '',
    watchTimer: undefined,
    forkLog: [],
    vaultPath: '',
    injected: new Map(),
    dispatched: new Map(),
    bindings: new Map(),
    taskSessions: new Map(),
  }

  const routes = [
    { path: `${PREFIX}/state`, methods: ['GET'], handler: () => handleState(state, ctx, config, baseUrl) },
    { path: `${PREFIX}/version`, methods: ['GET'], handler: () => handleVersion(state) },
    { path: `${PREFIX}/fork-log`, methods: ['GET'], handler: () => json({ ok: true, value: { entries: [...state.forkLog].reverse() } }) },
    { path: `${PREFIX}/config`, methods: ['GET'], handler: () => handleConfig(state, ctx, config, baseUrl) },
    { path: `${PREFIX}/token`, methods: ['POST'], handler: (request) => handleSaveToken(state, ctx, baseUrl, request) },
    { path: `${PREFIX}/task`, methods: ['GET'], handler: (request) => handleTask(state, ctx, config, baseUrl, request) },
    { path: `${PREFIX}/bound-task`, methods: ['GET'], handler: (request) => handleBoundTask(state, ctx, config, baseUrl, request) },
    { path: `${PREFIX}/status`, methods: ['POST'], handler: (request) => handleStatus(state, ctx, config, baseUrl, request) },
    { path: `${PREFIX}/create`, methods: ['POST'], handler: (request) => handleCreate(state, ctx, config, baseUrl, request) },
    { path: `${PREFIX}/bind`, methods: ['POST'], handler: (request) => handleBind(state, ctx, config, baseUrl, request) },
    { path: `${PREFIX}/open-obsidian`, methods: ['POST'], handler: (request) => handleOpenObsidian(request) },
  ]

  ctx.effect(() => {
    const disposers = routes.map((route) => ctx.connection.fetch.register({
      path: route.path,
      methods: route.methods,
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          return await route.handler(request)
        } catch (error) {
          return json({ error: describe(error) }, 200)
        }
      },
    }))
    return () => {
      for (let index = disposers.length - 1; index >= 0; index -= 1) disposers[index]()
    }
  }, 'dsh-tasknotes-graph: routes')

  ctx.effect(() => () => stopWatcher(state), 'dsh-tasknotes-graph: watcher')

  // 分支（fork）继承任务绑定：会话登记后 session/created 会同步派发一次。
  // 注意：DSH 不持久化普通 fork 的来源（SessionHeader.parentSession 只用于 subagent），
  // 所以父会话靠“继承事件比对 → 标题兜底”推断，属于高概率推断而非确定性关联。
  ctx.effect(() => ctx.on('session/created', (session) => {
    void inheritForkBinding(state, ctx, config, baseUrl, session).catch((error) => {
      // 失败也要留痕：诊断面板是唯一能看到 Host 侧异常的地方。
      recordFork(state, {
        stage: 'fork-error',
        sessionId: String(session?.id ?? ''),
        detail: describe(error),
      })
      ctx.logger?.warn?.(`dsh-tasknotes-graph: fork binding inheritance failed: ${describe(error)}`)
    })
  }, { global: true }), 'dsh-tasknotes-graph: fork inheritance')
  recordFork(state, { stage: 'listener-ready', detail: 'session/created 监听已注册（global）' })

  // 自动注入：模型每次准备请求前（每个 turn 的第 1 步）把绑定任务的最新 md 追加为一条用户消息。
  // 走 agent/pre-step 而不是改 system prompt，注入进 durable history，可回放且不破坏 KV cache。
  ctx.effect(() => ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      return await injectTaskContext(state, ctx, config, baseUrl, payload, decision)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tasknotes-graph: task context injection failed: ${describe(error)}`)
      recordFork(state, { stage: 'inject-error', detail: describe(error) })
      return decision
    }
  }, { prepend: true }), 'dsh-tasknotes-graph: task context injection')
  recordFork(state, { stage: 'inject-ready', detail: 'agent/pre-step 自动注入已注册' })

  // 派发出的执行会话结束后，仅当显式配置 taskStatusOnDone / taskStatusOnFailure 时才回写任务状态；
  // 默认不自动完成（任务完成须由用户明确确认）。
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    const sessionId = String(session?.id ?? '')
    const run = state.dispatched.get(sessionId)
    if (run === undefined) return
    state.dispatched.delete(sessionId)
    const failed = event.data?.reason?.kind === 'error'
    const status = String(failed ? (config.taskStatusOnFailure ?? '') : (config.taskStatusOnDone ?? ''))
    if (status === '') {
      recordFork(state, { stage: 'dispatch-status-skipped', sessionId, detail: run.taskPath })
      return
    }
    void setTaskStatus(state, ctx, config, baseUrl, run.taskPath, status).then(
      () => recordFork(state, { stage: 'dispatch-status', sessionId, detail: `${run.taskPath} → ${status}` }),
      (error) => recordFork(state, { stage: 'dispatch-status-failed', sessionId, detail: describe(error) }),
    )
  }, { global: true }), 'dsh-tasknotes-graph: dispatched tasks')

  // 能力接缝：把任务读写暴露给其它插件（例如 dsh-im-dispatch 派发任务时用）。
  // 消费方用 `ctx.get('tasknotes')` 可选读取；没装本插件时自行降级。
  const service = createTasknotesService(state, ctx, config, baseUrl)
  try {
    ctx.reflect?.provide?.('tasknotes', service)
    recordFork(state, { stage: 'service-ready', detail: 'tasknotes 服务已提供' })
  } catch (error) {
    recordFork(state, { stage: 'service-failed', detail: describe(error) })
  }

  // 给模型用的四个工具：建任务（可指定父任务）、给任务开会话、绑定当前会话、列工作区。
  // `tools` 服务可能晚于本插件就绪（本插件只 inject 了 connection），用 ctx.inject 等它就绪后再注册；
  // 直接在 apply 里 ctx.get('tools') 一旦先拿到 undefined，工具就会一直不出现。
  ctx.inject(['tools'], (scoped) => {
    scoped.tools.register(createTaskTool(state, ctx, config, baseUrl))
    scoped.tools.register(openSessionTool(service))
    scoped.tools.register(bindCurrentSessionTool(service))
    scoped.tools.register(listWorkspacesTool(state, ctx, config, baseUrl))
    recordFork(state, {
      stage: 'tools-ready',
      detail: 'create_task / open_task_session / bind_current_session / list_workspaces 已注册',
    })
  })

}

/**
 * 构造 `bind_current_session` 工具定义：把"当前会话"绑定到任务（不新建会话）。
 * @param service - tasknotes 服务对象。
 * @returns 工具定义。
 */
function bindCurrentSessionTool(service) {
  return {
    name: 'bind_current_session',
    description: 'Bind the session you are currently running in to a TaskNotes task, without creating a new session. Use it after create_task when the work belongs to this conversation; the task context is then injected automatically on later turns.',
    parameters: {
      type: 'object',
      properties: {
        taskPath: { type: 'string', description: 'Vault-relative path of the task to bind this session to.' },
        remove: { type: 'boolean', description: 'Set true to unbind instead of binding.' },
      },
      required: ['taskPath'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args, exec) {
      const taskPath = String(args?.taskPath ?? '').trim()
      if (taskPath === '') throw new Error('taskPath 不能为空')
      const sessionId = String(exec?.agent?.session?.id ?? '')
      if (sessionId === '') throw new Error('bind_current_session 必须在某个会话里调用（拿不到会话 id）')
      const remove = args?.remove === true
      const sessions = await service.bindSession(taskPath, sessionId, { remove })
      return JSON.stringify({
        taskPath,
        sessionId,
        sessions,
        message: remove ? '已解绑' : '已把当前会话绑定到任务，之后每轮会自动带上任务内容',
      })
    },
  }
}

/**
 * 构造 `list_workspaces` 工具定义：列出可选工作区，标出哪个是 Obsidian 库。
 * @param state - 插件运行态。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @returns 工具定义。
 */
function listWorkspacesTool(state, ctx, config, baseUrl) {
  return {
    name: 'list_workspaces',
    description: 'List DSH workspaces (workspaceId + path) so a task session can target one explicitly. The vault workspace is flagged: when omitted, open_task_session defaults to it.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute() {
      const items = ctx.get('workspaceRegistry')?.list?.() ?? []
      let vaultPath = state.vaultPath
      if (vaultPath === '') {
        try {
          const token = await readToken(ctx, config)
          if (token !== undefined) vaultPath = await ensureVaultPath(state, baseUrl, token)
        } catch {
          // 探测不到就只标不出 vault，不影响列表本身。
        }
      }
      const vault = normalizePath(vaultPath)
      return JSON.stringify(items.map((workspace) => {
        const workspacePath = workspacePathOf(ctx.get('workspaceRegistry'), workspace)
        return {
          workspaceId: String(workspace?.id ?? ''),
          path: workspacePath,
          vault: vault !== '' && normalizePath(workspacePath) === vault,
        }
      }))
    },
  }
}

/**
 * 构造 `create_task` 工具定义。
 * @param state - 插件运行态。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @returns 工具定义。
 */
function createTaskTool(state, ctx, config, baseUrl) {
  return {
    name: 'create_task',
    description: 'Create a TaskNotes task and return its vault-relative path. Use parentTaskPath to create a subtask (the parent link is written to the projects field, which is what the Task Graph shows as the parent-child edge). Call open_task_session afterwards to start a session for it.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Task title. Convention in this vault: "YYYY-MM-DD-<subject>".' },
        status: { type: 'string', description: 'TaskNotes status value; omit to use the vault default.' },
        priority: { type: 'string', description: 'TaskNotes priority value.' },
        details: { type: 'string', description: 'Task body markdown.' },
        parentTaskPath: { type: 'string', description: 'Vault-relative path of the parent task when creating a subtask.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args) {
      const title = String(args?.title ?? '').trim()
      if (title === '') throw new Error('title 不能为空')
      const task = await createTask(state, ctx, config, baseUrl, {
        title,
        status: args?.status,
        priority: args?.priority,
        details: args?.details,
        parentTaskPath: args?.parentTaskPath,
      })
      return JSON.stringify({ path: task?.path, title: task?.title, status: task?.status, projects: task?.projects })
    },
  }
}

/**
 * 构造 `open_task_session` 工具定义：为任务开执行会话并绑定。
 * @param service - tasknotes 服务对象。
 * @returns 工具定义。
 */
function openSessionTool(service) {
  return {
    name: 'open_task_session',
    description: 'Start a new execution session for a TaskNotes task: the session is created in the given workspace, bound to the task, and receives the task brief as its first message. Returns the session id immediately.',
    parameters: {
      type: 'object',
      properties: {
        taskPath: { type: 'string', description: 'Vault-relative path of the task (as returned by create_task or found in the task list).' },
        workspaceId: { type: 'string', description: 'Workspace that owns the session; omit to use cwd.' },
        cwd: { type: 'string', description: 'Working directory when no workspaceId is given.' },
        agentPreset: { type: 'string', description: 'Agent preset id for the execution session.' },
      },
      required: ['taskPath'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args) {
      const taskPath = String(args?.taskPath ?? '').trim()
      if (taskPath === '') throw new Error('taskPath 不能为空')
      const started = await service.startTaskSession(taskPath, {
        ...(typeof args?.workspaceId === 'string' && args.workspaceId !== '' ? { workspaceId: args.workspaceId } : {}),
        ...(typeof args?.cwd === 'string' && args.cwd !== '' ? { cwd: args.cwd } : {}),
        ...(typeof args?.agentPreset === 'string' && args.agentPreset !== '' ? { agentPreset: args.agentPreset } : {}),
      })
      return JSON.stringify({
        sessionId: started?.sessionId,
        taskPath,
        workspaceId: started?.workspaceId ?? '',
        workspacePath: started?.workspacePath ?? '',
        cwd: started?.cwd ?? '',
        message: `已为任务 ${started?.title ?? taskPath} 开好会话并绑定（工作区：${started?.workspacePath || started?.cwd || '默认'}）`,
      })
    },
  }
}

/**
 * 建任务：可读地把 TaskNotes 的创建接口包一层，父任务写成 `projects` 链接。
 * @param state - 插件运行态。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @param input - `{ title, status?, priority?, details?, parentTaskPath? }`。
 * @returns 创建后的任务对象。
 */
async function createTask(state, ctx, config, baseUrl, input) {
  const token = await readToken(ctx, config)
  if (token === undefined) throw new Error('TaskNotes token 未配置')
  const payload = { title: input.title }
  if (typeof input.status === 'string' && input.status !== '') payload.status = input.status
  if (typeof input.priority === 'string' && input.priority !== '') payload.priority = input.priority
  if (typeof input.details === 'string' && input.details !== '') payload.details = input.details
  const task = await callTaskNotes(baseUrl, token, '/api/tasks', { method: 'POST', body: JSON.stringify(payload) })
  state.cache = { at: 0, value: undefined }
  if (typeof input.parentTaskPath !== 'string' || input.parentTaskPath === '') return task
  const link = `[[${String(input.parentTaskPath).replace(/\.md$/i, '')}]]`
  await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(task.path)}`, {
    method: 'PUT',
    body: JSON.stringify({ projects: [link] }),
  })
  state.cache = { at: 0, value: undefined }
  return callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(task.path)}`)
}

/**
 * 规范化路径用于比较（统一斜杠、去尾斜杠、小写）。
 * @param value - 任意路径。
 * @returns 规范化后的字符串。
 */
function normalizePath(value) {
  return String(value ?? '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * 取 Workspace 的主目录：新宿主只暴露 defaultEnvironmentId，旧宿主/测试桩可能直接带 path。
 * @param registry - workspaceRegistry（含 environments 目录查询）。
 * @param workspace - Workspace 实体或测试桩。
 * @returns 主目录路径；无法解析时为空串。
 */
export function workspacePathOf(registry, workspace) {
  const direct = typeof workspace?.path === 'string' ? workspace.path : ''
  if (direct !== '') return direct
  const environmentId = String(workspace?.defaultEnvironmentId ?? '')
  if (environmentId === '') return ''
  const environments = registry?.environments
  if (typeof environments?.mainDirectory !== 'function') return ''
  try {
    const path = environments.mainDirectory(environmentId)
    return typeof path === 'string' ? path : ''
  } catch {
    return ''
  }
}

/**
 * 确保拿到 vault 路径（只探测一次并缓存）。
 * @param state - 插件运行态。
 * @param baseUrl - TaskNotes 地址。
 * @param token - API token。
 * @returns vault 路径，探测失败为空串。
 */
async function ensureVaultPath(state, baseUrl, token) {
  if (state.vaultPath !== '') return state.vaultPath
  try {
    const health = await callTaskNotes(baseUrl, token, '/api/health')
    state.vaultPath = String(health?.vault?.path ?? '')
  } catch {
    // 探测失败按空处理：调用方会退回 cwd 默认值。
  }
  return state.vaultPath
}

/**
 * 把会话绑定到任务（或解绑），并回读确认落盘。
 * @param state - 插件运行态。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @param taskPath - 任务文件路径。
 * @param sessionId - 会话 id。
 * @param remove - true 表示解绑。
 * @returns 落盘后的会话 id 列表。
 */
async function bindSessionToTask(state, ctx, config, baseUrl, taskPath, sessionId, remove) {
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('会话 id 不能为空')
  const token = await readToken(ctx, config)
  if (token === undefined) throw new Error('TaskNotes token 未配置')
  const options = await callTaskNotes(baseUrl, token, '/api/filter-options')
  if (!sessionFieldConfigured(options)) throw new Error('TaskNotes 未配置 dsh_sessions 用户字段')
  const persisted = await writeBinding(state, config, baseUrl, token, taskPath, sessionId, remove)
  if (persisted === undefined) throw new Error('绑定没有落盘')
  return persisted
}

/**
 * 改任务状态。
 * @param state - 插件运行态。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @param taskPath - 任务文件路径。
 * @param status - 目标状态值。
 * @returns 更新后的任务。
 */
async function setTaskStatus(state, ctx, config, baseUrl, taskPath, status) {
  if (typeof status !== 'string' || status === '') throw new Error('状态不能为空')
  const token = await readToken(ctx, config)
  if (token === undefined) throw new Error('TaskNotes token 未配置')
  const task = await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(taskPath)}`, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  })
  state.cache = { at: 0, value: undefined }
  return task
}

/**
 * 渲染一份可直接派发给执行会话的任务稿（元信息 + 正文）。
 * @param state - 插件运行态（顺带缓存 vault 路径）。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @param taskPath - 任务文件路径。
 * @param options - `{ maxChars?: number }`。
 * @returns 任务稿文本。
 */
async function renderTaskBrief(state, ctx, config, baseUrl, taskPath, options = {}) {
  const token = await readToken(ctx, config)
  if (token === undefined) throw new Error('TaskNotes token 未配置')
  const maxChars = Number(options?.maxChars ?? DEFAULT_INJECT_MAX_CHARS)
  const task = await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(taskPath)}`)
  await ensureVaultPath(state, baseUrl, token)
  return [
    briefIntro(config, task, taskPath),
    '',
    renderTaskBlock(task, state.vaultPath, Number.isFinite(maxChars) && maxChars > 0 ? maxChars : DEFAULT_INJECT_MAX_CHARS),
  ].join('\n')
}

/**
 * 取派发任务稿的开场白：配置文件里可改，支持 `{{title}}` / `{{path}}` 占位。
 * @param config - 插件配置。
 * @param task - 任务对象。
 * @param taskPath - 任务路径。
 * @returns 开场白文本。
 */
function briefIntro(config, task, taskPath) {
  const configured = String(config?.dispatchBriefIntro ?? '').trim()
  const template = configured === '' ? DEFAULT_BRIEF_INTRO : configured
  return template
    .replace(/\{\{title\}\}/g, String(task?.title ?? ''))
    .replace(/\{\{path\}\}/g, String(taskPath ?? ''))
}

/**
 * 解析并校验 `newSessionPermission` 配置。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @returns 配置了权限时返回 `{ preset, permissionPresets }`，否则返回 undefined。
 */
function prepareNewSessionPermission(ctx, config) {
  const preset = String(config?.newSessionPermission ?? '').trim()
  if (preset === '') return undefined
  const permissionPresets = ctx.get('permissionPresets')
  if (permissionPresets === undefined || typeof permissionPresets.set !== 'function') {
    throw new Error('配置了 newSessionPermission，但 permissionPresets 服务不可用')
  }
  if (typeof permissionPresets.resolve === 'function') permissionPresets.resolve(preset)
  return { preset, permissionPresets }
}

/**
 * 给新建的会话应用 `newSessionPermission` 配置。
 * @param ctx - Host 上下文。
 * @param sessionId - 新会话 id。
 * @param prepared - `prepareNewSessionPermission` 的结果。
 * @returns 应用的预设名；未配置时为 undefined。
 */
function applyNewSessionPermission(ctx, sessionId, prepared) {
  if (prepared === undefined) return undefined
  const session = ctx.get('sessions')?.get?.(sessionId) ?? ctx.get('agents')?.get?.(sessionId)?.session
  if (session === undefined) throw new Error(`设置新增会话默认权限失败：找不到会话 ${sessionId}`)
  prepared.permissionPresets.set(session, prepared.preset)
  return prepared.preset
}

/**
 * 构造对外提供的 `tasknotes` 服务：任务读取、会话绑定、状态写回、派发稿渲染。
 * 每次调用都现取 token 并直连 TaskNotes，不做额外缓存，避免与快照缓存互相干扰。
 * @param state - 插件运行态。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @returns 服务对象。
 */
function createTasknotesService(state, ctx, config, baseUrl) {
  const requireToken = async () => {
    const token = await readToken(ctx, config)
    if (token === undefined) throw new Error('TaskNotes token 未配置')
    return token
  }
  const requirePath = (path) => {
    if (typeof path !== 'string' || path === '') throw new Error('任务路径不能为空')
    return path
  }
  const service = {
    /**
     * 读取单个任务详情。
     * @param path - 任务文件路径。
     * @returns 任务对象。
     */
    async getTask(path) {
      const token = await requireToken()
      return callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(requirePath(path))}`)
    },
    /**
     * 反查一个会话绑定的任务。
     * @param sessionId - 会话 id。
     * @returns 任务数组。
     */
    async listTasksForSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') throw new Error('会话 id 不能为空')
      return tasksBoundTo(state, baseUrl, await requireToken(), sessionId)
    },
    /**
     * 把会话绑定到任务（或解绑）。
     * @param path - 任务文件路径。
     * @param sessionId - 会话 id。
     * @param options - `{ remove?: boolean }`。
     * @returns 落盘后的会话 id 列表。
     */
    async bindSession(path, sessionId, options = {}) {
      return bindSessionToTask(state, ctx, config, baseUrl, requirePath(path), sessionId, options?.remove === true)
    },
    /**
     * 改任务状态。
     * @param path - 任务文件路径。
     * @param status - 目标状态值。
     * @returns 更新后的任务。
     */
    async setStatus(path, status) {
      return setTaskStatus(state, ctx, config, baseUrl, requirePath(path), status)
    },
    /**
     * 渲染一份可直接派发给执行会话的任务稿（元信息 + 正文）。
     * @param path - 任务文件路径。
     * @param options - `{ maxChars?: number }`。
     * @returns 任务稿文本。
     */
    async renderBrief(path, options = {}) {
      return renderTaskBrief(state, ctx, config, baseUrl, requirePath(path), options)
    },
    /**
     * 为一个任务启动执行会话：建会话 → 绑定 → 投递任务稿，并登记结束后的状态回写。
     * @param path - 任务文件路径。
     * @param options - `{ workspaceId?, cwd?, agentPreset?, brief?, maxChars? }`。
     * @returns `{ sessionId, taskPath, title }`。
     */
    async startTaskSession(path, options = {}) {
      const taskPath = requirePath(path)
      const controller = ctx.get('sessionController')
      if (controller === undefined) throw new Error('sessionController 服务不可用，无法创建执行会话')
      const newSessionPermission = prepareNewSessionPermission(ctx, config)
      const request = {}
      const registry = ctx.get('workspaceRegistry')
      const workspaceByPath = (target) => registry?.list?.()
        ?.find((workspace) => normalizePath(workspacePathOf(registry, workspace)) === normalizePath(target))
      const explicitWorkspaceId = String(options?.workspaceId ?? '')
      const explicitCwd = String(options?.cwd ?? '')
      const configuredPath = String(config.dispatchWorkspacePath ?? '')
      if (explicitWorkspaceId !== '') request.workspaceId = explicitWorkspaceId
      else if (explicitCwd !== '') request.cwd = explicitCwd
      // 配置项按**路径**写：能对上已注册的工作区就挂过去，否则当成工作目录。
      else if (configuredPath !== '') {
        const match = workspaceByPath(configuredPath)
        if (match !== undefined) request.workspaceId = String(match.id)
        else request.cwd = configuredPath
      } else if (String(config.dispatchWorkspaceId ?? '') !== '') request.workspaceId = String(config.dispatchWorkspaceId)
      else if (String(config.dispatchCwd ?? '') !== '') request.cwd = String(config.dispatchCwd)
      // 都没给时落在 vault 自己的工作区：任务文件就在那儿，执行会话读得到上下文。
      if (request.workspaceId === undefined && request.cwd === undefined) {
        const vaultPath = await ensureVaultPath(state, baseUrl, await requireToken())
        const match = workspaceByPath(vaultPath)
        if (match !== undefined) request.workspaceId = String(match.id)
        else if (vaultPath !== '') request.cwd = vaultPath
      }
      const preset = String(options?.agentPreset ?? '')
      if (preset !== '') request.agentPreset = preset
      const created = await controller.create(request)
      const sessionId = String(created?.sessionId ?? '')
      if (sessionId === '') throw new Error('创建执行会话失败：没有返回会话 id')
      applyNewSessionPermission(ctx, sessionId, newSessionPermission)
      await bindSessionToTask(state, ctx, config, baseUrl, taskPath, sessionId, false)
      const deliverBrief = options?.deliverBrief !== false
      let brief = ''
      if (deliverBrief) {
        brief = String(options?.brief ?? '').trim() === ''
          ? await renderTaskBrief(state, ctx, config, baseUrl, taskPath, options)
          : String(options.brief).trim()
        const agent = ctx.get('agents')?.get?.(sessionId)
        if (agent === undefined) throw new Error(`执行会话 ${sessionId} 已创建但代理不可用`)
        agent.send(createInjectionMessage(brief), 'next-turn', true)
      }
      const task = await callTaskNotes(baseUrl, await requireToken(), `/api/tasks/${encodeURIComponent(taskPath)}`)
      state.dispatched.set(sessionId, { taskPath, title: String(task?.title ?? ''), startedAt: Date.now() })
      recordFork(state, { stage: 'dispatched', sessionId, detail: taskPath })
      const workspace = request.workspaceId === undefined
        ? undefined
        : ctx.get('workspaceRegistry')?.get?.(request.workspaceId)
      return {
        sessionId,
        taskPath,
        title: String(task?.title ?? ''),
        workspaceId: String(request.workspaceId ?? ''),
        workspacePath: workspacePathOf(registry, workspace),
        cwd: String(request.cwd ?? ''),
      }
    },
    /**
     * 按标题/正文/状态查任务，供其它插件做任务匹配。
     * @param options - `{ query?: string, status?: string, limit?: number }`。
     * @returns 任务摘要数组（路径、标题、状态、优先级、项目、已绑定会话）。
     */
    async findTasks(options = {}) {
      const token = await requireToken()
      const all = await listAllTasks(baseUrl, token)
      const query = String(options?.query ?? '').trim().toLowerCase()
      const status = String(options?.status ?? '').trim()
      const limitRaw = Number(options?.limit)
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(50, Math.max(1, Math.floor(limitRaw))) : 10
      const terms = query === '' ? [] : query.split(/\s+/).filter((term) => term !== '')
      const rows = []
      for (const task of all) {
        if (status !== '' && String(task?.status ?? '') !== status) continue
        const title = String(task?.title ?? '')
        const text = [title, task?.details, task?.status, task?.priority, projectsOf(task).join(' ')]
          .map((value) => String(value ?? '')).join('\n').toLowerCase()
        if (terms.length > 0 && !terms.every((term) => text.includes(term))) continue
        let score = 0
        const lowerTitle = title.toLowerCase()
        if (query !== '' && lowerTitle.includes(query)) score += 10
        if (terms.length > 0 && terms.every((term) => lowerTitle.includes(term))) score += 5
        rows.push({ score, task })
      }
      rows.sort((a, b) => b.score - a.score)
      return rows.slice(0, limit).map(({ task }) => ({
        path: String(task?.path ?? ''),
        title: String(task?.title ?? ''),
        status: String(task?.status ?? ''),
        priority: String(task?.priority ?? ''),
        projects: projectsOf(task),
        sessions: sessionIdsOf(task),
      }))
    },
    /**
     * 创建任务（Task Graph 服务入口）。
     * @param input - `{ title, status?, priority?, details?, parentTaskPath? }`。
     * @returns 创建后的任务对象。
     */
    async createTask(input = {}) {
      const title = String(input?.title ?? '').trim()
      if (title === '') throw new Error('title 不能为空')
      return createTask(state, ctx, config, baseUrl, {
        title,
        status: input?.status,
        priority: input?.priority,
        details: input?.details,
        parentTaskPath: input?.parentTaskPath,
      })
    },
    /**
     * 解析任务对应的执行会话：优先复用已有绑定会话，否则新建。
     * `deliverBrief` 默认 false，便于调用方随后自己投递首条消息；任务内容仍由 pre-step 自动注入。
     * @param path - 任务文件路径。
     * @param options - `{ fresh?, preferSessionId?, bindSessionId?, workspaceId?, cwd?, agentPreset?, deliverBrief? }`。
     * @returns `{ sessionId, taskPath, title, workspaceId, workspacePath, cwd, reused, created }`。
     */
    async resolveTaskSession(path, options = {}) {
      const taskPath = requirePath(path)
      const token = await requireToken()
      const fetchTask = () => callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(taskPath)}`)
      let task = await fetchTask()
      const title = String(task?.title ?? '')
      const fresh = options?.fresh === true
      const archived = new Set((() => {
        try {
          const ids = ctx.get('workspaceRegistry')?.archivedSessionIds
          return Array.isArray(ids) ? ids.map((id) => String(id)) : []
        } catch {
          return []
        }
      })())
      const liveAgent = async (sessionId) => {
        if (sessionId === '' || archived.has(sessionId)) return undefined
        const registry = ctx.get('agents')
        const direct = registry?.get?.(sessionId)
        if (direct !== undefined) return direct
        if (typeof registry?.resume !== 'function') return undefined
        try {
          const handle = await registry.resume({ resumeSessionId: sessionId })
          return handle?.agent ?? registry.get?.(sessionId)
        } catch {
          return undefined
        }
      }
      const bindSessionId = String(options?.bindSessionId ?? '').trim()
      if (!fresh && bindSessionId !== '') {
        const agent = await liveAgent(bindSessionId)
        if (agent !== undefined) {
          const bound = sessionIdsOf(task)
          const newlyBound = !bound.includes(bindSessionId)
          if (newlyBound) {
            await bindSessionToTask(state, ctx, config, baseUrl, taskPath, bindSessionId, false)
            if (!state.dispatched.has(bindSessionId)) {
              state.dispatched.set(bindSessionId, { taskPath, title, startedAt: Date.now() })
            }
            task = await fetchTask()
          }
          return {
            sessionId: bindSessionId,
            taskPath,
            title,
            workspaceId: '',
            workspacePath: '',
            cwd: '',
            reused: true,
            created: false,
          }
        }
      }
      if (!fresh) {
        const bound = sessionIdsOf(task)
        const recent = state.taskSessions.get(taskPath)
        if (recent !== undefined && Date.now() - recent.at < 15000) {
          for (const id of recent.ids) if (!bound.includes(id)) bound.push(id)
        }
        const prefer = String(options?.preferSessionId ?? '').trim()
        const ordered = []
        if (prefer !== '') ordered.push(prefer)
        for (let index = bound.length - 1; index >= 0; index -= 1) ordered.push(bound[index])
        const seen = new Set()
        for (const sessionId of ordered) {
          if (seen.has(sessionId) || !bound.includes(sessionId)) continue
          seen.add(sessionId)
          if (archived.has(sessionId)) continue
          const agent = await liveAgent(sessionId)
          if (agent === undefined) continue
          return {
            sessionId,
            taskPath,
            title,
            workspaceId: '',
            workspacePath: '',
            cwd: '',
            reused: true,
            created: false,
          }
        }
      }
      const started = await service.startTaskSession(taskPath, {
        ...(typeof options?.workspaceId === 'string' && options.workspaceId !== '' ? { workspaceId: options.workspaceId } : {}),
        ...(typeof options?.cwd === 'string' && options.cwd !== '' ? { cwd: options.cwd } : {}),
        ...(typeof options?.agentPreset === 'string' && options.agentPreset !== '' ? { agentPreset: options.agentPreset } : {}),
        ...(typeof options?.brief === 'string' && options.brief !== '' ? { brief: options.brief } : {}),
        deliverBrief: options?.deliverBrief === true,
      })
      return {
        sessionId: started.sessionId,
        taskPath,
        title: started.title,
        workspaceId: started.workspaceId,
        workspacePath: started.workspacePath,
        cwd: started.cwd,
        reused: false,
        created: true,
      }
    },
    /** 当前已知的 vault 路径，未探测到时为空串。 */
    get vaultPath() {
      return state.vaultPath
    },
  }
  return service
}

/**
 * 记录一条分支继承诊断（供设置页的「诊断」面板查看）。
 * @param state - 插件运行态。
 * @param entry - `{ stage, sessionId?, detail? }`。
 */
function recordFork(state, entry) {
  state.forkLog.push({ at: new Date().toISOString().slice(11, 19), ...entry })
  if (state.forkLog.length > 40) state.forkLog.shift()
}

/**
 * 取任务的项目链接文本。
 * @param task - 任务对象。
 * @returns 链接文本数组。
 */
function projectsOf(task) {
  const raw = task?.projects
  if (!Array.isArray(raw)) return []
  return raw.map((item) => (typeof item === 'string' ? item : String(item?.uid ?? item?.path ?? ''))).filter((item) => item !== '')
}

/**
 * 取任务的阻塞依赖文本。
 * @param task - 任务对象。
 * @returns 依赖文本数组。
 */
function blockedByOf(task) {
  const raw = task?.blockedBy ?? task?.dependencies?.blockedBy
  if (!Array.isArray(raw)) return []
  return raw.map((item) => (typeof item === 'string' ? item : String(item?.uid ?? item?.path ?? ''))).filter((item) => item !== '')
}

/**
 * 把一个任务渲染成注入文本的一段。
 * @param task - 任务对象。
 * @param vaultPath - vault 根目录。
 * @param maxChars - 正文最大字符数。
 * @returns 该任务的文本块。
 */
function renderTaskBlock(task, vaultPath, maxChars) {
  const projects = projectsOf(task)
  const dependencies = blockedByOf(task)
  const absolute = vaultPath === '' ? String(task.path ?? '') : `${vaultPath}\\${String(task.path ?? '').replace(/\//g, '\\')}`
  const raw = String(task.details ?? '').trim()
  const body = raw === '' ? '（无正文）' : raw.length > maxChars ? `${raw.slice(0, maxChars)}\n…（正文已截断，共 ${raw.length} 字符；需要完整内容请按上面的文件路径自行读取）` : raw
  const lines = [`## 任务：${task.title ?? ''}`, `状态：${task.status ?? '—'}　优先级：${task.priority ?? '—'}`, `文件：${absolute}`]
  if (projects.length > 0) lines.push(`项目：${projects.join('、')}`)
  if (dependencies.length > 0) lines.push(`被阻塞于：${dependencies.join('、')}`)
  lines.push('', '--- 正文 ---', body, '--- 正文结束 ---')
  return lines.join('\n')
}

/**
 * 拼出整个注入文本（所有绑定任务合并成一条消息）。
 * @param tasks - 任务列表。
 * @param vaultPath - vault 根目录。
 * @param maxChars - 单任务正文最大字符数。
 * @returns 注入文本。
 */
function renderTaskContext(tasks, vaultPath, maxChars) {
  const blocks = tasks.map((task) => renderTaskBlock(task, vaultPath, maxChars))
  return [
    '以下是本会话关联的 TaskNotes 任务，每次请求前自动刷新；以此处内容为准，需要更多细节再按文件路径读取。',
    '',
    blocks.join('\n\n'),
  ].join('\n')
}

/**
 * 构造注入用的用户消息（与 createUserMessage 同形：role + id + content + source）。
 * @param text - 注入文本。
 * @returns 用户消息对象。
 */
function createInjectionMessage(text) {
  return {
    role: 'user',
    id: randomUUID(),
    content: [{ type: 'text', text }],
    source: { kind: 'tasknotes-graph', form: 'snapshot', sections: [{ name: 'tasknotes-graph', text }] },
  }
}

/**
 * 每个 turn 的第 1 步：把该会话绑定任务的最新内容追加为一条用户消息。
 * 内容哈希没变就不重复注入，避免每轮白加 token。
 * @param state - 插件运行态。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @param payload - `{ agent, turn, step, signal }`。
 * @param decision - 下游 pre-step 决定。
 * @returns 可能带上注入消息的 decision。
 */
async function injectTaskContext(state, ctx, config, baseUrl, payload, decision) {
  if (config.autoInject === false) return decision
  if (decision?.kind !== 'enter') return decision
  if (Number(payload?.step ?? 0) !== 1) return decision
  const sessionId = String(payload?.agent?.session?.id ?? '')
  if (sessionId === '') return decision
  const token = await readToken(ctx, config)
  if (token === undefined) return decision
  const found = await tasksBoundTo(state, baseUrl, token, sessionId)
  if (found.length === 0) return decision
  await ensureVaultPath(state, baseUrl, token)
  const tasks = []
  for (const task of found.slice(0, MAX_INJECT_TASKS)) {
    if (typeof task?.path !== 'string') continue
    // 列表/查询结果可能不含正文，缺正文时补一次详情。
    if (typeof task.details === 'string') {
      tasks.push(task)
      continue
    }
    tasks.push(await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(task.path)}`))
  }
  if (tasks.length === 0) return decision
  const maxChars = Number(config.autoInjectMaxChars ?? DEFAULT_INJECT_MAX_CHARS)
  const text = renderTaskContext(tasks, state.vaultPath, Number.isFinite(maxChars) && maxChars > 0 ? maxChars : DEFAULT_INJECT_MAX_CHARS)
  const hash = createHash('sha256').update(text).digest('hex')
  if (state.injected.get(sessionId) === hash) {
    recordFork(state, { stage: 'inject-skip', sessionId, detail: '内容未变' })
    return decision
  }
  // 首条用户消息里已经带着这些任务（例如「开新会话」直接把内容发过来）就不重复注入。
  const lastText = lastUserMessageText(payload?.agent?.session)
  if (lastText !== undefined && tasks.every((task) => lastText.includes(String(task.path ?? '')))) {
    state.injected.set(sessionId, hash)
    recordFork(state, { stage: 'inject-skip', sessionId, detail: '消息里已有任务内容' })
    return decision
  }
  state.injected.set(sessionId, hash)
  recordFork(state, { stage: 'inject', sessionId, detail: `${tasks.length} 个任务 / ${text.length} 字符` })
  return { ...decision, messages: [...decision.messages, createInjectionMessage(text)] }
}

/**
 * 取会话里最后一条用户消息的纯文本，用于判断任务内容是否已经在上下文里。
 * @param session - 会话对象。
 * @returns 文本，读不到时返回 undefined。
 */
function lastUserMessageText(session) {
  try {
    const events = session.snapshotEvents()
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event?.type !== 'user/message') continue
      const content = event.data?.content
      if (!Array.isArray(content)) return undefined
      return content
        .map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : ''))
        .join('\n')
    }
  } catch {
    // 读不到历史时按“没有”处理，宁可多注入一次也不漏。
  }
  return undefined
}

/**
 * 事件内容是否相同（同一来源的事件在父会话与分支前缀里逐字段一致）。
 * @param a - 父会话事件。
 * @param b - 分支继承的事件。
 * @returns 是否相同。
 */
function sameEvent(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

/**
 * 取事件流里最后一次写入的会话标题。
 * @param events - 会话事件数组。
 * @returns 标题，或 undefined。
 */
function lastTitleOf(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'session/title' && typeof event.data?.title === 'string') return event.data.title
  }
  return undefined
}

/**
 * 取分支会话的继承前缀（父会话被复制进来的事件）。
 * @param session - 会话对象。
 * @returns 继承事件数组，或 undefined。
 */
function inheritedEventsOf(session) {
  const cut = Number(session?.inheritedEventCount ?? 0)
  if (!Number.isFinite(cut) || cut <= 0) return undefined
  try {
    const events = session.snapshotEvents()
    return events.slice(0, cut)
  } catch {
    return undefined
  }
}

/**
 * 收集任意 JSON 值里的字符串（用于在历史里找我们写进 prompt 的任务路径）。
 * @param value - 任意值。
 * @param out - 输出数组。
 * @param depth - 递归深度上限。
 */
function collectStrings(value, out, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out, depth + 1)
  }
}

/**
 * 在分支继承的历史里找出所有「开新会话」时写入的任务文件路径。
 * 历史里可能有多处（后续注入的任务上下文也会带 `文件：`），所以返回全部候选，
 * 由调用方逐个验证存在性——最早那一处可能指向已被删除/改名的任务。
 * @param vaultPath - vault 根目录。
 * @param events - 继承事件。
 * @returns 相对 vault 的任务路径数组，按出现顺序（后者更新）。
 */
function taskPathsFromHistory(vaultPath, events) {
  const vault = String(vaultPath ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  if (vault === '') return []
  const texts = []
  collectStrings(events, texts)
  const found = []
  for (const text of texts) {
    for (const line of String(text).split(/\r?\n/)) {
      const index = line.indexOf('文件：')
      if (index === -1) continue
      const value = line.slice(index + '文件：'.length).trim()
      if (!value.toLowerCase().endsWith('.md')) continue
      const absolute = value.replace(/\\/g, '/')
      if (!absolute.toLowerCase().startsWith(`${vault}/`)) continue
      const relative = absolute.slice(vault.length + 1)
      if (relative !== '' && !found.includes(relative)) found.push(relative)
    }
  }
  return found
}

/**
 * 推断一个分支会话的父会话。
 *
 * 判据按强度排序：继承前缀末尾若干事件比对（末 3 个）＋标题匹配；
 * 先取“两者同时命中”的唯一候选，再退到“事件唯一”“标题唯一”。
 * 任何一步出现多个候选都放弃，不做猜测。
 * @param ctx - Host 上下文。
 * @param session - 新建的分支会话。
 * @param inherited - 该会话的继承前缀。
 * @param stats - 诊断信息收集对象。
 * @returns 父会话 id，或 undefined。
 */
function findForkParent(ctx, session, inherited, stats) {
  if (inherited === undefined || inherited.length === 0) return undefined
  const childTitle = lastTitleOf(inherited)
  const depth = Math.min(3, inherited.length)
  const tail = inherited.slice(inherited.length - depth).map((event) => ({ seq: Number(event?.seq), event }))

  const agents = ctx.get('agents')
  const live = agents?.list?.() ?? []
  const candidates = []
  for (const entry of live) {
    const candidate = entry?.session
    if (candidate === undefined || candidate.id === session.id) continue
    let candidateEvents
    try {
      candidateEvents = candidate.snapshotEvents()
    } catch {
      continue
    }
    // 末 3 个事件逐个比对：只有分叉点之前的同一来源才会全部相同。
    const exact = tail.every(({ seq, event }) => {
      const atSameSeq = candidateEvents[seq]
      return atSameSeq !== undefined && sameEvent(atSameSeq, event)
    })
    const titleMatch = childTitle !== undefined && lastTitleOf(candidateEvents) === childTitle
    if (exact || titleMatch) candidates.push({ id: candidate.id, exact, titleMatch })
  }
  const both = candidates.filter((entry) => entry.exact && entry.titleMatch)
  const exactOnly = candidates.filter((entry) => entry.exact)
  const titleOnly = candidates.filter((entry) => entry.titleMatch)
  stats.live = live.length
  stats.childTitle = childTitle
  stats.exact = exactOnly.length
  stats.byTitle = titleOnly.length
  stats.both = both.length
  if (both.length === 1) return both[0].id
  if (both.length > 1) return undefined
  if (exactOnly.length === 1) return exactOnly[0].id
  if (titleOnly.length === 1) return titleOnly[0].id
  return undefined
}

/**
 * 分支会话创建时，把父会话绑定的任务补绑到它身上。
 * @param state - 插件运行态。
 * @param ctx - Host 上下文。
 * @param config - 插件配置。
 * @param baseUrl - TaskNotes 地址。
 * @param session - 新建会话。
 */
async function inheritForkBinding(state, ctx, config, baseUrl, session) {
  const header = session?.header
  recordFork(state, { stage: 'session-created', sessionId: String(session?.id ?? ''), detail: `isSeeded=${String(header?.isSeeded)}, origin=${String(header?.origin)}` })
  // 只有“带继承前缀的普通会话”才是分支；subagent 子会话刻意跳过。
  if (header === undefined || header.isSeeded !== true) return
  if (header.origin === 'subagent') {
    recordFork(state, { stage: 'skip-subagent', sessionId: String(session.id) })
    return
  }
  const token = await readToken(ctx, config)
  if (token === undefined) {
    recordFork(state, { stage: 'skip-no-token', sessionId: String(session.id) })
    return
  }
  const inherited = inheritedEventsOf(session)
  // 字段检查失败不应该阻断继承：写绑定本身会回读确认是否真的落盘。
  let options
  try {
    options = await callTaskNotes(baseUrl, token, '/api/filter-options')
  } catch (error) {
    recordFork(state, { stage: 'field-check-error', sessionId: String(session.id), detail: describe(error) })
  }
  recordFork(state, { stage: 'checks-ok', sessionId: String(session.id), detail: `cut=${String(session?.inheritedEventCount ?? 0)}` })
  if (options !== undefined && !sessionFieldConfigured(options)) {
    recordFork(state, { stage: 'session-field-missing', sessionId: String(session.id) })
    return
  }

  // 第一路（最可靠）：分支继承的历史里就有「开新会话」时写的任务文件路径。
  let vaultPath = state.vaultPath
  if (vaultPath === '') {
    try {
      const health = await callTaskNotes(baseUrl, token, '/api/health')
      vaultPath = String(health?.vault?.path ?? '')
      state.vaultPath = vaultPath
    } catch (error) {
      recordFork(state, { stage: 'health-error', sessionId: String(session.id), detail: describe(error) })
      vaultPath = ''
    }
  }
  // 历史里可能有多个路径（含后续注入的任务上下文），从最新一处往前逐个验证，
  // 已删除/改名的任务会让 TaskNotes 报 "Task not found"，跳过即可。
  const candidates = taskPathsFromHistory(vaultPath, inherited ?? [])
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index]
    try {
      const persisted = await writeBinding(state, config, baseUrl, token, candidate, session.id, false)
      if (persisted !== undefined) {
        recordFork(state, { stage: 'bound-from-history', sessionId: String(session.id), detail: candidate })
        return
      }
      recordFork(state, { stage: 'bind-failed', sessionId: String(session.id), detail: candidate })
    } catch (error) {
      recordFork(state, {
        stage: 'direct-missing',
        sessionId: String(session.id),
        detail: `${candidate} (${describe(error)})`,
      })
    }
  }

  // 第二路：从 live 会话里推断父会话，再用父会话反查任务。
  const stats = {}
  const parentId = findForkParent(ctx, session, inherited, stats)
  if (parentId === undefined) {
    recordFork(state, {
      stage: 'parent-not-found',
      sessionId: String(session.id),
      detail: `cut=${String(session?.inheritedEventCount)}, live=${stats.live ?? 0}, both=${stats.both ?? 0}, exact=${stats.exact ?? 0}, title=${stats.byTitle ?? 0}, title=«${stats.childTitle ?? '-'}»`,
    })
    return
  }
  recordFork(state, { stage: 'parent-found', sessionId: String(session.id), detail: String(parentId) })
  const tasks = await tasksBoundTo(state, baseUrl, token, parentId)
  if (tasks.length === 0) {
    recordFork(state, { stage: 'no-bound-task', sessionId: String(session.id), detail: String(parentId) })
    return
  }
  let bound = 0
  for (const task of tasks) {
    if (typeof task?.path !== 'string') continue
    const persisted = await writeBinding(state, config, baseUrl, token, task.path, session.id, false)
    if (persisted !== undefined) bound += 1
  }
  recordFork(state, {
    stage: bound > 0 ? 'bound' : 'bind-failed',
    sessionId: String(session.id),
    detail: `${bound}/${tasks.length} 个任务`,
  })
}

/**
 * 监听 vault 里的 .md 变化，把 revision 推进一格并让快照缓存失效。
 * 失败（没权限、路径不可用）只记录原因，客户端会退回定时刷新。
 * @param state - 插件运行态。
 * @param vaultPath - vault 绝对路径。
 */
function startWatcher(state, vaultPath) {
  if (state.watcher !== undefined || vaultPath === '' || state.watchError !== '') return
  try {
    const watcher = watch(vaultPath, { recursive: true }, (_event, filename) => {
      if (typeof filename !== 'string') return
      if (!filename.toLowerCase().endsWith('.md')) return
      if (state.watchTimer !== undefined) clearTimeout(state.watchTimer)
      state.watchTimer = setTimeout(() => {
        state.watchTimer = undefined
        state.revision += 1
        state.cache = { at: 0, value: undefined }
      }, WATCH_DEBOUNCE_MS)
    })
    watcher.on('error', (error) => {
      state.watchError = describe(error)
      stopWatcher(state)
    })
    state.watcher = watcher
  } catch (error) {
    state.watchError = describe(error)
  }
}

/**
 * 关闭文件监听与未决的去抖定时器。
 * @param state - 插件运行态。
 */
function stopWatcher(state) {
  if (state.watchTimer !== undefined) {
    clearTimeout(state.watchTimer)
    state.watchTimer = undefined
  }
  if (state.watcher !== undefined) {
    try { state.watcher.close() } catch { /* 已关闭的 watcher 无需处理 */ }
    state.watcher = undefined
  }
}

/**
 * 当前数据版本：文件监听可用时由变更推进，否则用 5 秒时间槽兜底。
 * @returns `{ revision, watching }`。
 */
function handleVersion(state) {
  const watching = state.watcher !== undefined
  return json({
    ok: true,
    value: {
      revision: watching ? state.revision : Math.floor(Date.now() / 5000),
      watching,
    },
  })
}

/**
 * 全部任务、状态与优先级定义、vault 路径。
 * @returns 快照响应。
 */
async function handleState(state, ctx, config, baseUrl) {
  const now = Date.now()
  if (state.cache.value !== undefined && now - state.cache.at < CACHE_MS) {
    return json({ ok: true, value: state.cache.value })
  }
  const token = await readToken(ctx, config)
  if (token === undefined) {
    return json({ ok: false, error: 'token-missing' })
  }
  const [health, options, tasks] = await Promise.all([
    callTaskNotes(baseUrl, token, '/api/health'),
    callTaskNotes(baseUrl, token, '/api/filter-options'),
    listAllTasks(baseUrl, token),
  ])
  const value = {
    vaultPath: health?.vault?.path ?? '',
    generatedAt: new Date().toISOString(),
    statuses: Array.isArray(options?.statuses) ? options.statuses : [],
    priorities: Array.isArray(options?.priorities) ? options.priorities : [],
    sessionFieldConfigured: sessionFieldConfigured(options),
    tasks,
  }
  if (value.vaultPath !== '') startWatcher(state, value.vaultPath)
  state.cache = { at: now, value }
  return json({ ok: true, value })
}

/**
 * token 是否已配置。
 * @returns 配置状态。
 */
async function handleConfig(state, ctx, config, baseUrl) {
  const token = await readToken(ctx, config)
  return json({ ok: true, value: { baseUrl, tokenConfigured: token !== undefined } })
}

/**
 * 保存 token 到 DSH 凭证记录。
 * @param request - `{ token: string }`。
 * @returns 保存结果。
 */
async function handleSaveToken(state, ctx, baseUrl, request) {
  const body = await readJson(request)
  const token = typeof body?.token === 'string' ? body.token.trim() : ''
  if (token === '') return json({ ok: false, error: 'token-empty' })
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return json({ ok: false, error: 'credentials-service-missing' })
  await credentials.modifyRecord(TOKEN_RECORD_KEY, async () => ({ kind: 'grant', payload: { token } }))
  state.cache = { at: 0, value: undefined }
  try {
    const health = await callTaskNotes(baseUrl, token, '/api/health')
    return json({ ok: true, value: { vaultPath: health?.vault?.path ?? '' } })
  } catch (error) {
    return json({ ok: false, error: describe(error) })
  }
}

/**
 * 反查一个 DSH 会话绑定了哪些任务：按用户字段 dsh_sessions 过滤。
 * @param request - 查询串 `?sessionId=...`。
 * @returns `{ tasks, vaultPath }`。
 */
async function handleBoundTask(state, ctx, config, baseUrl, request) {
  const token = await readToken(ctx, config)
  if (token === undefined) return json({ ok: false, error: 'token-missing' })
  const sessionId = new URL(request.url, 'http://localhost').searchParams.get('sessionId')
  if (sessionId === null || sessionId === '') return json({ ok: false, error: 'sessionId-required' })
  const [result, health] = await Promise.all([
    tasksBoundTo(state, baseUrl, token, sessionId),
    callTaskNotes(baseUrl, token, '/api/health'),
  ])
  return json({
    ok: true,
    value: {
      tasks: Array.isArray(result) ? result : [],
      vaultPath: health?.vault?.path ?? '',
    },
  })
}

/**
 * 单任务详情（含 markdown 正文与 customProperties）。
 * @param request - 查询串 `?path=...`。
 * @returns 任务响应。
 */
async function handleTask(state, ctx, config, baseUrl, request) {
  const token = await readToken(ctx, config)
  if (token === undefined) return json({ ok: false, error: 'token-missing' })
  const path = new URL(request.url, 'http://localhost').searchParams.get('path')
  if (path === null || path === '') return json({ ok: false, error: 'path-missing' })
  const task = await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(path)}`)
  return json({
    ok: true,
    value: { task, sessions: sessionIdsOf(task) },
  })
}

/**
 * 改任务状态（看板拖拽）。
 * @param request - `{ path: string, status: string }`。
 * @returns 更新后的任务。
 */
async function handleStatus(state, ctx, config, baseUrl, request) {
  const token = await readToken(ctx, config)
  if (token === undefined) return json({ ok: false, error: 'token-missing' })
  const body = await readJson(request)
  if (typeof body?.path !== 'string' || typeof body?.status !== 'string') {
    return json({ ok: false, error: 'path-and-status-required' })
  }
  const task = await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(body.path)}`, {
    method: 'PUT',
    body: JSON.stringify({ status: body.status }),
  })
  state.cache = { at: 0, value: undefined }
  return json({ ok: true, value: { task } })
}

/**
 * 新建任务。
 * @param request - `{ title: string, status?: string, priority?: string, details?: string }`。
 * @returns 新任务。
 */
async function handleCreate(state, ctx, config, baseUrl, request) {
  const token = await readToken(ctx, config)
  if (token === undefined) return json({ ok: false, error: 'token-missing' })
  const body = await readJson(request)
  if (typeof body?.title !== 'string' || body.title.trim() === '') {
    return json({ ok: false, error: 'title-required' })
  }
  const payload = { title: body.title.trim() }
  if (typeof body.status === 'string' && body.status !== '') payload.status = body.status
  if (typeof body.priority === 'string' && body.priority !== '') payload.priority = body.priority
  if (typeof body.details === 'string') payload.details = body.details
  const task = await callTaskNotes(baseUrl, token, '/api/tasks', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  state.cache = { at: 0, value: undefined }
  return json({ ok: true, value: { task } })
}

/**
 * 校验 obsidian URI 并生成各平台的系统启动命令。
 * 桌面版 DSH 的 Electron 导航层只放行 http(s)，所以必须由 Host 调起系统协议处理器。
 * @param uri - 要打开的 obsidian:// URI。
 * @param platform - Node 的 process.platform。
 * @returns `{ command, args }`。
 */
export function obsidianLaunchSpec(uri, platform = process.platform) {
  if (typeof uri !== 'string' || !uri.startsWith('obsidian://')) {
    throw new Error('只允许打开 obsidian:// 链接')
  }
  let parsed
  try {
    parsed = new URL(uri)
  } catch {
    throw new Error('Obsidian 链接格式不正确')
  }
  if (parsed.protocol !== 'obsidian:' || parsed.hostname === '') {
    throw new Error('只允许打开 obsidian:// 链接')
  }
  const href = parsed.href
  if (href.length > 8192) throw new Error('Obsidian 链接过长')
  if (platform === 'win32') {
    return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', href] }
  }
  if (platform === 'darwin') return { command: 'open', args: [href] }
  return { command: 'xdg-open', args: [href] }
}

/**
 * 以 detached 子进程启动一个外部程序，只等待进程创建成功。
 * @param command - 可执行文件。
 * @param args - 参数。
 * @returns 进程创建成功后 resolve。
 */
function spawnDetached(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/**
 * 通过系统协议处理器打开 Obsidian URI。
 * @param uri - 要打开的 obsidian:// URI。
 * @param platform - Node 的 process.platform。
 * @param launch - 启动器（测试注入用）。
 * @returns 进程创建成功后 resolve。
 */
export async function openObsidianUri(uri, platform = process.platform, launch = spawnDetached) {
  const spec = obsidianLaunchSpec(uri, platform)
  await launch(spec.command, spec.args)
}

/**
 * 打开系统的 Obsidian 协议处理器。
 * @param request - `{ uri: string }`。
 * @returns `{ opened: true }` 或错误。
 */
async function handleOpenObsidian(request) {
  const body = await readJson(request)
  const uri = typeof body?.uri === 'string' ? body.uri : ''
  if (uri === '') return json({ ok: false, error: 'obsidian-uri-required' })
  try {
    await openObsidianUri(uri)
    return json({ ok: true, value: { opened: true } })
  } catch (error) {
    return json({ ok: false, error: `打开 Obsidian 失败：${describe(error)}` })
  }
}

/**
 * 绑定或解绑一个 DSH 会话到任务：写 TaskNotes 用户字段 `dsh_sessions`。
 * @param request - `{ path: string, sessionId: string, remove?: boolean, newSession?: boolean }`。
 * @returns 最新的会话 id 列表。
 */
async function handleBind(state, ctx, config, baseUrl, request) {
  const token = await readToken(ctx, config)
  if (token === undefined) return json({ ok: false, error: 'token-missing' })
  const body = await readJson(request)
  if (typeof body?.path !== 'string' || typeof body?.sessionId !== 'string' || body.sessionId === '') {
    return json({ ok: false, error: 'path-and-sessionId-required' })
  }
  if (body?.newSession === true) {
    applyNewSessionPermission(ctx, body.sessionId, prepareNewSessionPermission(ctx, config))
  }
  // TaskNotes 只持久化已配置的用户字段；没建字段时 PUT 会被丢弃（内存缓存里还会短暂可见）。
  const options = await callTaskNotes(baseUrl, token, '/api/filter-options')
  if (!sessionFieldConfigured(options)) return json({ ok: false, error: 'session-field-missing' })
  const persisted = await writeBinding(state, config, baseUrl, token, body.path, body.sessionId, body.remove === true)
  if (persisted === undefined) return json({ ok: false, error: 'session-field-missing' })
  return json({ ok: true, value: { sessions: persisted } })
}

/**
 * 把（或去掉）一个会话 id 写进任务的 dsh_sessions 字段，并回读确认落盘。
 * @param state - 插件运行态（成功后让快照缓存失效）。
 * @param taskPath - 任务文件路径。
 * @param sessionId - 会话 id。
 * @param remove - true 表示解绑。
 * @returns 落盘后的会话 id 列表；未真正写入时返回 undefined。
 */
async function writeBinding(state, config, baseUrl, token, taskPath, sessionId, remove) {
  const task = await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(taskPath)}`)
  // TaskNotes 的读可能比写慢半拍：把本进程刚写过的值并进来，避免读-改-写把别人的绑定覆盖掉。
  const recent = state.taskSessions.get(taskPath)
  const current = new Set(sessionIdsOf(task))
  if (recent !== undefined && Date.now() - recent.at < 15000) {
    for (const id of recent.ids) current.add(id)
  }
  const next = remove
    ? [...current].filter((id) => id !== sessionId)
    : Array.from(new Set([...current, sessionId]))
  const customProperties = { ...(task?.customProperties ?? {}), [SESSION_FIELD]: next }

  let persisted = current
  let applied = false
  // TaskNotes 落盘是异步的，且偶尔会吞掉一次写入：先回读确认，必要时重发一次 PUT。
  for (let attempt = 0; attempt < 2 && !applied; attempt += 1) {
    await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(taskPath)}`, {
      method: 'PUT',
      body: JSON.stringify({ customProperties }),
    })
    persisted = sessionIdsOf(await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(taskPath)}`))
    applied = remove ? !persisted.includes(sessionId) : persisted.includes(sessionId)
    for (const delayMs of [150, 300, 600]) {
      if (applied) break
      await new Promise((resolve) => { setTimeout(resolve, delayMs) })
      persisted = sessionIdsOf(await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(taskPath)}`))
      applied = remove ? !persisted.includes(sessionId) : persisted.includes(sessionId)
    }
  }
  if (!applied) return undefined
  // 写入即登记：TaskNotes 的落盘与列表缓存都有延迟，本进程的索引让“刚绑完就注入/派发”读得到。
  const known = state.bindings.get(sessionId) ?? new Set()
  if (remove) known.delete(taskPath)
  else known.add(taskPath)
  state.bindings.set(sessionId, known)
  state.taskSessions.set(taskPath, { ids: new Set(persisted), at: Date.now() })
  state.cache = { at: 0, value: undefined }
  return persisted
}

/**
 * 判断 TaskNotes 里是否已经配置了 dsh_sessions 用户字段。
 * @param options - /api/filter-options 的返回值。
 * @returns 是否已配置。
 */
function sessionFieldConfigured(options) {
  const fields = Array.isArray(options?.userProperties) ? options.userProperties : []
  return fields.some((field) => field?.frontmatterKey === SESSION_FIELD || field?.key === SESSION_FIELD
    || field?.id === SESSION_FIELD)
}

/**
 * 读取任务上的会话绑定。
 * @param task - TaskNotes 任务对象。
 * @returns 会话 id 列表。
 */
function sessionIdsOf(task) {
  const raw = task?.customProperties?.[SESSION_FIELD]
  if (Array.isArray(raw)) return raw.map((id) => String(id))
  if (typeof raw === 'string' && raw !== '') return [raw]
  return []
}

/**
 * 反查一个会话绑定的任务。
 *
 * 先用本进程的绑定索引（写入即更新，绕开 TaskNotes 的异步落盘与列表缓存），
 * 再用全量列表兜底（覆盖在 Obsidian 里手改的绑定）。两边按任务路径合并。
 * @param state - 插件运行态（含绑定索引）。
 * @param baseUrl - TaskNotes 地址。
 * @param token - API token。
 * @param sessionId - 会话 id。
 * @returns 绑定了该会话的任务数组。
 */
async function tasksBoundTo(state, baseUrl, token, sessionId) {
  const byPath = new Map()
  for (const path of state.bindings.get(sessionId) ?? []) {
    try {
      const task = await callTaskNotes(baseUrl, token, `/api/tasks/${encodeURIComponent(path)}`)
      if (typeof task?.path === 'string') byPath.set(task.path, task)
    } catch {
      // 任务被删除或改名：忽略这一条，列表兜底会给出最新结果。
    }
  }
  const listed = await listAllTasks(baseUrl, token)
  for (const task of listed) {
    if (typeof task?.path === 'string' && sessionIdsOf(task).includes(sessionId)) byPath.set(task.path, task)
  }
  return [...byPath.values()]
}

/**
 * 分页读取全部任务。
 * @returns 任务数组。
 */
async function listAllTasks(baseUrl, token) {
  const tasks = []
  let offset = 0
  const limit = 100
  while (tasks.length < MAX_TASKS) {
    const page = await callTaskNotes(baseUrl, token, `/api/tasks?limit=${limit}&offset=${offset}`)
    const rows = Array.isArray(page?.tasks) ? page.tasks : []
    tasks.push(...rows)
    if (page?.pagination?.hasMore !== true || rows.length === 0) break
    offset += rows.length
  }
  return tasks
}

/**
 * 读 token：配置优先，其次 DSH 凭证记录。
 * @returns token，或 undefined。
 */
async function readToken(ctx, config) {
  if (typeof config.token === 'string' && config.token.trim() !== '') return config.token.trim()
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return undefined
  const record = await credentials.readRecord(TOKEN_RECORD_KEY)
  const token = record?.kind === 'grant' ? record.payload?.token : undefined
  return typeof token === 'string' && token !== '' ? token : undefined
}

/**
 * 调用 TaskNotes HTTP API 并解开 `{success, data}` 外层。
 * @returns data 字段。
 */
async function callTaskNotes(baseUrl, token, path, init = {}) {
  const headers = { Authorization: `Bearer ${token}` }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  // 超时兜底：TaskNotes 卡住时不要静默挂起（分支继承里的调用尤其不能被无限期占住）。
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(TASKNOTES_TIMEOUT_MS) })
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`TaskNotes 返回了非 JSON 内容 (HTTP ${response.status})`)
  }
  if (response.ok !== true || payload?.success === false) {
    const detail = payload?.error?.message ?? payload?.error ?? `HTTP ${response.status}`
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail))
  }
  return payload?.data
}

/**
 * 读取请求体 JSON。
 * @returns 解析后的对象，无法解析时为 `{}`。
 */
async function readJson(request) {
  try {
    return await request.json()
  } catch {
    return {}
  }
}

/**
 * 构造禁止缓存的 JSON 响应。
 * @returns HTTP 响应。
 */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

/**
 * 把任意错误转成可读文本。
 * @returns 错误文本。
 */
function describe(error) {
  return error instanceof Error ? error.message : String(error)
}
