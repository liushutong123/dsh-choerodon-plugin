# dsh-choerodon 使用手册（中文）

> English: [USAGE.en.md](./USAGE.en.md)

把猪齿鱼（Choerodon）接进 DeepSeek Harness：账号、组织与项目、任务看板、工作项读写、技能执行、
测试环境、AI 伙伴，以及模型接入。

**前端开发**：从工作项创建会话时选择前端模式和实际的前端仓库。按项目已有脚本检查构建、测试和页面交互；接口有缺口时记录给后端，不自动配置种子数据。未切换时沿用后端模式。

**切换模型**：在 AI 伙伴顶部选择模型，下一轮对话生效。选择跟随 DSH 默认模型即可取消单独指定。两种操作都不改变 DSH 的全局设置。

---

## 1. 它解决什么

在 DSH 里直接干活，不用来回切网页：

- 看板按泳道看工作项，默认只看自己经办的
- 读、改工作项：状态、经办人、评论、工时、预估、描述、模块、标签、史诗、冲刺
- 从一张单直接开会话，工作项全文进上下文，模型接着干
- 平台技能（测试工程师、需求分析师等）能在会话里加载，并且能真的跑技能包里的脚本
- 交付前复核、写回带幂等，不会因为一次超时把评论发两遍
- 本地测试环境的网关 / 数据库 / Redis 集中登记，建会话时选一个

---

## 2. 装法与前置

要求 DSH `>=0.2.3-alpha.2 <0.3.0`（0.2.2-rc.5 起兼容）。

```
dsh plugin --profile <profile> add git+https://github.com/liushutong123/dsh-choerodon-plugin.git
```

或者让 agent 执行：

```
plugin_manager install_bundle target=git+https://github.com/liushutong123/dsh-choerodon-plugin.git
```

装完**重启 DSH**。侧栏出现「猪齿鱼」，设置 → 插件列表出现 `dsh-choerodon`。

> 从源码目录开发时：`node_modules/dsh-choerodon` 是指向源码的 junction。
> `client.js` 改完刷新页面即可；`index.js` 是 Host 半区，**只在进程启动时加载一次，改完必须重启**。
> 只刷新会出现「界面是新的、工具是旧的」。

---

## 3. 首次配置

1. 左侧「猪齿鱼」→「模型接入」→ 登录。三种方式任选：
   - 账号密码
   - 浏览器授权（打开猪齿鱼网页登录后回传）
   - 粘贴 access_token
2. 选组织与项目。
3. 点「刷新并接入模型」。插件会在该项目下复用一个名为 `DSH 模型代理` 的常驻会话，
   把可用模型以 `choerodon-` 前缀写进 DSH 模型选择器。
4. 需要真实环境联调时，去「测试环境」页签登记网关地址、数据库、Redis。
   凭据只存本机 `$DSH_HOME/choerodon-harness/test-environments.json`，界面只回显「有没有密码」。

**限制**：猪齿鱼的模型端点是会话级的（路径带 `conversations/{id}`），所以每个「组织 + 项目」会复用一个
代理会话，它会出现在猪齿鱼网页端的会话列表里。登录走 OAuth 隐式流，没有 refresh token，过期要重登。

---

## 4. 建会话时的四个选项

任务看板点开一张单 → 建会话弹窗底部：

| 选项 | 作用 |
|---|---|
| **测试环境** | 选一个登记过的环境；会话首条消息里会带上地址与认证方式摘要，模型需要真实验证时用它 |
| **允许修改前端代码** | 不勾则只输出接口修改文档，不动前端仓库 |
| **完成复核** | 勾上后，模型说「做完了」之前必须先过证据核验：没有一条 `exitCode=0` 的真实验证、或有验证没复验通过，只给 `pending` |
| **复核通过后自动写回** | 勾上后，复核给 `complete` 就直接发交付评论，不再逐次问你 |

后两个默认不勾。两个开关都是**会话级**的，写进该会话的「工作方式约定」，不影响别的会话。

「工作方式约定」里还有一条固定纪律：**Git 只做本地改动**——不 `add`、不 `commit`、不 `push`，
除非你明确说。执行前模型要先说清动哪个仓库、哪条分支。

---

## 5. 会话里怎么用

直接说人话就行：

```
看下我名下待测试的单
把 PROJ-456 的经办人改成我，状态推进到开发中
给这张单写 3 条测试用例，导出 Excel
这张单改完了，帮我写个交付评论
```

模型会自己调对应工具。你能看到的工具共 26 个，常用的：

| 场景 | 工具 |
|---|---|
| 看板 / 搜索 / 详情 | `choerodon_board`、`choerodon_search`、`choerodon_issue` |
| 改状态 / 经办人 / 字段 | `choerodon_update`、`choerodon_update_fields`、`choerodon_change_type` |
| 评论 / 工时 / 预估 | `choerodon_comment`、`choerodon_worklog`、`choerodon_estimate` |
| 建单 / 复制 / 删除 | `choerodon_create_issue`、`choerodon_delete_issue`（删除要 `confirm: true`） |
| 开发记录 | `choerodon_development`（分支、提交、合并请求） |
| 截图 / 附件 | `choerodon_issue_image`、`choerodon_attachment_url` |
| 分支与 worktree | `choerodon_worktree` |
| 导出表格 | `choerodon_export_excel` |
| 技能 | `use_skill`、`read_skill_file`、`run_skill_script` |

---

## 6. 交付链：复核 → 写回

### 6.1 复核

