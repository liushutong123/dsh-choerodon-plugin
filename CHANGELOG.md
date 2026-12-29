# 更新说明

## v1.6.0

- 兼容范围新增 DSH `0.4.0-rc.1`。
- 工作项会话新增前端模式，使用选中的项目目录和项目脚本，按页面交互与接口联调结果交付。后端仍是默认模式。
- AI 伙伴支持独立切换模型。普通对话和从工作项发起的对话都使用所选模型，也可恢复跟随 DSH 默认模型。

## v1.5.0

### 新增

- **七类种子数据结构化数据包**：`lov`（`lov-spec` 同义，值集头+明细）、`imp`（导入模板头+Sheet页+列）、
  `job`（调度任务）、`param`（系统参数定义+显式参数值）、`evt`（事件规则头+规则行）、
  `code`（编码规则头+层级+规则段），统一格式 `{ version: 1, items: [...] }`。
- **自动配置开关**：会话选项与建单弹窗改为单个勾选项 `seedAuto`「开发完成后自动配置种子数据」，
  移除种子去处下拉框与规格文本框；目标环境复用所选「测试环境」。勾选时 agent 按
  `save → plan → apply`（`confirm=true`/`auto=true`）自动落库并回读残差为 0；未勾选或未选环境时
  只输出/保存结构化数据包，供「测试环境 → 种子数据」手动执行。
- **数据包落盘到项目 docs 目录**：`choerodon_seed action="save"` 新增 `dir`/`issue` 参数，
  按文档落位（`docs/NN-主题`，无文档落位用 `<工作目录>/docs`）保存，路径必须包含 `docs`；
  `$DSH_HOME/choerodon-harness/seed/bundles/index.json` 仅记录索引。
- **工具与接口**：`choerodon_seed` 新增 `save`/`bundles` 动作；新增 `/seed/bundles`、
  `/seed/bundles/save`、`/seed/bundle` 路由；测试环境「种子数据」弹窗支持已保存数据包、
  JSON 文件上传、结构化数据包或旧值集表格，并分别显示值集/导入模板等分类计数。

### 修复与改进

- OAuth 取令牌地址改为字符串拼接 `${base}/oauth/oauth/token`，保留 `/gtw` 这类网关前缀。
- 写后回读残差非 0 时重试 3 次，避免平台列表查询短暂延迟导致的假失败。
- 七类对象均按业务编码对齐，`plan` 只对比不写，`apply` 才写，目标多出的下级行只报告不删，
  运行态字段不迁移。

### 兼容性

- 旧版值集表格文本与旧值集 JSON 仍可用 `specText` 传入，`lov-spec` 作为 `lov` 别名。
- 建会话/建单的旧种子字段（`seedEnvId`/`seedSpec`/`seedApply`、`seed` 对象）收敛为 `seedAuto`。

### 自测

- `node tests/plugin-load.mjs`：14 通过 / 0 失败
- `node tests/seed-prompt.mjs`：24 通过 / 0 失败
- `node tests/seed-e2e.mjs`：66 通过 / 0 失败
