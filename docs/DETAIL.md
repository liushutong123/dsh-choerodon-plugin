# 猪齿鱼（Choerodon）

把猪齿鱼的账号、项目上下文、任务看板、评论与项目模型接进 DeepSeek Harness。

## 界面

样式全部是插件自带的 CSS（约 17 KB 规则），不用任何 UI 库、不引 CDN、不联网取样式：

- 颜色与圆角全部落在 DSH 的主题变量（`--dsw-alias-*`）上，**深浅色自动跟随宿主**，不再写死深色。
- 按钮、输入框、标签有 hover / active / focus-visible 三态与 120ms 过渡；
  之前是纯内联 style，hover 和键盘焦点都没有反应，这是「按钮看着不好看」的根因。
- 尊重 `prefers-reduced-motion`：开启减少动效时，过渡与动画全部关掉。
- 样式表在 `apply` 里挂一次，插件卸载时随 `ctx.effect` 一起收回，不会残留。

## 能做什么

- 左侧栏「猪齿鱼」入口，面板分两个标签页：
  - **模型接入**：登录、切换组织与项目、把项目模型写进 DSH 的模型选择器。
  - **任务看板**：按状态分泳道展示工作项，默认只看「我的」，也可以看全部；可以新建任务。
- 看板工具栏：
  - **我的 / 全部**：默认「我的」，切到「全部」就能看别人的单，进来不会默认看到一堆别人的任务。
  - **史诗筛选**、**经办人筛选**：都是多选下拉，支持搜索，勾选即重查；泳道上的数字是过滤后的真实总数。
    明确勾了经办人时以筛选为准，比如只勾同事就只看同事的，不再叠加「我的」。
  - **新建任务**：填概要、类型、优先级、经办人、工时、计划、描述，直接建成一条工作项。
- 卡片详情分**五个页签**（右上角 ✕ 关闭），每页只装一类内容，切到哪页才拉哪页的数据：
  1. **详情**：状态、经办人、优先级、史诗、计划、工时汇总、**附件**、可流转状态、描述，
     以及底部的「创建工作分支 / 复制为一条新任务（或复制并打开）」。
  2. **依赖与关联**：子任务（带快捷创建）、关联工作项（按「复制 / 被复制」方向分组）、模块与版本。
     子任务和关联里的编号都能点开，直接跳到那条工作项的详情。
  3. **工时**：工时日志的条数与合计、逐条流水（耗费小时、工作日期、说明、登记人、可删），
     顶部「登记工时」展开表单（耗费时间、工作日期、描述、剩余预估四档）。
  4. **评论**：评论列表（含回复）与发表框；正文写 `@姓名` 会转成平台提及。
  5. **操作记录**：谁在什么时候把哪个字段从什么改成了什么。顶部单独一块「经办人变更」，
     直接写明「某人 把经办人从 X → Y」，改完要分回给谁一眼就能看到。
- 卡片详情主体：
  - 工作项描述（富文本转纯文本，描述里的图片按缩略图展示，可点开）、状态、经办人、史诗、计划、工时。
  - **改经办人**：从项目成员里挑一个立即改过去，或「改为我」，或清空经办人。不用回网页点。
    成员用带搜索的浮层挑，和看板筛经办人同一个控件：默认只列前 10 条，输入**姓名或工号**就地筛。
  - **评论**：抽屉里直接读评论（含回复、附件）并发表新评论；正文写 `@姓名` 会转成平台的提及。
  - **改工时**：原始预估与剩余预估（小时）。
  - **登记工时**：和工作项详情里的「工时日志」页同一个接口。填耗费时间、工作日期、描述，
    剩余预估按网页端的四种口径处理（自动调整 / 不调整 / 设置为 / 缩减）；下面直接列出已登记的流水，
    合计小时数，单条可以删。登记完看板与工作项会一起刷新。
  - **可流转状态**：点一下就切过去；工作项已经建过会话时显示「已绑会话」，一键跳过去。
  - **复制为一条新任务**：按当前单复制一份，描述、优先级、经办人、史诗、预估/剩余工时、计划都抄过来，
    描述里注明来源单。
  - **创建工作分支**，两种开发方式：
    - **新建分支**：分支名固定为 `feature-<编号>` 或 `bugfix-<编号>`，例如 `bugfix-PROJ-456`。
      - 分支不存在：先切到来源分支并 `fetch` + `pull --ff-only`，再 `git worktree add -b`。
      - 分支已存在：直接复用它挂成 worktree，**不做任何合并**；只统计它比来源分支落后多少提交。
    - **固定分支（就地开发）**：选一个已经检出的分支（默认当前分支），直接用该分支的工作目录开会话。
      **不新建分支、不建 worktree、不动任何 Git 引用**，全程只读（`rev-parse`、`worktree list`）。
  - 建会话弹窗里先选**经办人怎么处理**：
    - **保持原经办人**（默认）：谁的单就还是谁的，未分配的也保持未分配；
    - **改为我**：把单认领到自己名下；
    - **指定的人**：从项目成员里选一个改过去。成员用带搜索的浮层挑（和看板筛经办人是同一个）：
      默认只列前 10 条，上面输入**姓名或工号**就地筛，几百人的项目也不用在一长串里翻。
    另外可以取消「同时把状态推进到开发中」，只建会话不动状态。
  - 目录在**主仓库目录下**的 `.worktrees/<分支名>`（仅新建分支模式）。
  - 上下文写进 `<仓库>/.dsh/choerodon/<编号>.md`，同时给会话注入一份精简要点。
  - 创建完成后**自动在仓库目录建会话**，标题 `PROJ-xxxx 问题摘要`，工作目录指向该 worktree，
    并把这个会话登记进仓库对应的工作区，弹窗关掉时直接选中它。
  - 会话走的是侧栏「新建对话」同一条创建路径（`sessionController.create`），所以**工具与权限和手动新建的
    会话完全一致**：preset 的插件树（`read`/`write`/`edit`/`pwsh`/`glob`/`grep`、技能目录、persona）都会挂上，
    默认模型也由宿主注入，不会出现「插件建的会话改不了文件」。
  - 工作项全文（编号、状态、经办人、计划、分支、目录、描述正文与图片链接）在建会话时**填进输入框草稿**：
    走会话自己的输入门面 `conversation.input.requestDraftInitialization`（和「点推荐提示词开新会话」同一条路），
    草稿里已有内容时保留不动。填草稿由**建会话那一步**触发，不挂在会话头组件上——
    空白会话首页根本不渲染会话头，挂上去就会变成「开进去是空的、发完第一条才冒出来」。
    绑定没就绪时每 200ms 重试，最多约 10 秒，期间会话一旦不再空白就放弃、绝不在对话开始后补。
    人可以照着看、改一句、甚至整段换成自己的说法再发，
    模型拿到的就是把关过的那份文本——不再由 Host 先 inject 一条用户消息。
  - 会话在发出第一条消息之前日志里没有可展示的节点（首条 `system/message` 与用户消息都由第一个回合写入），
    所以这份文本只能先放在输入框里。会话头右上角另有一个「本次工作项」入口（`/choerodon/session-brief`），
    点开是同一份原文，方便发出去之后再对照。界面填不进去（会话没在前台、输入框正在提交）时，
    客户端才调 `/choerodon/session-context` 让 Host 兜底 inject 一次，避免模型连任务描述都没见过。
- 模型以 `choerodon-` 前缀出现在 DSH 模型选择器里，例如
  `choerodon-DeepSeek-V4.1-Flash-1017`、`choerodon-GLM5.3`。

## 有新任务时会提醒

插件每 60 秒查一次「有没有人把新单分给我」：

- 侧栏「猪齿鱼」那一行末尾出现红色角标 `n`，悬浮时显示条数；侧栏收起时是图标右上角的小红点。
- 打开面板时顶部出现一条提示：**有新任务（n）**，带前几条的编号，可以点「去看板」或「全部已知」。
- `n` 是「经办人是我、且不是我上次见过的」工作项条数。它**会跳跃**：确认过一批、或者别人把单收回去，
  数字就会变小甚至归零；新分来一条，它就加一。
- 检测口径是「我名下所有工作项」的 id 集合，所以别人把一张很早创建的老单改派给我，也会被算成新任务。
- 点「全部已知」后这批单并入基线，角标清零；也可以让模型调 `choerodon_inbox` 带 `acknowledge: true`。

站内消息未读数（网页右上角铃铛）也在同一次请求里带回来；那个服务在部分环境里没装，
读不到就按 0 处理，不影响角标。

## 给模型的工具

