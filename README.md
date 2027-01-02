# dsh-tasknotes-graph

TaskNotes 任务关系图 + 看板 + DSH 会话绑定，作为 DeepSeek Harness Web 插件运行。

## 它做什么

- **左侧栏上部「Task Graph」入口**（在「插件」行下方）→ 主区打开 Task Graph 页面，默认显示「看板」标签页（可切到「关系图」）。
- **关系图（3D 星图）**：沿用同心圈层布局并提升为 Canvas 实时 3D 场景（无额外依赖、不经构建）：透视相机、深空星点视差、倾斜轨道环、带受光切面/高光/光晕的三维晶体节点，节点持续自转和轻微漂浮。任务节点颜色=状态（已完成黑曜石节点换成 `none` 状态的颜色，当前 `#cccccc`；`none` 状态任务节点换成淡绿色 `#a5e6a3`）、形状=圈层（不规则多面体黑曜石=已完成；八面体=进行中、四面体=延迟、二十面体=未开始）；只有进行中任务节点保持大体积，其余状态任务节点半径为它的一半，会话卫星尺寸不变，会话节点是较小的八面体卫星。实线箭头=阻塞依赖（`blockedBy`，箭头指向被阻塞方），虚线=项目/子任务（`projects`）；连线是三维弯曲曲线，两端按节点半径裁短，线宽、箭头和文字在屏幕上保持稳定；基础线色随端点状态同步，聚焦或选中时相关边点亮（项目边转实线）并出现沿曲线流动的亮粒。支持按标题过滤，可在设置里关闭会话节点；切换时节点从关联任务中心展开/收回并淡入淡出，相机取景距离同步缓动，不瞬跳；鼠标左键拖拽空白旋转视角、右键或 Shift+左键拖拽平移、滚轮缩放，右上角齿轮左边的「居中并铺满画布」按钮重置视角，效果带缓动过渡。任务/会话命中按钮可键盘聚焦（Enter/Space 选择），点击任务节点会把相机聚焦到该节点并拉近、同时打开详情，点击会话打开会话；点击空白取消聚焦并恢复聚焦前的视角与缩放位置；图例默认在左下角，被节点占用时自动挪到左上角，操作提示在右下角。
- **圈层与间距**：内圈更靠中心——正在执行（`in-progress`）→ 延迟（`delay`）→ 未开始 → 已完成（最外圈）；同一优先级里父任务靠内、子任务靠外。每圈半径取「刚好排得下这一圈节点」的圆周，圈与圈之间只留一个间距，因此整张图会一直往中心收，收到间距不允许为止；节点变多、画布放不下时按画布自动收紧间距。顶部右侧齿轮打开的设置侧边栏里有「间距」滑块（`24`–`120`，默认 `64`），决定节点之间保持的最小距离，值越小越聚拢，选择记在 `localStorage`（`dsh-tasknotes-graph.spacing`）。落位时先在圈上按角度铺开，再用斥力 + 弹簧**只沿圆周**微调，半径不动，层次不会被力推乱。
- **标签**：Canvas 屏幕空间标签，字号恒定 12px（不随缩放或透视变成巨大或不可读），贴在投影后的节点旁（左右或上下）；先找不压其它节点且不出画布的方向，压到别的节点或越出画布就换一侧；都躲不开时保留但压暗。默认清晰显示，悬停/选中/聚焦时完全显形；与已放置标签重叠的干脆不画，避免相邻节点的长标题糊成一片。
- **会话节点**：任务绑定的 DSH 会话是图上小一号的八面体卫星（鼠标悬停/键盘聚焦显示会话标题与状态，点击跳到会话）。一个会话绑多个任务时**只画一个共享节点**，分别连线到每个任务（星形）；同一组任务上的多个会话在三维空间中按角度散开。已归档的会话不上图（与详情栏的默认隐藏一致）。会话节点与任务节点共用淡入淡出、位置补间和漂浮/呼吸动效；未读完成、待审核/待选择、未读失败分别带绿色、黄色、红色常亮状态色光晕，执行中带蓝色呼吸光晕（渐入渐出），空闲不额外泛光；聚焦无关节点时随之变暗；落位时在任务外侧生成，不会与任务节点重叠。连线颜色即会话状态：
  - **执行中**：蓝色 + 呼吸灯（节点与祖先任务环）＋连线流动虚线，整条「任务 → 祖先任务」关联路径一起点亮；会话自己的连线也是流动虚线，方向是**会话 → 任务**（从会话画到节点，虚线因此朝任务流）；判定同左侧会话列表：`running`（状态表缺失时回退会话列表行）为真，或存在正在执行的直属子代理；
  - **绿色**：该会话有未读的完成（`completionUnread`，含手动标记未读）；
  - **红色**：该未读完成以失败结束（`completionFailed`）；
  - **黄色**：待审核或待选择（仅 `approval` / `plan-review` / `question` 三类 `pendingInteraction.kind`，与侧栏一致）；
  - 灰色：空闲。会话状态优先级与左侧工作区会话列表一致：待处理 > 执行中（含直属子代理）> 未读完成 > 空闲。状态来自 DSH 的 `useSessionStatus`（`running` / `pendingInteraction` / `completionUnread` / `completionFailed`）。