勾了「完成复核」的会话里，模型交付前调 `choerodon_review_completion`，把这一轮真跑过的
命令和退出码一起传进去。判据是硬的：

- 没有一条 `exitCode=0` 的真实验证，或有验证没复验通过 → `pending`
- 验证没给退出码（传 `null`）→ 算「没跑过」，不算通过
- 计划、自述、只读浏览 → 一律不算

返回里带 `blockers`，告诉模型还差什么；`decision=complete` 时才生成交付评论草稿。

### 6.2 写回三段式

裸 `PUT` 的问题不是写不进去，而是写完之后你不知道写没写进去。所以拆三步：

```
prepare   现取版本号与状态做基线，生成 writeId，5 分钟有效
commit    才真的发评论 / 流转
          服务端 4xx（400/401/403/409/422）→ failed   请求没生效，可以重新准备
          超时 / 5xx / 连接中断            → uncertain 可能已生效，只许 reconcile
reconcile 按 kind 回查：状态看当前 statusId，评论翻页找 marker
```

- 上一笔没核实时，新的 `prepare` 会被拒绝——这是保证不重复提交的必要代价
- 交付评论末尾带 `DSH 交付记录 · <writeId>`，回查靠它；同时认 Harness 的 `Harness 交付记录 · <writeId>`
- 你在网页确认确实没生效后，`reconcile` 带 `allowRetry: true` 才能解除阻塞

---

## 7. 任务记忆

长任务跨多轮、跨多天，上下文一压缩就丢。`choerodon_task_memory` 把状态单独落盘：

- 六类字段：约束、决策、已完成、待办、关键文件、验证
- 数组字段是**整组替换**，不是追加
- `pinnedNotes` 与 `persistentConstraints` 由人维护，工具改不动
- `start` 开新目标、`activate` 回旧目标（工作项关联一起恢复）、`complete` 才算完成
- 主键是工作项编号，不是会话 id——同一个单从看板开、从 AI 伙伴开，记忆是同一份

存储：`$DSH_HOME/choerodon-harness/memory/<编号>.json`（0600）。

---

## 8. 资产仓库（可选）

`choerodon_asset` 操作本机 Git 仓库，用来放项目规范、记忆、共享产物。

仓库根按这个顺序取：工具参数 `path` → 插件配置 `assetRepoPath` → 环境变量 `DSH_AGENTS_HOME`。
三条都空就不启用。装了规则/记忆仓库的人一般已经设了 `DSH_AGENTS_HOME`，不用再配。

也可以在插件配置里指定别的仓库：

```json
{
  "assetRepoPath": "D:/work/project-assets"
}
```

| 动作 | 行为 |
|---|---|
| `status` | 分支、远端、上游、未提交条数、领先/落后 |
| `pull` | `fetch --prune` + `merge --ff-only`；**有未提交改动直接拒**，不会覆盖你正在改的东西 |
| `push` | **默认不生效**。不 `add`、不 `commit`、不 `push`；只有你明确要求并传 `confirm: true` 才推，且只推已提交的提交 |
| `read` | 读仓库内文件正文 |

未提交里出现 `.env` / `.credentials.yaml` / `*.pem` / `*.pfx` 等凭据文件时拒推。
不做 force push、reset、clean、rebase。

---

## 9. 常见问题

**面板顶部提示「插件版本不匹配」**
`index.js` 换了但进程还是旧的。重启 DSH，不要只刷新页面。

**工具列表里没有新工具**
同上。另外确认安装路径确实指向当前源码（junction 断了会装成旧版本）。

**写回卡在 `uncertain`**
这是设计。先去网页确认那条评论 / 那个状态到底有没有生效：
- 已生效 → `choerodon_deliver` `action=reconcile`，会自动转 `done`
- 没生效 → 同一条带上 `allowRetry: true`，解除阻塞后重新 `prepare`

**`choerodon_development` 返回 `available: false`**
当前环境没装 devops 服务，或者账号没权限。工具会把服务端原话带回来，
不会把「查不到」说成「没有关联」。交付评论就按工具结果如实写。

**导出 Excel 打开是空白 / 乱码**
用 `choerodon_export_excel` 让它生成，不要手工拼 CSV 再改名。表头是蓝底白字，正文自动换行。

**大结果只回了片段和一个 `outputId`**
结果超 24000 字符被落盘了。用 `choerodon_read_output` 带 `outputId` 取细节，支持
`offset` / `limit` / `column` / `pattern`，不会重跑原查询。

**技能里的 `c7n` 命令跑了没反应**
本环境没有的能力（部署、流水线、知识库、飞书）会如实说明，不会假装执行。
`run_skill_script` 需要本机有 `uv`（或 `DSH_UV` 指定路径）。

---

## 10. 数据落点

都在 `$DSH_HOME/choerodon-harness/` 下，都是 0600，都可单独删：

| 路径 | 内容 | 删了会怎样 |
|---|---|---|
| `state.json` | 登录凭据、设备身份、最近工作项 | 要重新登录 |
| `memory/<编号>.json` | 目标台账、六类字段、证据链 | 丢当前任务记忆，工作项本身不受影响 |
| `deliveries.json` | 写回账本 | 丢未核实的写回记录，线上已有评论仍在 |
| `outputs/<outputId>.txt` | 被截断的完整工具结果（128 MiB / 7 天滚动） | 旧 `outputId` 失效，重新查一次即可 |
| `test-environments.json` | 测试环境清单（含凭据） | 要重新登记环境 |

换机器时装完插件要重新登录，不要把 `state.json` 拷过去。