| 工具 | 用途 |
|---|---|
| `choerodon_board` | 按泳道读取任务看板，`mine` 默认 true 只看自己经办的，给 false 看全部；`epic`/`assignee` 按名称包含匹配（逗号分隔多个），`epicIds`/`assigneeIds` 按 id 精确筛选；条目带 `epic`/`sprint`/`estimateTime` |
| `choerodon_issue` | 读取单个工作项的详情与可流转状态，支持传工作项编号如 `PROJ-123` |
| `choerodon_comment` | 不传 `body` 读评论（含回复、附件），传 `body` 发评论；`markdown` 做格式转换，`mention` 指定要 @ 的人 |
| `choerodon_create_issue` | 建工作项；给 `copyFrom` 就是按现有工作项复制一份；给 `seed`（测试环境 id ± 值集规格）就把种子数据去处一起记下来，`seed.apply=true` 时建完直接落库 |
| `choerodon_seed` | 往测试环境落种子数据（值集头 + IDP 明细）：`targets` 看去处 → `plan` 看差异清单（不写）→ `apply` 带 `confirm: true` 才写 → 回读残差，`residual` 为 0 才算完成；`history`/`report` 读快照 |
| `choerodon_estimate` | 改原始预估 / 剩余预估工时（小时） |
| `choerodon_worklog` | 登记或查看工时日志：给 `workTime` 就是登记一条，不给就读已有流水与合计；`residualPrediction` 选剩余预估口径 |
| `choerodon_activity` | 读操作记录：谁在什么时候把什么字段从什么改成什么；单独给 `assignees` 列出经办人变更，用来回答「这张单现在归谁、是谁分的」 |
| `choerodon_inbox` | 看站内未读数与「新分给我的任务」；`acknowledge: true` 把当前这批并入已知、角标清零 |
| `choerodon_update` | 改状态（必须在可流转状态里，如 `开发中`、`待测试`、`已完成`）或改经办人（姓名、工号、用户 id 或 me），`clearAssignee` 清空；流转到需要审批的状态时可带 `comment` |
| `choerodon_worktree` | 按工作项创建 worktree 与分支，返回可直接使用的目录 |

会话里直接说「置为待测试」「把这条转给张三」「在这条下面留个评论说已经修了」，模型就会调对应工具。

## AI 伙伴（v0.15.0）

面板第三个页签，把上面这张工具表搬到面板里用：不离开猪齿鱼就能问项目、改工作项。

**数据流**：`POST /choerodon/companion/chat` → SSE 事件流。事件只有六种：

| 事件 | 作用 |
|---|---|
| `meta` | 本次用的 provider/model、项目名、工具数 |
| `delta` | 文字增量，前端直接追加 |
| `tool` | 模型要调工具，带 `id` 与人话标签（「查看我的看板」） |
| `tool-result` | 执行结果的一行摘要 + `ok` |
| `note` | 非本轮回答的提示（例如工具轮数到上限） |
| `error` / `done` | 收尾 |

**循环**在宿主里跑：`ctx.llm.stream` → 收到 `finish` 时看 `block-end` 里有没有 `tool-call`；
有就执行、把 `tool` 结果消息接进历史再来一轮，最多 6 轮。AI 伙伴默认跟随 DSH
（`ctx.agentDefaultModel.currentSelection()`），也可单独指定服务商和模型，不修改宿主默认值。

**消息形状**是自己拼的，字段与宿主 `createUserMessage` 一致（`id`/`role`/`content`/`source`），
接工具调用时再补 `tool-call` 块与 `role:'tool'` 的 `toolCallId`。适配器只读这几样，
不依赖会话对象，所以面板对话不会在侧栏留下一堆会话记录。

**工具表复用**：`apply()` 里注册 `choerodon_*` 时顺手收进 `plugin.companionTools`，
`choerodon_delete_issue`（不可逆）与 `choerodon_worktree`（动仓库）不进这张表——
AI 伙伴不能删工作项、不能建分支，这两件事仍由人在面板里点。

**前端**只收事件，不持有平台 token；`needsRestart` 用来区分「界面新了、进程还是旧插件」，
遇到 404「宿主没有这条接口」时提示重启，而不是报一句看不懂的接口错误。

已知边界：一次 `POST` 对应一轮完整回答，用户点「停止」走 `AbortController`，
宿主侧的 `res.on('close')` 会中断模型与工具。

### 会话（v0.11.0）

面板左侧是 AI 伙伴自己的会话列表。会话不是 DSH session，也不在猪齿鱼平台上建会话：
它只是本机的一组文件，用来「刷新不丢、能删」。

```
$DSH_HOME/choerodon-harness/companion/
  index.json                     # [{id,title,createdAt,updatedAt,count}]，列表只读它
  <uuid>.json                    # {version,id,title,createdAt,updatedAt,messages[]}
```

- 写文件是「临时文件 + rename」的原子写，权限 0600；索引坏了会从会话文件重建（正文还在，列表就能恢复）。
- 删除是真删：`rm` 会话文件并从索引摘掉，没有软删/回收站；界面会先 `confirm`。
- 一个会话最多留 300 条消息（`COMPANION_SESSION_LIMIT`），超出从最老的截断；模型上下文只看最近 30 条。
- 会话 id 必须是 uuid，`DELETE` 用的是 `POST /companion/sessions/delete`，路径里不拼 id，避免穿目录。

接口（都在 `/choerodon` 下，走宿主准入）：

| 接口 | 作用 |
|---|---|
| `GET /companion/sessions` | 列表，按 `updatedAt` 倒序 |
| `GET /companion/sessions/get?id=` | 读一个会话（含 messages / tools / skillName） |
| `POST /companion/sessions/new` | 新建，可选 title |
| `POST /companion/sessions/rename` | 改标题 |
| `POST /companion/sessions/clear` | 清空消息，保留会话 |
| `POST /companion/sessions/delete` | 删会话（文件 + 索引） |

`POST /companion/chat` 现在优先带 `sessionId` + `message`：历史取自主机文件，这一轮的用户问题在调模型前就落盘，
回答在流结束时落盘（中途失败也会把已生成的部分存下）；不带 `sessionId` 时退回原来的无状态问答。
首条问题会自动成为标题（取前 24 个字符）。

### v0.11.1 修复：测试工程师技能的「任务执行不完整」

症状：选了「HFINS 测试工程师」技能跑一张单，界面停在「我先读一下这个工作项的内容。」后面就没有正文了，
工具记录停在第 3 个调用，没有报错。会话文件里那条 assistant 记录的 `text` 是空的。

定位（隔离实例 + 每轮结束原因打点）：

```
{"round":0,"calls":1,"answer":12,"finishKind":"tool-calls"}
{"round":1,"calls":2,"answer":0,"finishKind":"tool-calls"}
{"round":2,"calls":2,"answer":0,"finishKind":"tool-calls"}
{"round":3,"calls":0,"answer":0,"finishKind":"max-tokens"}   ← 这里
```

两个 bug 叠在一起：

1. `COMPANION_MAX_TOKENS = 4096` 是写死的：测试工程师要吐 15 列 CSV 用例，一轮输出很容易撞顶。
2. 循环只认 `error` / `aborted` 两种结束原因，`max-tokens` 被当成正常结束：
   `calls.length === 0` → 直接 `done`，把「本轮什么都没输出」当成回答完成。
   于是界面上就是一个只有工具条、没有正文的气泡。

修法：

- 不再硬塞 `maxTokens`，交给模型自己的默认输出上限（pi-ai / deepseek 适配器各有默认值）。
- 认 `finishKind === 'max-tokens'`：把已输出的部分接进历史，追加一条「继续，从断点往下写、不要重复」，
  自动再跑一轮；最多续 `COMPANION_CONTINUATIONS = 2` 次。续写内容与前面合并成同一条 assistant 记录，
  不会在会话里多出一堆半截消息。
- 续写用尽仍未结束时，正文末尾加一句「回答到模型输出上限被截断，说「继续」可以接着往下写」，并推一条 `note`。
- 步骤上限从 6 提到 12（`COMPANION_MAX_ROUNDS`）：技能流程经常要「详情 → 评论 → 关联 → 建子任务」。
- 什么都没产出（无正文、无工具）时不落盘空回复，避免出现空白气泡。

同一个问题修复后：一次跑完 6300 字（16 条用例的 CSV + 待确认项 + 收尾提问），没有截断提示、没有报错。

### 截图与 Excel（v0.11.2）

**截图进对话**。工作项的图有两个来源，取法不同：

- 描述里 `<img src>` 的图在**公网桶**（`<桶名>-public.obs.<region>/agile-service/...`），直链就能取；
  用 `hfle/v1/files/redirect-url?bucketName=private` 换签名反而会 404（路径会被改写成 `gile-service`，实测）。
- 附件里的图在**私有桶**，必须走 `redirect-url` 换预签名地址。