- **看板**：按 TaskNotes 配置的状态分列；卡片可拖到其它列直接改状态（写回任务）。每张任务卡片按最新关联会话的状态泛光：执行中蓝色呼吸光晕（渐入渐出），未读完成绿色、待审核/待选择黄色、未读失败红色；一个任务关联多个会话时，有状态会话（执行中/未读完成/待审核/未读失败）优先于空闲会话；多个有状态会话之间取最新（`updatedAt` 最新，其次按会话列表顺序）；只有全部空闲才不泛光，归档会话不参与。看板始终显示全部状态的任务（包括已完成），不受侧边栏「关系图含已完成」影响；顶部标题搜索对看板仍然生效。
- **实时更新**：Host 半部监听 vault 里的 `.md` 变更（去抖 400ms）并推进 revision；页面每 2 秒问一次版本号，变了才拉快照，页面不可见时跳过、切回来立刻对齐。始终开启，没有手动刷新入口。
- **显示设置**：顶部右侧齿轮打开设置侧边栏，集中放「关系图含已完成」（只控制关系图是否显示已完成任务，看板始终显示全部任务）、「显示会话节点」（默认显示，关闭后隐藏会话卫星及连线）、左下角说明开关、节点间距滑块和分支继承诊断记录。阻塞依赖边与项目/子任务边始终显示，不提供显隐开关。布尔开关与节点间距都写入 `localStorage`（`dsh-tasknotes-graph.showDone` / `showSessions` / `showLegend` / `spacing`），刷新后保留。设置侧边栏与任务详情共用右侧栏位，点任务节点会切回详情。
- **悬停/选中聚焦**：悬停或选中任务时高亮该任务、相邻任务以及落在这些任务上的所有会话；悬停/选中会话则高亮该会话和它关联任务的上溯链，其余节点与标签变暗淡出，相关边点亮并按邻近节点状态着色。左键拖拽空白旋转视角，右键或 Shift+左键拖拽平移，滚轮缩放；点击任务节点聚焦到该节点并拉近，点击空白取消聚焦并恢复聚焦前的相机视角和缩放位置。
- **右侧概览与详情栏**：没有选中任务时显示图谱概览（任务/关联/会话统计、按关联数排序的连接枢纽、操作提示），点击枢纽可选中对应任务；点击任务节点或卡片后显示任务标题、元信息和绑定的 DSH 会话；右侧每一行关联会话按该会话自身状态泛对应光晕（执行中蓝色呼吸，未读完成绿、待审核/待选择黄、未读失败红，空闲或归档不泛光），点会话跳转到该会话窗口。任务文件变化时详情栏也会跟着刷新。头部有「在 Obsidian 打开」按钮，用 `obsidian://open?vault=<库目录名>&file=<库内相对路径>` 直接在本机 Obsidian 里打开原文件（`/state` 没拿到 `vaultPath` 时不显示按钮）；只能在打开 DSH 页面的那台机器上唤起 Obsidian。
- **归档会话**：已归档的绑定会话默认不显示（标题里只提示「已隐藏 N 个归档」）；勾选「显示已归档」后置灰显示，可点「恢复」把它从归档里取回。归档状态取自 workspace 快照的 `archivedSessionIds`（`sessions.list` 里归档会话仍然存在，只是 workspace 视图不展示）。这个勾选记在 `localStorage`（`dsh-tasknotes-graph.showArchived`），刷新后保留。
- **自动注入任务上下文**：绑定任务的会话在**每个 turn 的第 1 步**，插件把该会话关联的所有任务（`dsh_sessions` 反查）拼成一条用户消息追加进请求——元信息 + md 正文全文，单任务正文超 `autoInjectMaxChars`（默认 20000 字符）截断并提示按路径自取。内容哈希没变就跳过，不白加 token；若本会话最后一条用户消息里已经带着这些任务（例如「开新会话」直接发送的场景），也不再重复注入。注入走 `agent/pre-step`（与 `time-context` 同构），进 durable history、可回放、不破坏 KV cache。`config.autoInject: false` 可整体关闭。
- **开新会话**：只新建会话并写入任务绑定，**不发消息、不预填草稿**；你发第一句话时由 `agent/pre-step` 自动把任务内容注入同一轮请求，会话与任务的关联从第一轮就生效。会话标题栏里可选**工作区**（默认 Obsidian 库目录，选择记在 `localStorage` 的 `dsh-tasknotes-graph.workspace`）。也可从最近会话里选一个手动绑定、解绑。
- **会话视图**：会话标题栏的 View 行多一个「任务」页签；会话绑定了任务时直接显示任务文档（绑了多个任务时顶部出现任务切换按钮；当前任务绑了多个会话时再显示「关联会话」切换按钮，当前会话高亮并带状态色点，点击其他会话切换到对应会话，归档或不存在的会话不列出；顶部「解除任务绑定」可解除当前会话与当前任务的绑定，其他可见会话旁有 × 可解除该会话与当前任务的绑定，关联会话列表中当前会话不提供 × 解除入口，两类解除都会在页面内二次确认；点「Task Graph」会切换到关系图、选中并聚焦缩放当前任务；从看板切到关系图时，已选中的任务也会触发同样的聚焦缩放；关闭「关系图含已完成」时选中已完成任务，只显示该任务所在的关联子图，且不改变该显示设置），并可用「原生预览」在右侧栏以 DSH 原生 Markdown 预览打开该 md，或用「在 Obsidian 打开」直接在本机 Obsidian 里打开原文件（与关系图详情栏同一套 URI 规则；「在 Obsidian 打开」由 Host 调起系统协议处理器，桌面版 DSH 也能正常拉起 Obsidian）。
- **分支继承**：新建分支（fork）时，Host 监听 `session/created`，把父会话绑定的任务自动补绑到分支会话上。

