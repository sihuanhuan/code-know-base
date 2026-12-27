# XNU 调度与热保护检索样例

[任务文件](benchmark.json) 的预期位置对应子仓 `xnu` 的提交 `f6217f891ac0bb64f3d375211650a4c1ff8ca1ea`。升级版本时先复核定义行号。问题和行号都已公开，适合作为回归样例，不是盲测。

```sh
npm run --silent benchmark -- \
  --data "$COOLDEVICE_DATA" --repo "$REPO_ID" \
  --tasks examples/xnu/benchmark.json --repeat 5
```

可追加 `--workspace /work/apple-dev` 使用本地检出。只有所选索引文件与快照一致时才进行对比。本文记录一次本机运行，使用 23 个已索引文件和该快照已有知识。MCP 进程启动及首次基线查询约 147 ms，下面的检索中位耗时不含启动。

| 任务 | 工作区关键词扫描 | MCP 上下文 | MCP 后读取首处源码 |
| --- | --- | --- | --- |
| thread_setrun 定义 | 1/1 · 7.0 ms | 1/1 · 4.3 ms | 1/1 · 4.6 ms |
| thread_select 与调度选择 | 2/2 · 6.6 ms | 2/2 · 6.0 ms | 2/2 · 6.3 ms |
| 热保护入口 | 0/1 · 1.6 ms | 1/1 · 5.5 ms | 1/1 · 6.1 ms |

分数是命中的预设文件与行号数。热保护任务的关键词是 thermal，工作区扫描在前 40 行匹配后停止，未覆盖 setThermalState 的定义。更精确的关键词或不同的排序可能改变结果。MCP 受已有知识、索引质量和检索规则影响。本次未调用 LLM，不能从结果推算模型的 Token 节省、答案质量或开发速度。已知文件和行号时直接读取即可。