`issueImages()` 先合并这两个来源成清单；取第 N 张时下载字节、按魔数判类型（OBS 有时给
`application/octet-stream`）、限制 8MB，然后 `ctx.attachments.saveImage({ data, mediaType, name })`
拿到 `ImageAttachmentRef`，把 `{ type: 'image', attachment: ref }` 作为 tool 消息的内容块回给模型。
循环原来只会把工具返回值 `JSON.stringify` 成文本，这里改成「工具返回 `content` 块数组时原样放进
`role:'tool'` 消息」，否则图片会被折成字符串。

面板要看缩略图：`GET /choerodon/companion/image?id=<attachmentId>` 从会话文件的工具记录里找回完整
引用（`attachmentId / mediaType / bytes / width / height`）再 `readImage`，直接吐字节。

**Excel 真文件**。没有引第三方库，`buildXlsx()` 现写一个只存储不压缩的 zip 包：
`[Content_Types].xml`、`_rels/.rels`、`xl/workbook.xml`、`xl/_rels/workbook.xml.rels`、
`xl/styles.xml`、`xl/worksheets/sheet1.xml`，单元格用 `inlineStr`，表头加粗、冻结首行、列宽按内容粗估。
CSV 解析支持引号字段、字段内逗号/换行与 `""` 转义（技能吐出来的就是这种 CSV）。文件落在
`$DSH_HOME/choerodon-harness/exports/<时间戳>-<名字>.xlsx`，`GET /choerodon/companion/export/download?name=`
提供下载（只允许 exports 目录下的 `.xlsx`，拒掉 `..` 与路径分隔符）。

实测（隔离实例、真实模型）：一句「为 PROJ-123 写 3 条测试用例并导出 Excel」→ 模型自己 `use_skill`
加载测试工程师技能 → 读工作项 → 看截图（提到了截图里的字段）→ 调 `choerodon_export_excel`；
下载回来的文件用 openpyxl 读回：`sheet=测试用例`、`A1:O4`、3 行 15 列，中文/引号/多行都正常。

### 从工作项一键开会话（v0.12.0）

看板 → 工作项详情 → 工时字段下面的「AI 伙伴」：选技能 →「开会话」。链路是：

1. 抽屉里的技能下拉读 `GET /skills`；
2. 点按钮时把 `{ issue: {id,num,summary}, skill: {code,name} }` 交给面板，面板切到「AI 伙伴」页签；
3. AI 伙伴页签用 `POST /companion/sessions/new` 建会话（带 `issue`/`skill`），标题取「编号 · 技能名」；
4. 立刻 `POST /companion/chat` 发第一句：`请用「<技能>」技能处理工作项 <编号>（<概要>）…`，
   这一句带 `sessionId`，所以渲染从空白开始，不会把上一个会话的消息带进来；
5. 处理完清掉这个一次性请求。

会话文件里因此多了两个可选字段：

```json
{ "issue": { "id": "...", "num": "PROJ-123", "summary": "..." },
  "skill": { "code": "c7n-test-engineer", "name": "HFINS测试工程师" } }
```

`companionChat` 解析技能时改成 `显式传的 skill || session.skill.code`：所以在 AI 伙伴页签接着聊，
即使下拉没选，也会沿用会话绑定；索引里也带 `issueNum` / `skillName`，列表行能看到是哪张单哪个技能。

v0.12.2 起，抽屉里的技能下拉**选中即触发**（`onChange` 直接调 `onStartCompanion`），
不再需要点按钮或自己写提示词。（v0.15.2 起去掉了「直接聊」按钮和下拉下方那段说明文字；
技能目录拿不到时整块不显示，不留空白说明。）
首句由前端拼好：`现在用「<技能>」技能开始处理工作项 <编号>（<概要>）…按这个技能的步骤直接做完…`，
只有技能要求先交人审阅、或必须人拍板时模型才停下来问。

### v0.13.0 修复：选了技能却没真正开工

现象：选完技能，会话列表里多出「PROJ-1001 · HFINS测试工程师」，但 **count=0** ——
会话建出来了、技能也绑上了，第一轮消息一条都没有，模型根本没跑。

根因是客户端把开工拆成了三步：`建会话 → 读会话 → 发第一轮`。中间每步都会 setState，
于是 `send` / `messages` 这些依赖变化 → 承载开工逻辑的 `useEffect` 重跑 → 上一次的 cleanup
把 `cancelled` 置真；异步链走到 `if (cancelled) return` 就直接返回，第一轮被丢掉。
（同样的写法在 0.12.1 还引发过 `Cannot access 'send' before initialization` 的白屏。）

修法：把编排搬到宿主，一次请求做完——

```
POST /choerodon/companion/kickoff   { issue:{id,num,summary}, skill:{code,name} }
  → SSE: {t:'session', id, title}
       {t:'meta'|...} {t:'skill',...} {t:'delta'|...} {t:'file'|...} ... {t:'done'}
```

宿主内部 `createCompanionSession` + `companionChat` 顺序执行，客户端只负责渲染事件流，并且用
**空依赖的挂载 effect** 触发一次（`kickoff` 只会在切页签前注入），不再依赖会变的函数身份。

配套补了两个 harness：

- `kickoff-harness.mjs`：用最小 React 渲染 `CompanionTab` 并执行挂载 effect，断言真的发出了 `/companion/kickoff`（带单号与技能）。
- 实测（隔离实例）：一次 kickoff 产出 25 条用例 × 15 列 Excel，会话落盘 `count=2`、9 个工具记录、文件记录在案。

### v0.14.0：切走就停——把「连接断开」和「用户取消」分开

现象：AI 伙伴正在跑，切到侧栏的本地会话（或任何别的面板），这一轮就停了。

根因在路由里：`res.on('close', () => controller.abort())`。SSE 是挂在页面连接上的，
面板一卸载、连接一断，宿主就把它当成用户取消，`ctx.llm.stream` 立刻中止。

修法：**一轮回答挂在会话上，不挂在连接上**。

- 每个会话登记一个 `AbortController`（`companionRuns: Map<sessionId, {controller, startedAt}>`），
  路由只负责 `trackCompanionRun` / `untrackCompanionRun`，不再监听 `res.close`。
- 新增 `POST /companion/sessions/stop { id }`：面板上的「停止」走这里；删除会话也会先 abort。
- 连接断开后 `sseWrite` 写入已关闭的 socket 会静默失败（`res.destroyed` 提前返回 + 兜住 `error` 事件），
  模型与工具调用照常跑完，结束时 `remember()` 落盘。
- 会话列表与详情带 `running` 字段；面板在有人跑着时每 3 秒刷新一次列表，当前会话跑完就自动重新读；
  另外用 `localStorage['choerodon.companion.last']` 记住停留的会话，切走再回来接回原来那个。
- 同一会话重复提交返回 409「上一轮还在跑」，避免两轮同时写一个会话文件。
- `deletedCompanionIds` 兜底：会话被删后，正在跑的那一轮收尾时不会把文件重新写回来。

实测（隔离实例）：kickoff 发起 3 秒后强行断开 curl → 宿主继续跑约 150 秒跑完，会话 `count=2`、
11 个工具记录、Excel 生成；另起一轮 8 秒后调 `/companion/sessions/stop` → 3 秒内 `running=false`，会话只留用户那条消息。

### v0.14.1：一个会话在跑，别的会话就删不掉

症状：AI 伙伴里有一轮正在跑，去删另一个会话，按钮点不动（或点了没反应）。

原因全在客户端：删除按钮写成 `disabled: busy || deleting === row.id`，`removeSession` 开头也是
`if (busy || deleting) return`。`busy` 是「本页签正在流式接收」的全局标记，有会话在跑就恒为真，
于是所有删除（以及切换会话）都被一起挡住了。宿主侧本来就没问题。

修法：

- 删除只挡「另一个删除正在进行」（`Boolean(deleting)`），不看 `busy`；确认框会写明
  「这一轮还在跑，会先停下来」。
- 删的如果是当前正在看的那条：先 `detach()`（本地流安静收掉，不写「已停止」、不弹错），
  再调 stop + delete；删别的会话则只 delete，跑着的那一轮不受影响。
- 会话切换也放开：`detach(); openSession(id)`，宿主那轮继续跑，切回来时列表里还能看到「运行中」。
- 新建、清空同理：清空一个运行中的会话会先 stop，避免它跑完把内容又写回来。
- 会话列表的删除按钮改成「有删除在飞时整列禁用」，避免并发删除互相踩。

实测（隔离实例）：A 正在跑 → 删 B 返回 `{"ok":true}`，A 仍在跑；再删 A → 返回 ok，列表清空、
文件只剩 `index.json`，后台那一轮被中止。

### v0.15.0：看板按工作项类型着色

平台的类型编码只有 `story / bug / issue_epic / sub_task`，而后端、前端、测试、设计**都是 `sub_task`**，
只靠 typeCode 分不出来；卡片原来读的还是 `item.typeName`，而 `/board` 实际给的是 `item.type`，
所以类型标签一直是空的。这次一起修掉：

