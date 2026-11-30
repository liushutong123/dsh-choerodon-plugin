# 猪齿鱼插件 · 多任务并行开发方案与 SOP

> 适用版本：dsh-choerodon 0.9.3（DSH 0.2.3-alpha.2 / Windows 11）
> 作者：shutong.liu@hand-china.com
> 本文回答两个问题：① 多个工作项在同一仓库并行改（含改同一文件）怎么做；② 前后端分离、多服务不同分支策略怎么并行。
> 附带 v0.9.3 对插件的并发安全改造说明、沙箱测试与本地测试报告。

---

## 一、先说结论

| 场景 | 做法 | 是否安全 |
|---|---|---|
| 多个任务改同一仓库、甚至同一文件 | 每个工作项用「新建分支」模式开会话，各得一个独立 worktree + 独立会话 + 独立工作目录 | 安全，物理目录隔离；同文件冲突留给 Git 合并时人工解决 |
| 前后端 / 多服务、不同部署分支 | 每个服务仓库在建会话弹窗里单独选 `repoPath`，分别选 `develop`/`uat`/`prod`/`custom` 来源 | 安全，仓库不同、基线不同，天然并行 |
| 多个任务都在同一分支「就地开发」 | 不要这样做 | 不安全，多个会话写同一目录会互相覆盖 |

一条铁律：**并行靠 worktree 隔离，不靠会话自己小心**。一个工作项 = 一个 worktree = 一个会话 = 一份工作目录。

---

## 二、插件从工作项建会话时到底做了什么

从卡片详情点「创建工作分支」，弹窗（`client.js` 的 `BranchForm`）里有两组开关，决定了并行行为：

### 2.1 开发方式

- **新建分支**（默认）：建 `feature-<编号>` 或 `bugfix-<编号>` 分支，目录落在主仓库下的 `.worktrees/<分支名>`，会话工作目录指向这个 worktree。
- **固定分支（就地开发）**：不建分支、不建 worktree、不动任何 Git 引用，直接用所选分支**已检出的目录**开会话；该分支若没 checkout 会报错让你先手动 checkout。

### 2.2 来源分支（仅新建分支模式）

`develop` / `uat` / `prod` / `custom`（自定义填分支名，可从本地与 `origin/` 列表选）。

### 2.3 建好之后

`createIssueSession` 会：
1. 用 `sessionController.create({ workspaceId })` 建会话——和侧栏「新建对话」同一条路径，所以文件读写工具齐全（这是插件早期修过的一个 bug：绕过控制器建的会话改不了文件）。
2. 会话挂到仓库工作区下，标题改成「编号 + 概要」。
3. 工作项上下文写进 `.dsh/choerodon/<编号>.md`（`.git/info/exclude` 排除，不提交），并把要点注入会话系统提示。
4. 会话按 `仓库路径|分支名` 做 key 记录：同分支同路径已有活会话就复用，删掉或重启过就新建。
5. 工作项全文作为输入框草稿呈现，人先看、改、再决定发不发——模型不会在你按发送前偷跑。

---

## 三、v0.9.2 的两个并发隐患（改造原因）

### 3.1 建分支会切换主工作区

旧 `prepareBase` 的流程是：`git checkout <来源分支>` → `fetch` → `pull --ff-only`，建完再从主工作区 `worktree add`。问题：

- 多任务并行建分支时，多个会话反复 checkout 同一个主工作区，实测会撞 `index.lock`（本沙箱复现：4 个并发 checkout 里 1 个失败）。
- 主工作区只要有未提交改动，插件直接抛错「先处理掉再建分支」，导致所有并行建分支全部失败。
- 来源分支已被某 worktree 占用时，主工作区 checkout 还会失败。

这违反多 Agent 并行的核心原则——**主仓库应始终停在用户自己的分支，不被任何自动化流程挪动**（见 swarmgit 的设计）。

### 3.2 共享 Git 元数据没有串行

`fetch` / `worktree add` / `worktree prune` 都会改 `.git` 下的共享元数据。多个进程同时 `worktree add` 时，一个进程可能读到另一个进程半写的 `.git/worktrees/<name>/` 目录（Git 社区已知缺陷，工业做法是用进程级 semaphore + 跨进程 flock 串行化）。

