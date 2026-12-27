# MCP 静态关系和变更复核

使用 [本地 MCP](MCP.md) 接入。以下五个只读工具都需要 `snapshotId`，可选 `limit` 为每类返回数，默认 8，范围 1 至 20。路径为项目内相对路径，只查当前工程索引。结果限定在请求的基线，不访问开发工作区。

| 工具 | 附加参数 | 主要用途 |
| --- | --- | --- |
| `get_module_overview` | 可选 `path`，目录或文件 | 从被引用较多的符号入手，查看同模块声明与跨边界调用 |
| `get_symbol_context` | `symbolId`，通过 search 获取 | 查看定义、调用、注册、宏和结构体成员候选。usedAt 为函数内命中行 |
| `analyze_impact` | 至少提供 paths、symbolIds、fromSnapshotId 之一，depth 取 1 至 4，默认 2 | 从变更处沿调用者方向查找潜在影响，复核关联知识与测试 |
| `find_decisions` | 可选 path、query | 查询同快照需求中已确认的决策，不含计划草稿与聊天消息 |
| `find_tests` | 可选 path、query、symbolId | 查询最新用例修订、最近完成的手工或 JUnit 结果。模拟结果不计入 |

## 推荐流程

1. 获取当前快照和历史快照 ID，以 `get_module_overview` 查看目标目录。参考 boundary 确认跨目录依赖。
2. 取目标 symbolId，用 `get_symbol_context` 查看 incoming、outgoing、callbackCandidates。结合 read_source 核对定义位置和分派条件。
3. 开发前调用 `analyze_impact`，提供当前快照和拟改的文件或符号。提交后也可以比较两个已发布快照。

```json
{
  "snapshotId": "新快照ID",
  "fromSnapshotId": "旧快照ID",
  "depth": 2,
  "limit": 8
}
```

4. changes 对比索引文件哈希，路径范围变化也可能导致增删。previous 包含旧快照已删除文件及其关联，current 包含新快照的影响。每个调用者返回最短到达深度 hop 和一个命中点 callLine。paths 最多 64 个文件，symbolIds 最多 32 个当前版本符号。手动指定的路径会和快照差异取并集。
5. 用 `find_tests` 确认测试版本和历史结果。lastResult 为 null 表示没有可用的已完成记录。应核对 runId 与 patchHash，历史结果不能证明本地修改已通过验证。

## 解释边界

- 工具使用已索引函数边，按需解析 C/C++ 声明。结构体、宏、文件级变量、函数指针依赖来自同名词法匹配。不会验证条件编译、类型绑定或运行时分派。同文件关联用于提示复核，可能包括不直接相关的文章和用例。
- 单次声明扫描优先处理目标文件或目录，最多 64 个文件、累计 1 MiB。coverage 报告扫描范围。truncated 为 true 时应缩小范围复查。references 只列同一文件中各名称的首次命中示例。
- 影响分析按访问过的节点去重，避免递归调用产生循环。未发现关联不能证明没有影响。阅读决策或知识后请用 check_freshness 对照实际开发版本。
- 运行 `npx tsx --test tests/graph-tools.test.ts` 验证协议、路径边界、关联与测试证据。

## 跨版本符号与头文件依赖

提供 `fromSnapshotId` 时，`analyze_impact` 增加 `symbolChanges`。counts 统计新增 added、删除 deleted、修改 modified、移动 moved、歧义 ambiguous 和未变化 unchanged。items 只列变化和歧义。before 与 after 的 symbolId 分别属于旧、新快照，调用 get_symbol_context 时传入对应快照 ID。

- 在两版同名函数中，优先一对一匹配同路径和函数指纹，再比对路径与签名、跨文件指纹、跨文件签名，最后检查同路径同名的唯一剩余候选。basis 说明匹配依据。重载顺序变化不依赖序号 ID 判定。仅行号变化不视为移动。
- 跨文件匹配标记为 moved，contentChanged 表示索引函数指纹是否同时变化。同名但无法唯一匹配的结果合并为一个 ambiguous 名称组，每边最多展示 3 个候选，并附总数。函数重命名没有可靠身份依据时表现为删除与新增。指纹由当前词法索引产生，不能证明实现或运行行为等价。
- current 和 previous 中的 dependencies 给出受影响文件、包含行号、目标头文件、最短跳数和同名候选数。只处理采样范围内字面量形式的 `#include "file.h"` 与 `#include <file.h>`。引号引用先尝试同目录路径，否则按索引路径后缀匹配。不推断宏展开、实际编译搜索顺序和生效分支。受影响文件中的函数也会进入上游调用和知识、用例复核集合。文件依赖和调用者分别受 depth 限制。
- analyze_impact 的 JSON 数据预算为 58,000 字节。超出时缩减较大的结果列表并标记 truncated，保留计数和完整对象。使用 `npx tsx --test tests/graph-*.test.ts` 可验证跨版本、重载、循环依赖、同名候选和响应预算。