- `/board` 的条目补 `typeCode`（编码判大类，名字判细分）；
- 客户端 `issueTypeKey()` 先看编码（`issue_epic`/`story`/`bug`），再看名字里的「后端/前端/测试/设计」，
  顺序上史诗先于故事（「史诗」名字里也含「故事」二字），其余归为 other；
- 卡片类名带 `c7n-type--<key>`，左缘 3px 与类型胶囊共用 `--c7n-type-tone`；深浅色各一套：

| 类型 | 浅色 | 深色 |
|---|---|---|
| 故事 story | `#0f8a4a` 翠绿 | `#3ddc97` |
| 缺陷 bug | `#d92d20` | `#ff6b5e` |
| 史诗 epic | `#7c4dff` | `#b794ff` |
| 后端 backend | `#1e40af` 深海军蓝 | `#93b4ff` |
| 前端 frontend | `#0284c7` 天蓝 | `#38bdf8` |
| 测试 test | `#6f8320` 橄榄绿 | `#d9e77a` |
| 设计 design | `#0f766e` 青绿 | `#5eead4` |
| 其他 other | `#6b7280` | `#9aa3b2` |

色相刻意拉开：蓝系两支（海军蓝 vs 天蓝）色相差 ≥15°，绿系三支（翠绿 149° / 橄榄 71° / 青绿 175°）两两也有明显色相或明度差；
所有浅色主题色值在白底上的对比度都 ≥4.0（`board-harness.mjs` 里直接断言这两条，改配色时不会悄悄退化成看不清）。

- 看板工具栏下面加了一行图例（圆点 + 名称），颜色与卡片一致；
- `board-harness.mjs` 用桩数据真渲染看板：8 种类型各一张卡片，逐一断言 `c7n-type--<key>` 与标签文字。

### v0.16.0：停止按钮、生成中草稿、按钮样式

三个体验问题一起处理：

1. **后台跑着时没有「停止」**：按钮原来只在本地 `busy`（正在接收流）时出现；切走再回来时本地没有流，
   于是看得到「运行中」却停不了。现在条件改成 `busy || currentRunning`，点了先调
   `POST /companion/sessions/stop`，再收本地流，并立刻刷新列表把「运行中」标记刷掉。
2. **切回来只看得到「问」和空白**：宿主原来只在整轮结束时落盘一次。现在流式过程中维护一条草稿消息：
   - 每个 text-delta 触发一次节流保存（≥1.2s 一次），工具结果那一刻强制保存一次；
   - 草稿带 `draft: true`，结束时同一条记录「转正」（去掉标记），不会多出一条重复消息；
   - 中止/失败时 `remember()` 也把已有内容转正保存，所以停下来的半成品留在会话里。
   客户端看到 `running` 且本地没有流时，在最后一条消息下方显示「正在生成…」（没有助手消息就补一个占位气泡）。
3. **会话列表长得像纯文本**：`.c7n-csrow` 改成描边卡片（悬停加深、选中用强调色描边），
   删除按钮加边框，导出文件从虚线下划线链接改成胶囊按钮；`focus-within` 有焦点边框。

实测（隔离实例）：kickoff 3 秒后断开连接 → 8 秒时读会话已是
`{role:'assistant', draft:true, textLen:17, tools:1}`；跑完后同一条变成 `textLen:1706, tools:7` 且 `draft` 消失；
另起一轮 9 秒后 stop → 草稿保留为最终内容（`textLen:17, tools:2`，`draft` 已被清掉）。

v0.16.1：把「新建」「重命名」「清空」从 ghost（透明底）换成常规按钮——新建用主色实心，
重命名/清空用带边框的次级按钮；「停止」保持 danger 描边。这些按钮的高度、圆角、聚焦环都走 `.c7n-btn` 那套。

v0.16.2：再按语义分色——重命名用新增的 `.c7n-btn--accent`（强调色文字 + 描边，悬停淡蓝底），
清空用 `.c7n-btn--danger`（红色文字 + 红描边），和「停止」一致；破坏性动作不再和普通操作同色。

v0.16.3：清空改成黄色（新增 `.c7n-btn--warn`），与红色的「停止」区分：清空只是清消息、会话还在，
停止是打断正在跑的一轮。黄色文字用 `color-mix(78% warn, 主题前景)` 压深一点，白底上对比度约 4.9:1。

v0.16.4：
- 发送键的条件从 `busy` 扩到 `busy || currentRunning`，文案「回答中…」并置灰——后台跑着的会话也不会让你再发一条（宿主本来会 409）。
- 「新建」不再被 `busy` 禁用：从看板一键开工、本地正在收流时也能新建，`newSession()` 会先 detach 本地流，旧会话在后台继续跑完。
- 快捷提问按钮同样按 `busy || currentRunning` 置灰，避免点了才 409。

v0.16.5：运行中把「重命名」「清空」也禁掉（条件 `busy || currentRunning`）。
清空原本会先 stop 再清，但「清空一个正在跑的东西」这个动作容易被误解，干脆等它跑完或先点停止。
`clearSession()` 里的 stop 分支保留，供 API/其它入口调用。

v0.16.6：导出文件名去掉时间戳前缀。原来存成 `${Date.now().toString(36)}-${base}`（例如
`mx5xsykj-预提反冲_测试用例.xlsx`），本意是防重名，结果模型把带前缀的路径念进回答里，看着像乱码。
现在直接用用户给的名字，只有同名文件已存在才加 `(2)`、`(3)`；工具返回的 `file/name/label` 三者一致，
下载链接与气泡文字也不再出现前缀。

### v0.16.7：明明生成了 Excel，用户却以为没生成

现象：从工作项一键开工，第一轮回答里写着「Excel 已生成」，用户却说没看到文件，提醒一句之后模型才重做一份 `(2)`。

查会话文件后确认：**第一轮确实调用了 `choerodon_export_excel`，文件也真写出来了**（44KB，工具记录里带 `file`），
实时流和回看都能渲染出下载入口。问题有两层：

1. 下载入口只是工具条里一个 11.5px 的小胶囊，夹在一堆工具摘要中间，几乎看不见；
2. 回放历史时只喂给模型「回答正文」，**不带工具结果**，所以用户说「你没生成」时，模型没有证据反驳，
   顺着承认并重做（于是出现 `(2)`）。

修法：

- 助手消息里只要有生成文件，就在正文下面渲染一张**文件卡片**（XLSX 徽标 + 文件名 + `行 × 列`，整张可点下载）；
- 组装历史时给 assistant 消息追加「（这一轮已生成文件：…，面板里可下载）」，让模型知道上一轮产出了什么；
- 系统提示加两条：一键开工时不要反问「要不要生成 Excel」；生成后必须报出文件名，追问时先看历史里有没有现成文件。

验证：用真实会话文件（`765afaff…`）走一遍渲染，两轮各自出现 1 个文件卡片 + 1 个缩略图；实时 kickoff 流里
`file` 事件也能渲染出卡片。

v0.16.8：文件不能就地打开。原来卡片只能「下载」，用户得去下载目录找文件、再双击打开。
现在加两条宿主路由与卡片上的三个动作：
- `POST /companion/export/open { name }`：Windows 走 `rundll32 url.dll,FileProtocolHandler <path>`（比 `cmd start` 少一层转义，
  中文/空格路径都稳），macOS 走 `open`，Linux 走 `xdg-open`；文件仍在 `exports/` 里，编辑后保存即写回同一份。
- `POST /companion/export/reveal { name }`：`explorer /select,<path>` 定位文件。
- 卡片的「打开 / 下载 / 文件夹」三个按钮；文件名仍做白名单校验（不允许路径分隔符与 `..`），只认 `exports/` 下的 `.xlsx`。
实测：`/open` 传不存在的文件返回 404、传 `../x` 返回 400、下载路由行为不变。
（隔离实例里 `/open` 会报 `spawn EPERM`，是因为该实例由 DSH 沙箱进程拉起；实测同一 `execFile` 在完整权限下
`spawn ok`，桌面版 DSH 进程不在沙箱内，点击「打开」可正常唤起 Excel/WPS。）

v0.16.9：「文件夹」点了没反应。原来用 `explorer.exe /select,<完整路径>`，这条命令在带空格/中文的路径上
经常解析失败：Explorer 直接退出，既不开窗口也不报错，前端看起来就是「没反应」。
改成 `explorer.exe <目录>` 直接打开 exports 目录（`explorer` 起不来时退回 `rundll32 url.dll,FileProtocolHandler <目录>`）；
按钮同时从 ghost 改成带边框的常规按钮，和「打开/下载」风格一致。

v0.16.10 / v0.16.11：桌面版宿主里「文件夹」仍然打不开，日志显示 `via: explorer`、进程起来了但没有窗口。

