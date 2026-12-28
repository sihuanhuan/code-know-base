# 工程检索对照评测

这套脚本测量从固定任务得到源码定位所需的时间、工具调用和返回量。它不调用模型，不需要 dsh 凭证，也不会生成知识、提交修改或触发同步任务。结果无法代表模型推理用时、实际 Token、回答正确率或开发成功率。

## 快速运行

从项目根目录运行以下命令，需要 Node.js 24、Git 和已安装的项目依赖。

```sh
npm run --silent benchmark -- --repeat 3 > /tmp/bench.json
```

默认在临时目录中创建配额服务样例，执行函数定义、回调路径两项任务，结束后清理临时目录。每次创建的工程 ID、快照 ID 和 Git 提交可能不同。比较多次结果时建议固定同一个工程、快照和任务集。

## 使用自己的工程

先在网站同步并索引工程。在「项目与设置」复制工程 ID。准备一个 JSON 数组，例如将下列内容保存为 `/tmp/tasks.json`。示例路径和行号对应教学样例，接入 XNU 等项目时替换为实际关注目录内人工核实过的位置。

```json
[
  {
    "id": "definition",
    "query": "quota_state_to_bytes",
    "expected": [{ "path": "src/quota/demo_quota.c", "line": 25 }]
  },
  {
    "id": "callback",
    "query": "quota_update_demo 如何通过 set_cur_state 更新配额",
    "keywords": ["quota_update_demo", "set_cur_state"],
    "expected": [
      { "path": "src/quota/quota_service.c" },
      { "path": "src/quota/demo_quota.c" }
    ]
  }
]
```

```sh
npm run --silent benchmark -- \
  --repo "$REPO_ID" --data "$COOLDEVICE_DATA" \
  --tasks /tmp/tasks.json --repeat 6 > /tmp/bench.json
```

- `--data` 可省略，默认读取环境变量 `COOLDEVICE_DATA` 或项目下的 `.cooldevice`。脚本不加载网站的 .env。
- `--snapshot` 可指定历史快照。默认在启动时通过 MCP 获取工程当前快照并固定到评测结束。
- `--workspace` 可传独立开发目录。默认直接读取快照目录，用相同索引范围比较检索策略。脚本在计时前按文件指纹校验，缺失、链接或内容不同会终止，不会重置开发目录。评测期间请勿修改目录和基线知识。
- `--repeat` 取 1 到 30，默认 3。三个策略轮换执行先后顺序。建议使用 3 的倍数，减少缓存顺序影响。
- 任务数量为 1 到 100，每个 `id` 唯一。`query` 是提交给 MCP 的问题。`keywords` 是可选的工作区检索词，最多 8 个，适合为自然语言问题提供已知源码标识符。未指定时使用完整问题作字面检索。不得把只在标准答案中出现的提示词提供给某一组。
- `expected` 每项都要给出精确的工程相对路径，Repo 工程包含子仓前缀。可选 `line` 从 1 开始。不传行号只评文件定位。重复、未索引或行号越界的预期会报错。预期证据只用于计分。

## 如何读报告

| 策略 | 模拟操作 | 计分依据 |
| --- | --- | --- |
| workspace | Node.js 按路径顺序逐文件读取，对任一关键词做不区分大小写的字面匹配，最多返回 40 行 | 匹配行 |
| mcp | 使用真实 stdio 客户端调用一次 get_context，标准级别，预算 4000 | readingOrder 中的源码起始行 |
| hybrid | 同样请求 get_context，再从本地读取首个有效推荐位置及上下各 10 行 | 推荐起始行和实际展开的行 |

每行本地结果最多返回 320 个字符。找不到有效推荐时，混合策略只有一次 MCP 调用。每个预期位置每轮最多计一次命中，命中率为 `hits / expected`。只命中文件不能证明理解了其中的实现。三个策略的返回内容不同，发生速度差异时应同时比较证据命中和返回量。

- `taskSetHash` 标识解析后的任务集，`snapshotId` 与 `commit` 标识数据基线。
- `startupMs` 单列启动 MCP、握手和获取基线的耗时。建样例、文件指纹预检、预期校验均不计入查询时间。预检会预热文件系统缓存。
- `medianMs` 是单任务、单策略的耗时中位数。每轮原始结果位于 `runs`，`ms` 包含调用、读取、序列化和结果解析。
- `calls` 是模拟工具级调用数，把一次本地扫描或一次定位展开各计为一次。它不等于文件打开次数。
- `returnedBytes` 为结果 JSON 的 UTF-8 字节数，不含协议封装。报告本身不保存源码正文、问题文本或知识内容。
- `workspaceReadBytes` 只统计本地检索读取的源文件字节数。MCP 进程内部的 SQLite 查询和索引开销不计入此项。

本地扫描使用固定实现，不能直接代表 rg、编辑器索引或 Agent 自主探索的表现。实际选择策略时建议分开测已知符号定位、跨文件关系与陌生模块理解，保留同一快照和任务集的原始结果。

## 导入真实 Agent 执行结果

独立命令 `npm run evaluate` 离线导入四组已完成的任务记录，按同一份任务清单、工程、快照、提交、Agent 和模型比较。导入过程不会发出模型请求、执行任务、启动 MCP 或访问工作区。数据由实验人员从 Agent 遥测、审核记录与测试报告整理。这里不提供实测数字，不能将检索脚本的返回字节数换算成实测 Token。

| strategy | 允许的工程理解方式 |
| --- | --- |
| A | 工作区文件 |
| B | MCP |
| C | MCP 与工作区文件 |
| D | MCP、工作区文件与统一工程 Skill |

