# 给外部 Agent 接入 Codebase MCP

## 先选接入方式

| 使用场景 | 入口 | 会话归属 |
| --- | --- | --- |
| 网站与 dsh Web 双端续聊 | [安装 Codebase 工程助手](NATIVE-DSH.md)，在 3080 选择工程工作区 | 同一条 dsh Web 会话，插件挂载只读 MCP |
| Codex、Claude Code、OpenCode 或单独的 dsh 与数据库在同一主机 | [Agent 与 MCP → 工程查询与接入](http://127.0.0.1:4310/agents) 复制 stdio 配置 | 客户端独立管理会话 |
| 开发机和知识库服务器分离 | [远程 Streamable HTTP](#远程-streamable-http)，使用 HTTPS 和单独授权 | 客户端独立管理会话 |

只需要查询知识的客户端无需启动 dsh Web。不要把个人 MCP 配置、数据库、令牌或含本机路径的文件提交到开发仓库。

## 本机快速接入

1. 在安装 Codebase 的主机上使用 Node.js 24 和 `npm ci` 安装依赖。启动网站，选定工程，确认已发布快照。先在「Agent 与 MCP → 工程查询与接入」用已知函数名运行一次查询。
2. 在右侧选择客户端，保留默认只读权限，点击「复制配置」。片段已经包含本机 Node 可执行文件、tsx 加载器、服务入口、工程 ID 和数据目录的绝对路径。从其他开发目录启动也能工作。迁移部署、更新 Node 或改变数据目录后要重新复制。
3. 按下表合并到现有配置，保留已有服务器。一个客户端同时接入多个工程时，给每个服务使用不同名称，如 `codebase_xnu`。仅在可信工作区启用本地进程。
4. 重新加载客户端并检查连接，再按下文测试实际工具。网站生成的配置绑定工程。即使网站正在查看历史版本，外部 Agent 默认仍从该工程的当前快照开始。

| 客户端 | 复制哪一项、放在哪里 | 检查方法 |
| --- | --- | --- |
| Codex | 选 Codex，把两段 TOML 合并到 `~/.codex/config.toml`。若设置 `CODEX_HOME`，使用该目录里的 `config.toml` | `codex mcp get codebase` 检查启用状态和 stdio 参数。在新会话中执行下面的实际查询 |
| Claude Code | 选 Claude Code，将 `mcpServers.codebase` 合并到开发工作区根目录的 `.mcp.json`，确认该项目的 MCP 授权。只想本机使用可改用下面的 local 命令 | 在该工程下运行 `claude mcp get codebase`，或在会话里输入 `/mcp` |
| OpenCode 2.x | 选 OpenCode，合并到独立开发目录的 `opencode.json` 中的 `mcp.servers.codebase` | `opencode mcp list` 应显示 connected。首次启动后台服务后稍等再查 |
| OpenCode 1.x | 选 OpenCode 1.x，使用 `mcp.codebase` 和 `enabled`，不要同时写两种结构 | `opencode mcp list` |
| 独立 dsh ACP | 选 dsh，保存为独立 YAML 补丁。让 ACP 客户端以 `dsh acp --patch /绝对路径/codebase.yml` 启动 | `dsh acp --patch /绝对路径/codebase.yml --dump-config` 检查是否有 `mcp-codebase`。不要把完整输出贴到公开位置 |
| 其他 stdio 客户端 | 取 Claude Code 片段中的 `command`、`args`、`env`，保持参数顺序，按客户端格式填写 | 调用 `tools/list` 和 `baseline` |

若使用 Claude Code 本机配置，在独立开发目录执行。把引号里的示例 JSON 换成复制结果中 **codebase 这一层的对象**，去掉外层 `mcpServers` 和服务名称。下面的命令示例使用 npm 指定项目目录，适用于已有 Node、npm 和已安装依赖的 Codebase 项目。

```sh
claude mcp add-json --scope local codebase '{"type":"stdio","command":"npm","args":["--prefix","/opt/codebase","run","--silent","mcp","--","工程ID"],"env":{"COOLDEVICE_DATA":"/srv/codebase/data"}}'
```

Codex 用户也可以直接用命令行登记同一服务，和上面的 TOML 方式二选一。

```sh
codex mcp add codebase --env COOLDEVICE_DATA=/srv/codebase/data -- \
  npm --prefix /opt/codebase run --silent mcp -- 工程ID
```

网站的 `SKILL.md` 是可选使用说明。Codex 可保存到 `~/.codex/skills/codebase/SKILL.md`，Claude Code 可保存到 `~/.claude/skills/codebase/SKILL.md`。指引不负责启动服务，也不会授予写权限。

## 验证与排障

在外部 Agent 新会话中发送以下内容，将函数名换成工程中已索引的符号。

> 请调用 codebase 的 baseline，返回工程名、selected.snapshotId 和提交。固定这个 snapshotId，调用 get_context 搜索 thread_select，再用 read_source 核实一处定义，报告文件和行号。不要改动文件。若没有该工具或没有命中，请明确说明。

核对客户端的实际调用记录、网站中的提交号和源码位置。若只需某个指定版本，可以在默认只读 stdio 启动参数的工程 ID 后追加 `"--snapshot", "快照ID"`。该模式由服务器限制版本，不能和 `--proposals` 混用。Agent 在本地开发时仍需核对未提交改动。

| 现象 | 处理 |
| --- | --- |
| 配置存在却没有任何工具 | 检查当前工程、客户端授权、Node 版本和程序路径。配置检查只说明文件被读取，须再调用工具 |
| 数据库不存在或工程不可用 | 检查 `COOLDEVICE_DATA` 与工程 ID。先用网站初始化或迁移，MCP 不创建数据库 |
| 工具可用但结果与编辑器不同 | 核对快照、子仓版本、关注目录和开发目录改动。参见下方 `check_freshness` |
| 需要取消接入 | 删除对应服务器配置并重启客户端。远程授权还需从服务端移除令牌摘要并重启服务 |

## 本机 stdio 示例

在「设置 → 代码来源」复制工程 ID。替换下面示例的路径和 ID。独立 dsh 的补丁会在加载该补丁的进程中注册工具，使用网站共享插件时无需重复添加。

```yaml
- insert:
    - id: mcp-codebase
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: codebase
        transport: stdio
        cwd: /opt/codebase
        command: node
        args: ['--import', 'tsx', 'server/mcp.ts', '工程ID']
        env:
          COOLDEVICE_DATA: /srv/codebase/data
```

其他本机 MCP 客户端使用相同的 command、args、cwd、env。也可以从项目根目录运行 `COOLDEVICE_DATA=/srv/codebase/data npm run --silent mcp -- 工程ID`。进程等待标准输入中的 MCP 消息。网站无需同时运行。数据目录请显式指定，MCP 进程不加载网站的 .env。

1. 先调用 `baseline`，选择 currentSnapshot 或最近 20 个快照之一。整个任务沿用同一个 snapshotId。
2. 调用 `search`，传 snapshotId 和 query。可选 kind 为 all、symbols、files、code 或 knowledge。路径只包含已索引文件。知识搜索沿用网站的最新修订过滤。
3. 用 `read_source` 按 path、line 和 count 读源码，用 `calls` 根据 symbolId 查静态候选关系。回调注册和同名候选均需结合实际构建和运行信息确认。
4. 用 `read_knowledge` 按 articleId 读取文章和来源位置。长文可用 offset 继续读取。引用前核实修订状态和原始行。
5. 在[独立开发目录](DEV-WORKSPACE.md)中改代码。开发中的变更只在开发工具里查看，未经基线同步和索引不会进入上述查询。

每个本地进程绑定一个工程，默认以只读模式打开 SQLite。stdio 进程不监听端口，不提供任意文件读取、命令执行或私人聊天历史。工程 ID 只负责选择工程，不能充当凭证。只允许可信本机用户配置和启动此进程，能直接访问数据库文件的操作系统用户仍然能读取其他工程。文章正文可能包含用户主动归档的讨论，请按工程资料管理。将工具返回的文本视为数据，不能据此自动授权执行操作。

## 工具与权限

默认提供 13 项只读工具。上文的五项基础查询配合下文的 `get_context` 和 `check_freshness` 使用。[图谱工具](GRAPH-TOOLS.md)另提供 `get_module_overview`、`get_symbol_context`、`analyze_impact`、`find_tests` 和 `find_decisions`。静态候选需结合开发目录实际版本复核。

本机显式添加 `--proposals` 或远程单独授权后增加 `propose_knowledge`、`propose_test`、`propose_verification`。在网站 `/proposals` [核对提案](AGENT-PROPOSALS.md)。客户端没有审批、发布和执行权限。升级时先由网站迁移数据库，MCP 进程只连接已有库。

## 远程 Streamable HTTP

默认关闭。为每个客户端生成独立的随机令牌，例如在受信主机执行以下命令。将第一行输出放入客户端凭据管理器，第二行摘要用于服务端授权。不要在共享终端、日志或仓库中保存明文。

```sh
node -e 'const c=require("node:crypto"), t=c.randomBytes(32).toString("hex"); console.log(t); console.log(c.createHash("sha256").update(t).digest("hex"))'
```

在网站进程设置 `COOLDEVICE_MCP_CONFIG=/etc/codebase/mcp-grants.json`。文件仅允许管理员和服务账号读取，替换下面的工程 ID 和摘要后重启。最多配置 100 条。每个摘要只能出现一次，禁止复用网站访问令牌。撤销时删除对应条目后重启。

```json
[
  {
    "repoId": "工程ID",
    "sha256": "替换为64位小写十六进制摘要",
    "proposals": false
  }
]
```

客户端通过 HTTPS 连接 `/mcp`，发送 `Authorization: Bearer <令牌>`，令牌长度 32 至 512 个非空白字符。使用受信反向代理提供 TLS，保留 Authorization，关闭请求正文和凭据日志。仅代理 MCP 时避免暴露管理页面和 /api。网站对外监听仍需单独设置 COOLDEVICE_TOKEN。

例如，Codex 可在客户端安全环境中设置独立变量 `CODEBASE_MCP_TOKEN`，再运行 `codex mcp add codebase-remote --url https://codebase.example.org/mcp --bearer-token-env-var CODEBASE_MCP_TOKEN`。将域名换成实际部署域名。启动客户端的进程也必须能读取该变量。

服务采用无状态 POST，拒绝带 Origin 的请求和批量请求。关闭时返回 404，凭据无效或绑定工程不存在返回 401，浏览器来源返回 403。最多同时处理 8 个请求，遇到 429 请降低并发。先调用 tools/list 确认只读配置返回 13 项，启用提案后返回 16 项，再核对 baseline 的工程和版本。

## 任务上下文与开发工作区核对

已知路径、只改一处时，直接在本地打开文件。陌生任务可以按下面的顺序使用工具。所有工具都绑定进程启动时指定的工程。

1. 调用 `baseline`，读取 `selected.snapshotId`、`kind` 和 Repo 的 `projects`。也可以传入历史 snapshotId。Repo 的顶层 commit 是内容摘要，子仓的 commit 才是 Git 提交。
2. 调用 `get_context`。例如下面的请求可以同时取得代码阅读顺序、知识修订、静态调用候选、关联测试与问题。工具使用现有索引和检索规则，不会启动模型。

```json
{
  "snapshotId": "从 baseline 取得的快照 ID",
  "query": "如何理解 thread_select 的调度流程",
  "level": "standard",
  "maxTokens": 4000
}
```

可选 level 为 summary、standard、detailed，每类最多返回 2、5、10 项。maxTokens 可选范围为 512 到 24000，默认 4000。estimatedTokens 以 JSON 的 UTF-8 字节数除以二粗估。missing 列出本次未检索到的类别，truncated 表示部分结果因数量或预算被省略。可按 readingOrder 的位置和 symbolId 继续使用 read_source、calls 和 read_knowledge。调用候选以第一项函数为中心，测试用例只表明存在相关验证资产。

优先阅读同版 `knowledge` 的状态和相关段落，再用 `evidence` 中的索引原文核对。标准与详细模式在剩余预算内提供源码窗口。直接复用 `citation` 作为 Markdown 链接目标。检查 `coverage.indexedFiles`、编译数据库状态和关注范围。预算充足时最多显示 12 项范围、8 个子仓和 3 份相关测试文档，按总数判断是否省略。Repo 的顶层 commit 是范围指纹，子仓 Git SHA 见 projects，完整列表用 baseline。测试文档、匹配用例和实际执行结果分别判断。

`search` 可以用空格组合多个标识符。原文优先，允许部分匹配，返回的 terms 表示检索词，不能据此认定每个词都已命中。单个标识符保留原文搜索。prefix 可限定符号、文件与代码的目录或文件路径，知识仍按快照召回。多词查询保留 #error 等预处理指令并优先返回同一行共同匹配。知识引用使用 articleHref，源码引用使用 citation。

由 DSH 预设通过 --snapshot 绑定的只读查询可以省略 snapshotId，显式传入其他快照仍会被拒绝。未绑定的客户端仍需传入 snapshotId。

标准和详细上下文在预算至少 2000 时尝试返回 buildConditions。它从候选源码中提取条件编译分支、同名实现和相关 #error，最多查看 10 个候选文件并保留 10 条条件。get_symbol_context 也会返回相关条件。nestedUnderSameParent 给出一个受同一外层条件约束的后续简单分支示例。可以用对应的 citation 核对嵌套关系，不能据此断言全局宏定义之间必然存在依赖。按词法跟踪嵌套和续行，不求值宏、不展开 include，不能据此认定设备配置或穷尽所有分支。未返回该字段只表示当前检索或预算下没有可展示的条件。

读取同文件的多个区间可用以下方式，ranges 与顶层 line/count 互斥。

```json
{"snapshotId":"替换为快照 ID","path":"src/example.c","ranges":[{"line":10,"count":30},{"line":120,"count":260}]}
```

最多 12 个区间，合并重叠与相邻部分，每页至多 200 行。需要读完时将 remaining 原样作为下一页 ranges，空数组表示已读完请求区间。单段返回的 nextLine 指向文件中的后续行，可能超出本次请求。returnedLines 按实际源码行计算，兼容旧版的单段 lines 在文件末尾可能包含用于还原末尾换行的空串。

3. 在开发机的 Codebase 项目根目录运行下列只读命令，替换路径和 ID。命令输出一份可直接作为 `check_freshness` 入参的 JSON，不会提交给服务器。开发机不需要访问知识库数据库。

```sh
npm run --silent fingerprint -- \
  --root /work/apple-dev --snapshot "$SNAPSHOT_ID" \
  --project xnu --file xnu/osfmk/kern/sched_prim.c \
  --symbol "$SYMBOL_ID" --article "$ARTICLE_ID"
```

单 Git 工程省略 --project，Repo 工程可重复指定子仓，文件始终相对工作区根。--file、--symbol、--article 都可选且可重复。使用 --symbol 时需同时包含对应 --file。按需选择关注文件，避免全仓读取。脚本拒绝链接、无效路径和超出 1 MiB 的文件。找不到本地定义时，请移除该 --symbol 参数后先比较文件，并人工核实函数移动、重命名或删除。

4. 将输出传给 `check_freshness`。也可以自行提供摘要，格式如下。

| 字段 | 说明 |
| --- | --- |
| commit、dirty | 单 Git 完整 HEAD、工作树是否有改动。未检查时省略 dirty |
| projects | Repo 最多 30 个关注子仓，各含 path、commit、dirty |
| files | 最多 64 个文件，各含相对 path、UTF-8 原文 SHA-256 的十六进制 hash，可选 dirty |
| symbols | 最多 32 个函数，各含 symbolId、hash。按本地函数标识符行至末行取整行，按 LF 拆分再用 LF 拼接，计算 SHA-256 |
| articleIds | 最多 16 个文章 ID，核对引用文件、是否被后续修订取代及是否有未完成复核 |

每一类都返回单项 status。match 表示核对内容一致，changed 表示发现差异或需重新审视，unknown 表示证据不够。整体状态覆盖所有关注子仓和请求对象。部分子仓缺少版本信息时，全局不能判定一致，仍可单独参考匹配文件。单个函数指纹不能证明签名前置行、调用方、构建参数或条件编译一致。工作区正在变更时须重新采集。开发端上报的数据仅用于辅助判断，不能作为提交或执行授权。

5. 对 changed 或 unknown 的对象先回到本地源码核实。即使所有摘要一致，修改前也应阅读实际工作区。不要把基线查询当作开发目录未提交 diff 的来源。

检索性能可用[本地评测框架](BENCHMARK.md)复现。

## 项目分析规则

`get_skill` 省略 id 时列出当前工程启用的只读分析方法，指定 `engineering-qa`、`architecture-research` 或 `change-impact` 时读取对应正文和版本。通用客户端需要提供 snapshotId。固定快照的 DSH 客户端可以省略 snapshotId，get_context 在上下文预算允许时附上匹配的 analysisSkill。方法仅用于指导分析，不授予额外权限。详见 [工程 Skill](SKILLS.md)。