排查：宿主是 `dsh-desktop-host`（Electron 以 Node 模式跑），`import('electron')` 拿不到 `shell`，只能 spawn；
而 `explorer.exe` 的 DDE 交接在无控制台父进程里会静默失败——返回成功却没有窗口，前端看不出异常。

改法（v0.16.11）：不再信任「进程起来了」这件事，改成**按顺序试 + 数窗口验证**：
1. Electron `shell.openPath`（真有 shell 时最稳）；
2. `explorer.exe <目录>`；
3. `explorer.exe /n,<目录>`（强制新窗口，绕开 DDE 复用）；
4. `rundll32 url.dll,FileProtocolHandler <目录>`；
5. `cmd.exe /c start "" <目录>`。
每种方法后等 1.2 秒，用 `Shell.Application.Windows()` 数一次窗口数；没增加就换下一种，并逐条写进
`%USERPROFILE%\.dsh\choerodon-harness\open.log`。全部失败时，卡片顶部报错并把目录路径复制到剪贴板。

实测（完整权限实例）：`before: 0 → explorer → after: 1`，接口返回 `{"ok":true,"via":"explorer"}`，
窗口确实出现；沙箱实例里所有 spawn 会 EPERM，接口返回结构化错误而不是假装成功。

v0.16.12：终于定位到真正的坑——**窗口被建成了隐藏窗口**。
日志里 `before/after` 一直在涨，但 `Shell.Application.Windows()` 查出来 `Visible=False`：
spawn 时传了 `windowsHide: true`，Explorer/Excel 的新窗口继承了 `SW_HIDE`，进程、窗口句柄都在，用户就是看不到。

修法：
- 启动 GUI 程序（explorer / rundll32 / cmd start）时**不再传 `windowsHide`**；
- 判断成功改成数**可见**窗口（过滤 `$_.Visible`）；
- 每次尝试后顺手把可能被隐藏的同目录窗口 `Visible=$true`（`unhide` 也算一种成功方式）；
- 日志多记一个 `hiddenShown` 字段。

实测：同样的点击，窗口 `visible=True`，日志 `before: 2 → explorer → after: 3`；隐藏窗口被显式显示后也计入成功。

v0.16.13：点「打开」时 Excel 明明开了，界面却报「rundll32: 没有出现窗口；cmd-start: 没有出现窗口」。
原因还是验证方式：0.16.11 起用「资源管理器窗口数」判断成功，但**打开 xlsx 是 Excel 接管，不会新增 Explorer 窗口**，
于是每次都判失败、把两种方法都试完、最后抛 500。
修法：验证只对「打开文件夹」启用（数可见的 Explorer 窗口）；「打开文件」只要进程成功拉起就算成功，
日志记 `after: "not-applicable"`。实测 `POST /export/open` 返回 `{"ok":true,"via":"rundll32"}`，
Excel 进程数增加（测完按新 PID 关闭，不影响已有实例）。

v0.16.14：点「打开/文件夹」时提示条把聊天区往下压，消息像被「刷了一遍」，得重新滚到文件卡片。
原因是提示做成了一条占位的 banner（插在消息区上方）。改成**浮层 toast**：
`.c7n-toasts` 绝对定位在会话区右上角、不参与 flex 布局，出现/消失都不改变消息区高度；
另外 `openExport`/`revealExport` 前后各钉一次滚动位置（`requestAnimationFrame` + 60ms 兜底），
即使有别的重排也不会把消息顶走。

v0.16.15：Excel 两个显示问题。
1. 多行步骤（`\n`）在单元格里不折行、行高也不够：原来正文单元格没有 `wrapText`，行也没设高度。
   现在正文 `cellXfs` 带 `<alignment vertical="top" wrapText="1"/>`，并按内容**算行高**：
   每行取各列估算折行数的最大值（中文按 2 字符宽，列宽按内容估算），`ht = lines × 15 + 4`，上限 409；
   表头行固定 24。打开即按内容高度显示，不用再进单元格敲回车。
2. 表头改成**蓝底白字**：`fills` 加 `FF1F4E79` 实心，表头字体白色加粗、水平垂直居中、可换行。
openpyxl 校验：`B1.fill=FF1F4E79`、`font.color=FFFFFFFF`、居中、`B2.wrap=True`、3 行内容行高 49、2 行 34。

v0.16.16：技能刚在平台发布，插件却像没更新。
原因有两层：
1. `skillDetail`/`skillCatalog` 原来有 10 分钟缓存，刚发布的 v2 可能在 TTL 内命中旧值；
2. 更关键的是，v2 正文里那三处改动**确实没有生效**（流程总览没有「两条路径」、§5 路径仍是
   `<模块编号>_<模块名>` 目录、自检清单没有「三列残留」）——AI 读的是 v2，说的也是事实。
改法：
- 一键开工与会话内 `use_skill` 都改成 `{ force: true }` 强制取最新，不再被 TTL 挡住；
- `use_skill` 返回与系统提示都带上**平台版本号与更新时间**，回答里技能标签显示「技能：XXX vN」；
- 系统提示明确写「读不到 scripts/ 与 references/，不要假设脚本细节」；
- 对话消息落盘 `skillVersion`，回看历史也知道当时用的是哪一版。
另外实测：技能包 zip 在私有 OBS（403），`use_skill` 只返回 `SKILL.md`，脚本是否已同步 13 列无法由插件验证。

### v0.17.0：插件能读技能包里的真实文件了

`use_skill` 只拿得到 SKILL.md，`scripts/`、`references/` 在私有 OBS 的 zip 里，直连 403。
这次补上一条完整链路：

1. `skillPackage()` 取当前生效版本记录（`fileUrl` + `packageSha256`）；
2. 宿主调 `c7n file download <fileUrl> --bucket private` 换签名地址下载 zip（只认 zip）；
3. `tar -xf` 解压（Windows 10+ 自带 bsdtar），失败退回 PowerShell `Expand-Archive`；
4. 缓存到 `$DSH_HOME/choerodon-harness/skill-cache/<技能id>-v<版本>-<包哈希前10位>/`，版本一变自动换目录；
5. 包里通常有一层顶层目录（`c7n-test-engineer/`），`skillPackageRoot()` 自动剥掉，路径按 `scripts/...` 写即可；
6. 新工具 `read_skill_file({ code, path? })`：不传 path 返回文件清单，传了返回文本内容（只允许 md/csv/py/json 等文本，单文件 ≤200KB，拒绝 `..`）。

实测（真实账号）：`read_skill_file('c7n-test-engineer')` 返回 7 个文件；读
`scripts/generate_testcase_assets.py` 得到 `HEADERS = ["标题编号","标题",...]`、`REQUIRED_COLUMNS` 含 `标题编号`；
`references/sample_testcase_input.csv` 首行是 13 列——v2 包与 v2 正文一致。
本机没有 c7n 时给明确提示（装好并 `c7n login`，或用 `DSH_C7N_CLI` 指定路径）。

### v0.18.0：能按技能要求真的跑脚本

之前只能读包、不能执行，导致技能正文要求「只能调 `scripts/generate_testcase_assets.py`」时，AI 只能用内置导出顶替。
新增工具 `run_skill_script({ code, script, args, cwd, timeout })`：
1. 只允许技能包 `scripts/*.py`，参数数组（不拼 shell），默认 120s、上限 300s；
2. 用 `uv run <包内脚本> <args>` 执行（`DSH_UV` 可指定 uv；找不到时给安装提示）；
3. 解析脚本输出的 JSON 摘要（`output_xlsx`、`case_count`），把产物复制进 `exports/` 并返回 `file/name/label/rows`，
   面板直接出「打开/下载」卡片；
4. 每次执行追加一行到 `choerodon-harness/skill-exec.log`（技能、版本、脚本、参数、cwd、退出码、耗时、产物）；
5. 默认开启，`DSH_SKILL_EXEC=off` 可整体关闭。

实测（v3 包）：`uv run generate_testcase_assets.py --input 测试管理/中间产物/...csv --output 测试管理/测试用例/...xlsx`
退出码 0、耗时 271ms；产物 5589 字节、3 行 × 13 列、表头 `4472C4` 蓝底白字、`C2` 自动换行；
`case_count=2` 正确回填到文件卡片。
注意：该脚本只接受相对路径（输出必须在 `测试管理/` 下），`cwd` 要传工作区根目录；用绝对路径会被脚本自己拒绝。

v0.18.1：「一步到位」——AI 不用再要求用户手工建 CSV。
`run_skill_script` 新增 `inputFiles: [{ path, content }]`：执行前按 `cwd` 把 CSV 等文件落盘（只允许相对路径、拒绝 `..` 与盘符，
自动建父目录），随后再 `uv run` 脚本；返回值里带 `inputFiles` 回执。`cwd` 不存在时会自动创建。
系统提示同步要求：脚本需要 CSV 时把全文放进 `inputFiles`，不许让用户自己建文件。