每组使用相同的模型版本、参数、初始工作区状态、任务提示和判分标准。每项任务开启独立会话。修改任务要为各组提供相同的执行及验证权限，记录 B 组仅用 MCP 做工程查询的限制。如果 B 组没有执行条件，保留该任务条目并将无法验证的指标留空。避免在各组间传递完成结果或让新提案改变实验中途的知识库。

### 生成与填充模板

可复用上面的检索任务清单。需要实际修改并验证的任务请在独立评测清单中增加 `"requiresChange":true`。参见[混合任务示例](../examples/evaluation/tasks.json)、[A 组空白模板](../examples/evaluation/A.template.json)和[结果 JSON Schema](../examples/evaluation/results.schema.json)。空白模板必须填入实际运行标识及基线信息才可导入。

```sh
tasks=examples/evaluation/tasks.json
out=$(mktemp -d)
for group in A B C D; do
  npm run --silent evaluate -- --tasks "$tasks" --template "$group" > "$out/$group.json"
done
echo "$out"
```

每个文件填写相同的 repoId、snapshotId、commit、agent 和 model。版本以 MCP baseline 的 selected 为准，Repo 采用快照内容摘要。agent 和 model 应含具体名称与版本。保留模板中的 taskSetHash，它由标准化任务清单计算，修改问题、期望位置、任务顺序或验收范围后需要重新生成整套模板。仅传递问题给 Agent，保留标准答案用于独立判分。

每个 results 条目按以下规则填写。缺失的指标保留 null，实际观测到的零或失败才填 0 或 false。

| 字段 | 采集方式 |
| --- | --- |
| id、runId | id 对应任务，runId 是独立运行的唯一编号，四组合计不得重复 |
| elapsedMs | 从任务开始到最终响应或执行终止的总耗时，单位毫秒 |
| inputTokens、outputTokens | 模型或客户端记录的实际输入、输出 Token，统一缓存计量口径 |
| toolCalls、sourceBytes | 工具调用次数、实际读取源码的 UTF-8 字节数，统一是否包含重复读取 |
| reviewRef | 人工或独立评分记录编号。填写答案、引用或过期误用评价时必填 |
| answerCorrect | 按任务验收标准核对答案是否正确 |
| citations | 填写对象 `{"total":3,"checked":3,"correct":2}` 表示共三处引用、检查三处、两处正确。正确数不能超过检查数 |
| staleMisuse | 误用过期知识填 true，经审核无误用填 false，没有可靠核查结果填 null |
| changeVerified、verificationRef | 只用于 requiresChange 任务。修改已按验收条件验证通过才填 true，须提供验证报告编号 |

仅填写脱敏编号，避免携带令牌、源代码、私人对话或完整执行日志。工具校验数据结构与编号一致性，无法自行确认实验过程、证据真实性及模型实际工具使用情况。

### 比较与解释

填写四个文件后在同一终端执行以下命令。

```sh
npm run --silent evaluate -- --tasks "$tasks" \
  "$out/A.json" "$out/B.json" "$out/C.json" "$out/D.json" > "$out/comparison.json"
```

- 任一组缺失、重复任务、重复运行编号、快照或任务集不匹配时终止比较。执行中止也要保留实际 runId，可将未采集的指标留空。
- groups 按 A 到 D 输出逐任务数据和汇总。costs 统计耗时、输入与输出 Token、总 Token、工具次数和源码量。单项有缺失时 total 和 mean 为 null，同时给出 observed、unknown。
- answerCorrect、staleMisuse 和 changeVerified 的 yes、no、unknown 分列。observedRate 仅看已评价样本，完整 rate 要求所有适用任务都有结论。过期误用率越低越好，未安排修改任务时修改验证率为空。
- citations 以已核查引用总数计算 observedRate。缺少记录、存在零引用任务或未核查完整时，完整 rate 为空。建议结合 noCitations 和 unknownTasks 分析。
- comparisons 中 relativeToA 按 `(本组总量 - A组总量) / A组总量` 计算。如 -0.25 表示比 A 组少 25%。任何一侧数据不全或 A 组为零时不计算比例。先看质量和覆盖范围，再比较相同条件下的消耗。单次实验不足以推断通用收益。

## DSH 实际问答回归

使用同一模型、固定版本和新的只读工程会话，依次提问「xnu关于热管理，有什么策略」「xnu有根据大小核和smt进行特殊的调度策略吗」。保留问题顺序以计入第二题的上下文影响。分别记录每轮耗时、工具次数、错误、返回字符数和首次读取同版知识的时机。不要把检索回放当作模型实测。

对 XNU 子仓 f6217f891ac0 的抽查项如下，切换版本后应重新核对位置。

- 热告警置位条件见 IOPMrootDomain.cpp 8539–8555。区分告警、过温睡眠请求、核心推荐与供电，不能把控制器的未见实现写成已证实因果。
- 调度回答必须覆盖异构集群和 SMT。检查 sched_clutch.c 64 和 sched_amp.c 55 两条编译限制，检查 sched_prim.c 2082 与 2136 两个同名分支。不得从静态分支推断具体设备配置。
- 用多种中英文问题核对首轮上下文。检查引用是否覆盖实际判断，而非仅检查行号有效。用浏览器确认同版文章和源码均可跳转。
- 单轮变快可能伴随回答变短。比较多轮结果并报告波动，不能用单次最快值代表常态。仅在工程授权范围内评估，不归档测试对话为正式知识。