## 分支继承：为什么它只是高概率推断

DSH **不持久化普通 fork 的来源**，插件拿不到确定性父子关系：

- `SessionHeader.parentSession` 的契约写明"Ordinary forks omit this field"，它只用于 subagent 子会话（`packages/core/session/src/types.ts`）。
- fork 时 `agents.create()` 确实带 `parentSource: { sessionId, endSeq }`（`packages/api/session-controller/src/commands.ts`），但该值只用于持久化时共享/复制事件前缀，既不进 header、也不进事件日志，`SessionSummary.parentSessionId` 同样只对 subagent 有值。
- 因此 `session/created` 事件能确定"**这是一次分支**"（`header.isSeeded === true` 且非 subagent），却不能确定"**从哪个会话分支出来**"。

插件按下面顺序推断父会话，任一环节不确定就放弃、不做猜测：

1. **继承事件比对**：取分支会话继承前缀（`inheritedEventCount` 之前的最后一个事件），与当前 live 会话在同一 `seq` 上的事件逐字段比对；唯一命中才算数。
2. **标题兜底**：从上面前缀里取最后一个 `session/title` 事件的标题，与 live 会话的标题匹配；唯一命中才算数。
3. 两者都不唯一（或父会话已不在 live 列表里）→ 不绑定，等用户手动绑。

已知会漏的情况：父会话已归档/不在内存、分支创建后立刻改名、同一父会话同时分出多个分支（`seq` 与标题都可能撞车）。手动绑定与「任务」视图始终可用，不受这条推断影响。

> 关于「详情放 DSH 原生右侧栏」：当前 DSH 的右侧栏只在主区显示 Conversation 时才挂载
> （`ui-sidebar-right` 在 `layout.panelInfo.activePanelId !== null` 时不渲染任何表面），
> 主区被全局面板占用时它没有可落位的地方。所以详情栏做在页面内部：视觉与宽度行为对齐右栏，
> 不影响原生右栏在会话里的表现。