实测：`inputFiles` 写入 `测试管理/中间产物/M09_预提管理/v1_testcase_input.csv` →
脚本 exit 0、`case_count=3`、`warnings=[]` → 产物 `测试管理/测试用例/M09_预提管理/v1_测试用例.xlsx`
自动复制进 `exports/v1_测试用例.xlsx`，openpyxl 校验 4 行 × 13 列、表头 `4472C4`、`C2` 自动换行。

v0.18.2：同一次生成出现两份文件。根因是 `skillRun` 把脚本产物「复制」进 `exports/` 供面板下载，
而脚本本来已经写到了用户指定目录——于是用户目录一份、`exports/` 一份。
改法：**不再复制**。新增产出登记表 `choerodon-harness/produced-files.json`（`ref → {path,name,at}`，
读时顺手清理已删除的条目）：
- `skillRun` 只登记原路径并返回 `file.ref`；
- `/companion/export/download|open|reveal` 接受 `ref`：命中登记表就操作那份原文件，否则按老逻辑走 `exports/` 下的文件名；
- 前端卡片把 `ref` 带上（会话消息里也持久化 `ref`），「打开/下载/文件夹」都指向用户指定路径那一份。

实测：脚本产物 `测试管理/测试用例/M09_预提管理/t3_用例.xlsx` 生成后，`exports/` **没有新增文件**；
登记表命中 `ref -> 原路径`；按 `ref` 下载返回 200（5555 字节），乱填 `ref` 回落到文件名校验返回 404，
老的文件名下载仍然 200。

v0.18.3：点一次「文件夹」弹了三个窗口，还报「没有出现窗口」。
两个 bug 叠在一起：
1. 验证窗口的过滤条件写死成 `LocationURL -like '*choerodon-harness*'`，产物一旦放到别的目录（如
   `.dsh\profiles\desktop\测试管理\…`）就永远数不到窗口；
2. 改用 `$_.Path` 比较目录时才发现：Shell 窗口的 `.Path` 是**进程当前目录**（实测都是 shell 宿主目录），
   不是文件夹，所以也永远不匹配。

修法：
- 目标目录先生成 `file:///…` 的 AbsoluteUri，再和窗口 `LocationURL` **精确比较**（中文/空格会被同样编码）；
- `countWindowsAt(folder)` / `showWindowsAt(folder)` 都按目标目录判断，不再有固定目录名；
- `run_skill_script` 不传 `cwd` 时落到 `choerodon-harness/workspace`，不再写进宿主进程的 profile 目录。

实测：目标目录在 `choerodon-harness` 之外时，`before:0 → explorer → after:1`，接口 200，只弹一个窗口；
旧逻辑下同一场景会连开四个窗口并最终 500。

v0.18.4：中文目录下「文件夹」仍误报失败。`LocationURL` 对中文**不做百分号编码**（如
`file:///D:/…/NEW_模块`），而我们用 `[uri]` 生成的 `$want` 是编码后的（`NEW_%E6%A8%A1%E5%9D%97`），
两者永不相等——窗口开了却数不到。
改用 `$w.Document.Folder.Self.Path` 直接和目标目录比较（这是 Shell 窗口真正的文件夹路径；
`.Path` 是进程当前目录、`LocationURL` 编码不一致，都不可靠）。
实测：产物换到 `<产出目录>\测试管理\测试用例\NEW_模块`（含中文）后，按 ref 打开 → `before:0 → after:1`、HTTP 200，
弹的就是该目录；说明「文件夹」路径完全由登记表里的产物路径推导（`dirname`），没有写死。

v0.18.5：产物没落在用户指定目录。
日志显示 16:06 那次 `cwd=<项目目录>`（正确），16:14 那次 `cwd=<DSH profile 目录>`
（错误）：宿主当时还没重启到新版本，默认 cwd 是 `process.cwd()`，AI 又没传 `cwd`，就落进了 profile 目录。
改法：
- `run_skill_script` 增加「记住上次产出目录」：显式传 `cwd` 时写进 `choerodon-harness/settings.json` 的 `lastCwd`，
  以后省略 `cwd` 自动沿用它（目录不存在才退回 `choerodon-harness/workspace`）；
- 工具说明与系统提示都明确：用户指定过目录就必须传 `cwd`，不许让它落到默认目录、也不许事后让用户自己搬文件。