---

## 四、v0.9.3 的改造方案

### 4.1 不动主工作区

`prepareBase` 重写为只解析提交、不 checkout：

1. `git fetch origin <base>`（只更新远端追踪引用）。
2. 分别取本地 `refs/heads/<base>` 与 `refs/remotes/origin/<base>` 的提交和时间戳，挑较新的那个。
3. 返回 `{ commit, ref, warnings }`；主工作区 dirty 只记一条 warning，不阻断。
4. `worktree add -b <分支> <目录> <commit哈希>`——用哈希作起点，完全不碰主工作区。

### 4.2 按仓库串行锁

新增 `withRepoLock(root, fn)`：

- **进程内**：每个仓库一条 Promise 队列，前一个操作释放后才轮到下一个。
- **跨进程**：`openSync(lock, 'wx')` 原子创建 `.git/dsh-choerodon.lock`；抢不到就每 25ms 轮询；锁文件超过 60 秒视为上次崩溃遗留自动清理；30 秒拿不到抛错。
- 锁放在 `git rev-parse --git-common-dir` 指向的公共 `.git` 目录，主仓库与所有 worktree 共用同一把。
- `createWorktree` 拆成外层（校验 + 固定分支快速返回，无 Git 写）和 `createWorktreeLocked`（fetch / worktree add / prune 全在锁内）。

建好之后，各会话的编码、提交照常并行——锁只保护短暂的建分支阶段。

### 4.3 保持不变的行为

- 只做本地操作，不 push、不 merge、不 reset --hard。
- 已存在分支复用时不合并，只统计落后提交数，警告由人决定怎么合。
- 固定分支模式走独立路径，不加锁、不动 Git。

---

## 五、SOP：多任务并行的标准操作

### 5.1 场景 1：同仓库、多任务、可能改同一文件

1. 在猪齿鱼面板卡片详情点「创建工作分支」，**开发方式选「新建分支」**（不要选固定分支）。
2. 来源分支按任务需要选（默认 develop）；分支类型按 feature/bugfix 选。
3. 每个任务重复 1-2，得到 N 个 worktree。可并行在 N 个会话里开工。
4. 各会话只做本地提交（插件纪律：不 push / merge / reset）。
5. 收尾时由人按顺序合并：
   - 改同一文件：后合并者会遇到冲突，人工解决后提交。
   - 合并前先确认目标分支已是最新（会话内 fetch，或人在主仓操作）。
6. 合并完成后，让对应会话调 `choerodon_update`（issue 传编号）把工作项置为「待测试」等状态；不要回网页点。

### 5.2 场景 2：前后端分离 / 多服务、不同分支策略

1. 先在面板顶部「设为仓库」把每个服务仓库都登记进来（或在建会话弹窗里现场挑目录），例如：
   - `E:\work\shop\frontend`（Git 根，来源 develop）
   - `E:\work\shop\backend`（Git 根，来源 uat）
2. 前端任务：卡片 → 创建工作分支 → 仓库选 frontend → 来源 develop → 建。
3. 后端任务：卡片 → 创建工作分支 → 仓库选 backend → 来源 uat → 建。
4. 两个 worktree 分属不同仓库、不同基线，完全独立并行。
5. 一个需求跨前后端：拆成两条工作项（前端一条、后端一条）分别建会话；插件目前是「一工作项 → 一会话 → 一仓库」，不做跨仓库编排。

### 5.3 需要格外注意的点

| 事项 | 说明 |
|---|---|
| 固定分支模式 | 同一目录同时只允许一个会话写入；否则按 `bulk-rename-guard` 技能做 mtime 探测防丢失更新 |
| docs 目录编号 | 多任务并行时若都选「自动编号新建」，编号可能撞车；建议人工指定 `docs/NN-主题` |
| `.dsh` 与 `.worktrees` | 已通过 `.git/info/exclude` 排除，不进版本库；每个 worktree 会补一份 `.dsh/choerodon/<编号>.md` |
| 主工作区 | v0.9.3 起不会被建分支流程切换；用户可放心在主工作区保留未提交改动 |
| 旧版本插件 | 改完 `index.js` 必须重启 DSH（Host 半区只在进程启动时加载）；只刷新页面会出现「界面新、接口旧」 |