## 数据流

浏览器只访问同源路由 `/api/tasknotes-graph/*`；Host 半部（`index.js`）用 Bearer token 调 TaskNotes 的本地 HTTP API（默认 `http://127.0.0.1:8080`）。会话绑定写在任务的 TaskNotes 用户字段 `dsh_sessions`（List 类型，frontmatter key 同名）。

## 给模型的工具

| 工具 | 作用 |
|---|---|
| `create_task({ title, status?, priority?, details?, parentTaskPath? })` | 建任务，返回 vault 相对路径；给了 `parentTaskPath` 就写成子任务（父链接写进 `projects`，与关系图的父子边一致） |
| `open_task_session({ taskPath, workspaceId?, cwd?, agentPreset? })` | 为任务开会话：建会话 → 绑定任务 → 投递任务稿；返回 `sessionId` 与**实际落点**（`workspaceId` / `workspacePath` / `cwd`） |
| `bind_current_session({ taskPath, remove? })` | 把**当前会话**绑定到任务（不新建会话）。各工作区会话自己建任务后用它关联 |
| `list_workspaces()` | 列出可选工作区（`workspaceId` + `path`），并标出哪个是 Obsidian 库 |

工作区怎么定（优先级从高到低）：

1. 工具参数 `workspaceId`
2. 工具参数 `cwd`
3. 配置 `dispatchWorkspacePath`（**写路径**）：能对上已注册的工作区就挂到那个工作区，对不上就当工作目录用
4. 配置 `dispatchWorkspaceId`（旧写法，仍兼容）
5. 默认落到 vault 自己的工作区（找不到对应工作区就用 vault 路径作 `cwd`）

```yaml
- id: tasknotes-graph
  name: dsh-tasknotes-graph
  config:
    baseUrl: 'http://127.0.0.1:8080'
    dispatchWorkspacePath: 'D:\Document\Obsidian'   # 按路径指定默认工作区
    dispatchBriefIntro: '以下是需要你完成的任务，完成后直接给出结果说明（会转达给派发者）。'
```

`dispatchBriefIntro` 是派发任务稿的**开场白**，替换这句就能改口径（例如改成"先给方案再动手"）：

- 支持占位：`{{title}}` 任务标题、`{{path}}` 任务路径；
- 留空或删除该配置时使用内置默认值；
- 只影响 `startTaskSession` 生成的任务稿，不影响自动注入（`agent/pre-step`）那条的开场白。

不确定有哪些工作区时先调 `list_workspaces`。

有了这两个工具，IM 侧（如 qqbot）用提示词约束就能走完整条链路，不需要自己拼 API：

| 分支 | 模型动作 |
|---|---|
| 新任务 | `list_workspaces`（可选）→ `create_task` → `open_task_session` |
| 跟进已有任务 | 查任务拿到路径 → `open_task_session` |
| 子任务 | `create_task({ parentTaskPath })` → `open_task_session` |

需要"跑完异步回报"或按话题路由时，改用 `dsh-im-dispatch` 的 `dispatch({ content, threadId/newTopic, taskPath 或 task })`：im-dispatch 会在需要任务会话时单向调用本插件的 `tasknotes` 服务（`findTasks` / `createTask` / `resolveTaskSession`）；Task Graph 本身不依赖 im-dispatch。

## 对外服务（能力接缝）

Host 半部通过 `ctx.reflect.provide('tasknotes', …)` 暴露任务读写能力，供其它插件消费（例如 `dsh-im-dispatch` 派发任务时）：

