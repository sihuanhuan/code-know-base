# 开发、提交与发布

这是个人工程代码知识工作台。进入修改前先读 [README](README.md)、[设计约束](docs/CONSTRAINTS.md)和[维护手册](docs/MAINTENANCE.md)。规划中的能力见[演进计划](docs/ROADMAP.md)，不要把规划写成已实现。

## 本地开发

Repo 集成回归使用 `REPO_BIN=/path/to/git-repo/repo npm test` 和 `REPO_BIN=/path/to/git-repo/repo npm run test:browser`。指向本地官方 git-repo 源码检出中的 launcher，以便从同一检出离线准备临时工程；未设置时跳过真实 CLI 用例。详见 [Repo 接入](docs/REPO.md)。

需要 Node.js 24+、Git；核心测试还需要可运行的 clangd。`npm ci` 使用已提交的 lockfile。开发命令为 `npm run dev`，网站端口默认 4310，开发 HMR 使用相邻端口 4311。

运行数据默认写入被 Git 忽略的 `.cooldevice/`。需要分析本项目或其他包含该目录的本地仓库时，应先把 `COOLDEVICE_DATA` 设到被分析仓库之外。不要在用户现有数据上运行破坏性测试。

## 修改入口与约定

- API 及请求校验：`server/index.ts`；数据契约：`server/types.ts`。
- 数据事务/查询：`server/store.ts`、`server/knowledge.ts`。涉及持久化字段必须说明旧数据处理方式。
- 仓库/构建/补丁：`server/repositories.ts`；文本索引：`server/indexer.ts`；语义查询：`server/clangd.ts`。
- dsh 通道选择放 `server/dsh.ts`，ACP 和共享会话分别由 `server/acp.ts`、`server/shared-dsh.ts` 处理，Web 插件位于 `plugins/codebase/`；业务提示词、Schema 和任务编排放 `server/ai.ts`，不要让 UI 解析原始 dsh 事件。
- 关注/影响/复核/收件箱：`server/workspace.ts` 与 `workspace-api.ts`；聊天材料清单：`server/trace.ts`，预览必须共用实际发送材料，不能编造费用。
- 页面编排：`src/App.tsx`；代码、知识、聊天、聚合分别有独立组件。后续继续按功能拆分，避免扩大主组件与全局样式的职责。

TypeScript 开启 strict；对外输入用 Zod 等显式校验。生成 Markdown 不开启原始 HTML。保留现有中文用户界面、错误提示、来源与过期标识。项目尚未配置 lint/formatter 脚本，不要在功能提交里无关地格式化整库。

## 验证与测试选择

```sh
npm run typecheck
npm test
npm run test:browser
npm run build
```

`build` 已包含类型检查，完整提交验收可运行后三项。只改文档不必新增测试；仍需核对路径、命令及链接。修改业务规则时针对可能破坏的行为补测试，避免只验证内部实现细节。

核心测试使用临时数据和真实 Git/clangd；普通模型业务测试使用受控替身。浏览器测试用 4321/4322 和独立临时数据，默认使用本机 Chrome；也可先安装 Playwright Chromium，再运行 `PLAYWRIGHT_CHANNEL=chromium npm run test:browser`。测试结束会清理测试数据。

普通回归不调用付费模型。修改 dsh 适配协议或升级 dsh 时，另用独立数据做真实连通性和一项实际业务调用，记录版本、输入范围与结果；不能把替身测试称作真实模型验收。

## 提交与发布检查

1. 将一次行为改动、必要测试和文档放在同一可审阅提交。标题说明结果，如 `feat: add conversation knowledge merge`、`fix: preserve patch baseline`、`docs: document recovery procedure`。
2. 执行 `git diff --check`，检查暂存差异和新增文件。提交 lockfile；排除 `.env`、`.env.*`（保留 `.env.example`）、数据目录、session、token、私有模型原始输出、构建产物及测试报告。
3. 若改动持久化结构、指纹算法、Agent 参数或配置默认值，补充兼容/失效/回滚说明。SQLite 版本检查与迁移位于 `server/store.ts`，先验证备份副本，不允许启动时静默丢字段。
4. 发布前完成对应回归；生产启动至少检查首页、知识搜索、历史源码链接和静态编辑器资源。真实 Linux/构建/硬件验证按实际完成等级记录。
5. 记录发布 commit、应用/Node/dsh/clangd 版本和测试环境。升级运行服务按维护手册停机、备份、部署、复查；仅代码回滚不保证数据库兼容。

仓库尚未提供自动发布流水线、自动迁移或自动回滚。需要向远端推送时使用普通 push；远端出现分歧先检查，避免 force push 覆盖已有提交。