---

## 六、测试报告

### 6.1 测试环境

- Git 2.55.0.windows.4，Windows 11，Node v24.22.3（用 DSH 自带 Electron 以 `ELECTRON_RUN_AS_NODE=1` 运行）。
- 被测对象：插件根目录下的 `index.js`（v0.9.3）。
- 沙箱与本地测试仓库均建于本机临时目录 `_tmp/choerodon-concurrency/`，不触碰任何真实项目。

### 6.2 改造前的竞态复现（`repro.mjs`）

| 复现项 | 结果 |
|---|---|
| 6 路并发 `git worktree add`（不同分支/目录） | 6/6 成功——Git 自身有锁，说明并发 add 本身不是主要矛盾 |
| 4 路并发 `git checkout develop` | 1 路失败：`index.lock: File exists`——证明旧 prepareBase 的 checkout 是竞态源 |
| 主工作区 dirty 时建分支 | 被旧逻辑直接拒绝——并行全阻塞 |
| 分支被 worktree 占用时主工作区 checkout | 失败——旧逻辑无法复用被占用分支 |

### 6.3 方案核心验证（`verify-solution.mjs`）

| 验证项 | 结果 |
|---|---|
| 主工作区 dirty + develop 被占用时，基于 origin/develop 最新提交建 worktree | 通过；新 worktree 内容是远端最新 `v2-remote`，主工作区 HEAD 未变 |
| 8 路并发建 worktree（应用级锁） | 8/8 成功，主工作区 HEAD 未变 |
| 锁互斥性（20 次并发进入临界区计数） | 临界区最大并发数 = 1 |

### 6.4 插件类沙箱测试（`test-plugin.mjs`，真实加载改造后的 ChoerodonPlugin）

| 测试项 | 结果 |
|---|---|
| 并发 6 个任务建 worktree | 6/6 成功，主工作区 HEAD 不变 |
| 新 worktree 基于 origin 最新 | 通过（内容 `v2-remote`） |
| 锁文件与 git index.lock 无残留 | 通过 |
| 复用已存在分支 | 通过，未合并、给出落后警告 |
| 固定分支模式独立路径 | 通过 |

> 期间发现并修复一个真实 bug：方法拆分后 `createWorktreeLocked` 引用了外层局部变量 `issueId`，导致 6 路全部失败；修复后重测全绿。这正是"测试抓 bug"的价值。

### 6.5 本地端到端测试（`local-test.mjs`，全新唯一路径）

| 场景 | 结果 |
|---|---|
| A：主工作区 dirty 时并发建 2 分支 | 全部成功；主工作区 HEAD `develop → develop`；dirty 文件原文保留；status 前后一致 |
| A：两个任务改同一文件 `shared.txt` | A1=`CHANGED-BY-A1`、A2=`CHANGED-BY-A2`，互不覆盖 |
| B：前端 develop / 后端 uat 两仓库并行 | 前端分支基于 develop（`base-v1`），后端基于 uat 最新（`uat-v2`）；两个主仓 HEAD 各自不动 |
| 总结 | 全部通过 ✅ |

### 6.6 回归范围

- `index.js` 语法校验（`node --check`）：exit 0。
- 未改动 `client.js`、locale、图标、cordis.patch.yml。
- 未执行任何 push / merge / reset --hard；所有测试在 `_tmp` 沙箱。

---

## 七、参考

- Git 社区关于并发 `worktree add` 读到半写目录的讨论：<https://public-inbox.org/git/CAJUwWUMWq6MA8YFYWk+B0st79gGRyud8PGx5ia5AkuZwVnrdMQ@mail.gmail.com/>
- specgate 用 withWorktreeLock 串行化并发 worktree add：<https://github.com/rsaglobaltech/specgate/commit/439d4b1c8cf035dfb67e621a878088d8deca53ce>
- swarmgit「主仓库永不 checkout、每 agent 固定一个 worktree」原则：<https://pypi.org/project/swarmgit/>
- Git 并发操作共享仓库的风险讨论：<https://stackoverflow.com/questions/67105438/-/6710…>