| 方法 | 作用 |
|---|---|
| `getTask(path)` | 读单个任务详情 |
| `listTasksForSession(sessionId)` | 反查会话绑定的任务（遍历任务列表，不依赖查询索引） |
| `bindSession(path, sessionId, { remove? })` | 绑定/解绑会话并回读确认 |
| `setStatus(path, status)` | 改任务状态 |
| `renderBrief(path, { maxChars? })` | 渲染可直接派发的任务稿（元信息 + 正文，超限截断） |
| `startTaskSession(path, { workspaceId?, cwd?, agentPreset?, brief?, maxChars?, deliverBrief? })` | **启动执行会话**：建会话 → 绑定任务；`deliverBrief` 默认 `true` 时投递任务稿，`false` 时只建会话/绑定/登记状态回写；该会话 `turn/end` 后默认不改状态，仅显式配置 `taskStatusOnDone`（成功）/ `taskStatusOnFailure`（失败）时回写 |
| `findTasks({ query?, status?, limit? })` | 按列表可见字段（标题/项目/状态等）查任务，返回 `{ path, title, status, priority, projects, sessions }` |
| `createTask({ title, status?, priority?, details?, parentTaskPath? })` | 建任务并返回任务对象（`path` 为 vault 相对路径） |
| `resolveTaskSession(path, { fresh?, preferSessionId?, bindSessionId?, workspaceId?, cwd?, agentPreset?, deliverBrief? })` | 解析任务执行会话：优先复用 `preferSessionId` 或任务 `dsh_sessions` 里未归档且可用的会话（必要时 resume）；`bindSessionId` 可把已有普通会话绑定到任务；否则新建并绑定。默认不发任务稿（`deliverBrief: false`），供 im-dispatch 随后投递 |
| `vaultPath` | 当前已知的 vault 路径（未探测到为空串） |

`startTaskSession` / `resolveTaskSession` 让"启动或复用会话"这件事留在 Task Graph 里：消费方（如 `dsh-im-dispatch`）只负责话题/任务意图和投递，不需要知道 TaskNotes 的 API、绑定字段或状态取值。状态回写由配置决定：`taskStatusOnDone`、`taskStatusOnFailure` 默认都为空（不回写状态；任务完成须由用户明确确认），只有显式配置时才在 `turn/end` 回写。

消费方用 `ctx.get('tasknotes')` 可选读取；没装本插件时自行降级。每次调用都现取 token、直连 TaskNotes，与页面快照缓存互不影响。
浏览器只访问同源路由 `/api/tasknotes-graph/*`；Host 半部（`index.js`）用 Bearer token 调 TaskNotes 的本地 HTTP API（默认 `http://127.0.0.1:8080`）。会话绑定写在任务的 TaskNotes 用户字段 `dsh_sessions`（List 类型，frontmatter key 同名）。

## 配置

- `newSessionPermission`（可选）：本插件**新建会话**时应用的 DSH 权限预设名，例如 `workspace-write`、`danger-full-access`；留空或省略时沿用 DSH 自己的新会话默认权限。作用于 Task Graph 界面的「开新会话」、`startTaskSession`（含 `open_task_session`、`resolveTaskSession` 新建的会话）；手动绑定已有会话或复用已有会话时不改权限。若配置了该字段但 `permissionPresets` 服务不可用或预设不存在，新建会话会明确报错，不会静默使用默认权限。

  ```yaml
  config:
    newSessionPermission: 'danger-full-access'
  ```

## 前置条件

1. Obsidian 桌面端运行中，TaskNotes → 设置 → Advanced → HTTP API 已启用。
2. 在 TaskNotes → 设置 → Properties → Custom user fields 新建一个 **List** 类型字段，Property Name = `dsh_sessions`。TaskNotes 只持久化已配置的用户字段；没有它时绑定会被拒绝（插件会给出提示）。
3. TaskNotes API token：在关系图页签里粘贴一次，会存进 DSH 凭证 `dsh-tasknotes-graph/api-token`；也可在 profile 的 `config.token` 配置。不要把真实 token 提交到仓库。

## 验证

```sh
$env:TN_TOKEN='<token>'; node scripts/verify.mjs   # Host 路由 + 组件渲染的端到端检查

客户端组件渲染部分需要同级的 `deepseek-harness` checkout（或用环境变量 `DSH_HARNESS_ROOT` 指定其路径）。
```


## 已知限制

- 右侧栏页签需要主区有会话（DSH 的右侧栏按会话挂载）；主区是全局页面时入口会提示先打开会话。
- 只读关系：不能在图上连/断依赖，也不编辑任务正文。
- 关系图对 120 个以上节点会降低迭代次数，超大 vault 需要虚拟化后再用。
- 任务数据按需拉取（首次打开、版本变化、操作后）；页面只轮询 `/version`，每 2 秒一次，页面不可见时跳过。
- 「归档」以 workspace 快照的 `archivedSessionIds` 为准：归档会话仍在 `sessions.list` 里，只是不在 workspace 视图里；既不在列表也不在归档集合的才算已删除。