实测：第一次 `cwd=…\remember-test` → 写入 settings；第二次省略 `cwd` → 仍落到 `…\remember-test`。
已把「误生成在 profile 的那份」移到 `<项目目录>\测试管理\测试用例\M09_xxx\`。

### v0.18.6：会话不流式 / 「全部已读」清不掉

**一、看不到流式输出，跑完还要切会话**
先量了服务端：`meta` 0.4s、`delta` 从 1.0s 起陆续到达，SSE 本身是流式的；客户端也做了带延迟的桩测试，
气泡确实边收边长。所以按「三层兜底」修：
- 服务端：写头后 `res.flushHeaders()`、`socket.setNoDelay(true)`，每次 `sseWrite` 后 `res.flush?.()`，
  避免 Electron/代理把小块攒住；
- 客户端：流结束后 `openSession(当前会话)` 兜底重读，即使增量一个都没画出来，最终正文也会出现（不用切会话）；
- 客户端：`busy` 期间每 3 秒读一次会话草稿（宿主每 1.2s 落盘），发现有更长的正文就补进当前气泡。

**二、「全部已知」点了通知还在**
`newTasks({acknowledge:true})` 把新确认的 id 拼在 1000 条基线的**尾巴**上再 `.slice(0,1000)`，
刚好被整段截掉 → 下一次又全算新任务。改成新 id 排前面、上限 2000。
实测：`ack` 前 count=3，`ack=1` 返回 `acknowledged=3`，随后连读两次 count 都是 **0**。

v0.18.7：还是「跑完才看到内容」，终于定位到真正的竞态。
一键开工时有两个 `useEffect([])` 同时在跑：
- `startKickoff()`：发出 kickoff、建好流式气泡、开始收 delta；
- bootstrap 引导：`refreshSessions()` 之后 `openSession(...)`，把消息列表**整个替换**成磁盘上的会话（那时只有 1 条提问）。

于是气泡被换掉，后续 delta 全打在「不存在的最后一条 assistant」上（`patchLast` 空列表直接返回），
界面上一直是空的；直到流结束触发兜底重读，内容才「突然出现」——正好对上「跑完才看到」。
修法：bootstrap 引导在有 `kickoff`、或当前 `busy`（有流在跑）时直接跳过；开工与发送自己负责会话。
`kickoff-harness` 增加断言：开工过程中不允许出现 `sessions/new` 引导调用（流结束后的 `sessions/get` 兜底重读允许）。
流式桩测试保持通过（气泡 166→170→173 逐帧变长、最终文本完整）。

v0.18.8：从工单跳到 AI 伙伴后，左侧只剩当前会话，切换一次页面才有其它会话。
这是 0.18.7 的连带问题：为防覆盖流式气泡，bootstrap 在 `kickoff || busy` 时**整体跳过**，
连 `refreshSessions()` 都没跑，`sessions` 一直是空数组。
修法：开工/流进行中时 bootstrap **只拉列表、不打开会话**；`startKickoff` 收到 `session` 事件时也立刻
`refreshSessions()`，会话一建好左侧就齐了。
`kickoff-harness` 的桩数据改成两个会话，并断言开工后左侧渲染出了 `.c7n-csrow` 列表行。

v0.18.9：切走再回到运行中的会话，只有一次快照、要等跑完才刷新。
原来「追草稿」的轮询只在 `busy`（本地有流）时跑；切走后本地流已 detach，`busy=false`，
所以回来只看到 `openSession` 那一次快照，后续更新要等整轮结束。
改成 `busy || currentRunning` 都追：
- 本地有流：每 3 秒兜底（防 SSE 缓冲）；
- 切回来（后台跑、本地无流）：每 1.5 秒读一次草稿，正文变长就补进当前气泡，工具结果变多就替换工具列表；
- 本地只有提问时补一个「正在生成」气泡再接着追。
`session-watch-check.mjs` 用桩数据模拟「运行中会话 + 草稿逐次变长」，断言切回来后的气泡单调增长
（实测 295→295→296→297）。

v0.18.10：会话里出现两张一模一样的 Excel 卡片。
查会话文件：同一条 assistant 消息里有 **两条 `run_skill_script` 记录**，都 `ok:true`、文件名与行数相同、
ref 不同——AI 对同一份输出把脚本跑了两遍，每次运行都登记一个文件，于是画了两张卡。
修法：
- 产出登记表对**同一路径复用同一个 ref**（不再每次生成新 ref）；
- `file` 记录全链路带上 `source`（绝对路径），会话落盘与前端都保留；
- 前端按 `source`（没有则 `文件名|行数`）去重：文件卡片和工具条里的「下载」小链接都只显示一次；
- 系统提示加一条：脚本成功产出后不要对同一份输出重跑，要覆盖就带 `--overwrite` 跑同一条命令。
验证：构造「两条同 source 的 run_skill_script」会话 → 渲染出 **1 张卡片、1 个下载链接**；
改造前的真实会话（无 source、ref 不同）也按 `文件名|行数` 收敛成 1 张卡。

### v1.2.0：合并 0.18.10，并把 1.1.0 漏掉的三条补回来

上游 0.18.10 收进来的内容（技能强取最新、`read_skill_file`、`run_skill_script` 与 `inputFiles`、
产物 `ref` 直指原路径不再复制、`countWindowsAt` 按目录验证、Excel 折行与表头配色、
`flushHeaders`/`res.flush`、引导流程不覆盖流式气泡、草稿追平 1.5 秒、`acknowledge` 上限 2000、
文件卡片按 `source` 去重）见 README 的 v1.2.0 一节，这里只记合并时发生的回退。

合并用三方比对（base = 0.16.14，ours = 1.1.0，theirs = 0.18.10），发现 1.1.0 相对 0.16.14
**删掉了三处**，而这三处正好是 v0.16.6 / v0.16.7 修过的老问题：

1. `exportTestCases` 退回 `${Date.now().toString(36)}-${base}`。1.0.0 整合 0.16.5 时把
   v0.16.6「去掉时间戳前缀」的改动丢了，模型把前缀念进回答里，看着像乱码。
   现在改回 `uniqueExportName(base)`（同名才加 `(2)`），`name` 与 `label` 都是最终文件名。
2. 组装历史时只写 `row.text`，丢掉了「（这一轮已生成文件：…，面板里可下载）」。
   模型回看时没有证据，用户说「你没生成」就顺着重做一份 `(2)`。
3. 系统提示少了第 7、8 两条（不要反问「要不要生成 Excel」、生成后必须报文件名）。
   提示从第 6 条直接结束，v0.16.7 的约束全部失效。

判据是 `git diff base ours` 里这三段全是删除行；合并后逐条断言：
`这一轮已生成文件` / `要不要生成 Excel` / `先看历史里有没有` / `uniqueExportName(` 四处命中，
`Date.now().toString(36)` 在导出路径上零命中。

### v0.12.1 修复：面板点进去一片空白

现象：升级到 0.12.0 后点「猪齿鱼」整个主面板空白，没有任何报错界面。

根因是渲染期就抛了异常，React 把整棵树卸掉：

```
Cannot access 'send' before initialization
```

`CompanionTab` 里新加的「一键开会话」`useEffect` 写在 `const send = useCallback(...)` **前面**，
而依赖数组 `[..., send]` 是在渲染时求值的——`const` 还在暂时性死区，直接 ReferenceError。
（`useEffect` 不执行，但它的依赖数组会。）

修法：把这个 effect 整体移到 `send` 定义之后。另外补了一个**渲染级冒烟**（`render-smoke.mjs`）：
用最小 React 兼容层真的执行 `ChoerodonPanel`，依次点「任务看板」「AI 伙伴」，
把渲染期异常直接暴露出来——这一类「白屏但没报错」的问题，普通的模块加载冒烟抓不到。

### 技能（v0.10.1）

平台的「AI 伙伴」有一套技能，接口是组织项目维度的，不是会话维度：

```
GET /cagent/v1/organizations/{org}/projects/{proj}/skills            # 目录（无正文）
GET /cagent/v1/organizations/{org}/projects/{proj}/skills/{skillId}  # 详情，含 skillMdContent
```

列表里每条有 `skillId / skillCode / skillName / description / skillType / currentVersionNum /
skillStatus / enabledFlag`，正文只在详情接口的 `skillMdContent` 里，是带 frontmatter 的 SKILL.md。
插件把它包成 `GET /choerodon/skills` 与 `GET /choerodon/skills/content?skillId=`，各缓存 10 分钟；
组织没装 cagent 或没权限时目录返回空表，不挡对话。

选中的技能以 `skill` 字段随 `POST /choerodon/companion/chat` 提交，宿主做的事：

1. 目录里按 `skillCode` 找到技能，拉详情；
2. 去掉 frontmatter，接进系统提示（`SKILL_PROMPT_LIMIT` 截断到 14k 字符），并在流里回一条 `skill` 事件；
3. 追加一张 `c7n 命令 → choerodon_* 工具` 的对照表。技能正文是按平台自带 CLI（`c7n`）写的，
   本环境没有这个可执行文件，不映射的话模型会去调不存在的命令；
4. 技能取不到（被下线、无权限）只回一条 `note`，这轮按通用规则回答。

前端「技能」下拉把选中项记在 `localStorage`（`choerodon.companion.skill`），换项目后如果技能不在新目录里就自动退回「不使用技能」。
消息正文里出现 `@技能名` 时优先用那个技能，和平台里「@角色」的用法对齐。

没有手动选技能时并不是「没有技能」：系统提示里会放一份技能索引（每条只有 `code`、名字、`description`），
并给模型一个 `use_skill({ code })` 工具；用户的话命中某条 `description` 时，模型自己调用它把 SKILL.md 拉进对话再照做。
正文因此只在真正需要时进上下文，8 份技能不会每轮都塞进请求。实测「帮我设计一份测试用例清单」会先 `use_skill(c7n-test-engineer)`，
再按该技能要求去项目里找需求单、给用例结构。

配套修了一个编号解析的老问题：`resolveIssueId` 原来只在最近 500 条工作项里按 `issueNum` 找，
老单（例如几个月前的史诗）根本不在窗口里，于是 `choerodon_issue({ issue: 'PROJ-456' })` 报「没有找到工作项」。
现在窗口没命中时会用 `searchIssues` 的内容索引再搜一次，并要求**编号完全一致**才采用。

## 怎么用

1. 打开左侧「猪齿鱼」，在**模型接入**里登录：账号密码、浏览器授权、粘贴 `access_token` 三选一。
   密码只用于本次换取 token，不落盘。
2. 选择组织与项目，点「刷新并接入模型」。插件会在该项目下复用一个名为 `DSH 模型代理` 的常驻会话，
   然后把模型写进 DSH。
3. 切到**任务看板**：默认只看「我的」；点卡片看详情，勾筛选精确定位。
4. 建分支弹窗里选仓库。两种来源：
   - 点「选择目录…」用系统的目录选择器挑一个 Git 仓库；
   - 或在看板顶部填路径再点「设为仓库」。
   无论哪种，插件都会把这个目录**登记成 DSH 工作区**。
5. 建会话时选好经办人怎么处理、要不要推进状态，再点「创建分支、上下文与会话」。

## 文档落位

`docs/` 下按 `NN-主题` 分目录。插件会读出已有主题目录，用工作项摘要做最长公共子串匹配选一个
（要求重合至少 3 个字，避免「预算」这种两字词误吸），匹配不到就落到 `docs/90-其他`。
弹窗里可以手动改：下拉选已有目录，或直接输入 `docs/NN-新主题`。

## 需要知道的限制

- 猪齿鱼的模型接口是**会话级**的：路径里带 `conversations/{id}`，所以每个「组织 + 项目」会复用
  一个代理会话，它会出现在猪齿鱼网页端的会话列表里。
- 登录用 OAuth 隐式流，没有 refresh token：过期后需要重新登录，插件会在调用时提示。
- 看板列接口（`board/columns`）对该账号返回 403，所以泳道顺序是插件按生命周期排的。
- 只接入 `OPENAI` 与 `ANTHROPIC` 两种协议的项目模型；其它协议会被跳过。
- **工时**分两层：工作项上的「原始预估 / 剩余预估」是汇总字段，走 `PUT issues`；
  「工时日志」是流水，走敏捷服务的 `/work_log`（`GET .../work_log/issue/{id}` 读、
  `POST .../work_log` 建、`DELETE .../work_log/{logId}` 删）。插件两套都支持，登记流水时
  剩余预估的口径由平台按 `residualPrediction` 自己落。
- **删除**：工作项与工时日志都能删。工作项走 `DELETE /issues/{issueId}`（204，不需要 `source`），
  因不可撤销，工具层要求 `confirm: true`；工时日志走 `DELETE /work_log/{logId}`。评论删除没有提供，回网页删。
- 优先级列表接口对该账号返回 404，只能用 `priority/default`，所以新建任务时优先级只有一个默认项。
- 状态文件位于 `$DSH_HOME/choerodon-harness/state.json`（权限 0600），保存登录凭据与设备身份。

## 版本自检（重要）

这个插件在开发机上常用 **Junction（目录联接）/ link 依赖** 的方式装，指向源码目录：

- **client.js**：浏览器每次刷新都会从磁盘重读，改完刷页面就生效。
- **index.js（Host 半区）**：只在 DSH 进程启动时加载一次，改完必须**重启 DSH**。

所以会出现「界面是新的、接口还是旧的」：登记工时点下去报 404、操作记录打不开、角标不出现。
插件对此做了两道提示：

1. 面板顶部直接显示「插件版本不匹配」，写清宿主版本和「重启 DSH 才会工作」。
2. 任何接口 404 都会提示「宿主没有这条接口，重启一次 DSH」，而不是只甩一句 HTTP 404。

`GET /state` 的 `host` 字段给出 `{ version, features, startedAt }`，可用来核对进程里到底是哪一版：
`features` 含 `worklog`、`activity`、`inbox` 就说明新宿主已经起来了。
## 从通知点进一张单的边界情况

「有新任务」横幅里每条工作项都是可点的，点一下直接打开那条的详情。点进去时可能已经变样，插件分三种情况处理：

| 情况 | 表现 |
|---|---|
| 一切正常 | 正常打开详情抽屉 |
| **单已被删除 / 没权限** | 不开抽屉，顶部一条红字：「这张工作项已经没了」，附「刷新看板」「知道了」两个按钮。平台对删除没有专用错误码，靠 404 + 文案识别 |
| **单已改派给别人** | 照常能看详情，但顶部一条提醒：「这张单已经不在你名下了，现在经办人是 XXX」，并给「改为看全部」按钮。关掉抽屉后它确实不在「我的」看板里，这是平台的真实行为，插件不假装它还在 |

接口 404 也做了区分：只有宿主返回「未知接口」才提示「重启 DSH」，
其它 404（工作项已删除、没权限）按业务失败原样报出，不会误导人去重启。
## 本轮补的接口（都实测过）

| 能力 | 接口 | 关键点 |
|---|---|---|
| 附件上传并挂到工作项 | `POST /issue_attachment`（multipart） | 一次搞定。`bucketName` 必须是 `agile-service`，传成别的会报 OBS 上传失败；`issueId` 用表单字段或 query 都行 |
| 附件删除 | `DELETE /issue_attachment/{attachmentId}` | 204，无响应体 |
| 关联工作项读 | `GET /issue_links/{issueId}` | 返回数组，每条自带 `ward`（复制 / 被复制 / 阻塞…）表示相对当前单的方向 |
| 关联工作项写 | `POST /issue_links/{issueId}` | **body 必须是数组**，且每条要带 `linkTypeId`；传对象会 400 |
| 关联删除 | `DELETE /issue_links/{linkId}` | 204 |
| 子任务创建 | `POST /issues?applyType=agile` | 父单字段是 **`parentIssueId`**，不是 `parentId`（传 `parentId` 会被静默忽略，建出来是个游离单）；必须带 `typeCode` 和 `priorityId`。项目的 sub_task 会拆成「前端开发任务 / 后端开发任务 / 测试子任务」等变体，只按编码取第一个会永远建成非开发子任务，所以按 `issueTypeId` 选类型，`typeCode` 跟着选中类型走 |

几个踩过的坑，代码里也留了注释：

- **雪花 id 一律用字符串传**。`priorityId` 是 64 位，转 `Number` 会丢精度，服务端直接回「优先级ID为空或不合法」。
- 工作项类型清单里编码字段叫 `typeCode`，不是 `code`。
- 详情接口本身就返回 `issueAttachmentVOList` / `subIssueVOList` / `versionIssueRelVOList` /
  `componentIssueRelVOList`，不用另外打接口；只有关联工作项要单独查一次 `issue_links`。
- 一些看起来该有的接口在本环境是 404（`issue_link_types`、`versions`、`components`、`sprints` 等），
  所以关联类型没有做成可选项，而是沿用已有关联的 `linkTypeId`。

## v0.8.0 / v0.9.0：搜索、字典、字段更新、附件下载与性能

### 新增接口（全部实测通过）

| 能力 | 接口 | 约束 |
|---|---|---|
| 搜索 | `POST /agile/v2/projects/{p}/issues/work_list` + `content` LIKE | `fieldType:'input'`，值放 `value.valueStr` |
| 模块目录 | `GET /agile/v1/projects/{p}/component?organizationId=` | 26 个模块；`component/query_all` 报程序错误 |
| 标签目录 | `GET /agile/v1/projects/{p}/issue_labels?organizationId=` | 该项目当期为空 |
| 改字段 | `PUT /agile/v1/projects/{p}/issues` | 不能带 `projectId`；关系字段是 `componentIssueRelVOList` |
| 转类型 | `PUT|POST /issues/update_type` | 本环境两种方法都失败，工具返回 `available:false` |

### 两个真 bug

1. `issueTypes()` 在类里定义了两次，后者覆盖前者且字段名写成 `code`，
   导致 `createIssue` 的 `body.typeCode` 是 `undefined`、按 `typeCode` 指定类型也匹配不到。
2. `createIssue` 残留 `body.parentId`；平台字段是 `parentIssueId`，传错会被静默忽略、建出游离单。

### 状态发现：采样不够，必须全量 + 硬判据

平台没有状态目录接口（`query_status` / `status/list` / `issue_status` / `query_all_status` 全是 404 或程序错误），
状态只能从工作项样本反推。采样多少都不够：30 页（1.5 万条）仍会漏掉「设计评审」；
全量翻 247 页（12.3 万条）约 104 秒，能拿全 25 个状态。

判据必须是硬的：**Σ(各状态 count) == work_list 的 totalElements**。
实测 25 个状态合计 123053，与平台总数完全一致；漏掉「处理中」（83 条）或「DEV-已完成」（594 条）时立刻对不上。
容差取 `max(5, total×0.1%)`，因为判据是「先取总数、再逐状态计数」，两次测量之间的并发变动不该被当成漏状态。

于是做成两层：
- **快路径**：累积缓存 + 3 页采样，立刻出泳道（约 0.8s），不让人等 100 秒；
- **后台补全**：全量扫描通过判据后写缓存并标 `complete`，`/notifications` 带 `statusCompleted` 标记，
  前端看到就自动重拉一次看板。

### 三个把泳道弄丢的 bug

1. **数组引用被就地抽干**：`board()` 把 `discoverStatuses()` 返回的数组直接当队列 `shift()`，
   而缓存命中时返回的就是 `cache.statuses` 本身 —— 第一次打开正常，第二次变 0 条泳道，
   而且每次都退回慢路径。修法是返回值与队列都复制一份。
2. **强制刷新反而丢泳道**：`force` 曾把累积底稿丢掉，刷新后只剩快路径采样到的 21 条。
   现在 force 只重探平台，不丢底稿。
3. **空泳道优化误杀**：曾用「最近 200 条的状态分布」决定跳过哪些泳道，低频状态被判成 0 条，
   实际 `DEV-已完成` 有 594 条。现在只判「有没有候选单」，0 条由查询本身给出。

### 性能

| 指标 | 优化前 | 优化后 |
|---|---|---|
| 首次打开看板 | 41 次请求 / 6036ms | 7 次请求 / 约 900ms |
| 二次打开 | 20 次请求 / 485ms | 7 次请求 / 约 800ms |
| 状态发现 | 串行 BFS，20 次 query_transforms | 并发 BFS（6 路分波）+ 12 小时缓存，结果确定 |
| 空泳道 | 14 个各查一次 | 先取 200 条看状态分布，空的不再查 |

### 附件存储与下载

上传走 `POST /agile/v1/projects/{p}/issue_attachment`（multipart，`bucketName=agile-service`），
服务端落华为云 OBS 私有桶（桶名按租户分配），对象键形如
`agile-service/<租户>/<桶域>/<工作项散列>/<文件名>`。匿名访问 403。

下载的正确链路（抓包 + 实测确认）：

1. `GET /hfle/v1/files/redirect-url?bucketName=private&url=<附件原始OBS地址>` → **302**
2. `Location` 是 OBS 预签名地址（`AccessKeyId` / `Expires` / `Signature`）
3. 跟随该地址 → **200**，拿到原文件字节

实测：`sub-127060-borrow-link2.png` 141732 字节，与附件元数据 `size` 一致。
三个参数要点：`bucketName` 必须 `private`；路径必须连字符 `redirect-url`；
`url` 必须是原始 OBS 地址（传 `fileKey` 会 `NoSuchKey`）。

面板把它包装成 `GET /choerodon/attachment/url` 与工具 `choerodon_attachment_url`。

### 删除工作项

`DELETE /agile/v1/projects/{p}/issues/{issueId}` → **204**，条目真的消失（再读详情 404）。
不需要 `source` 参数；三种写法都验证过（无参 / `?source=agile` / `?source=backlog`）。
偶发 `source cannot be null` 是平台校验抖动，重试有效。旧结论「删不掉 / 需要 source」是错的。
因为不可撤销，插件层要求 `confirm: true` 才执行，并回读确认确实删掉了。
