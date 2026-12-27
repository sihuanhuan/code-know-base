# 外部 Agent 提案与回传

已有的 stdio 配置默认只读。要给某个可信本地客户端授权，在该客户端的工程 ID 参数之后单独追加 `--proposals`，例如以下命令。

```sh
COOLDEVICE_DATA=/srv/codebase/data npm run --silent mcp -- 工程ID --proposals
```

仅在受信主机使用有数据目录写权限的进程。此参数开放三项提案工具。移除参数并重启即可恢复只读。没有发布、审批、执行测试或交付的 MCP 工具。个人部署需用系统账户和网站访问令牌保护数据库与审核接口，不能把网站令牌交给提交提案的客户端。

## 通用约束

从 baseline 取得 snapshotId 和 commit，按同一快照读取证据。每份提案携带幂等键 idempotencyKey、来源声明 source 和变更原因 rationale。幂等键在工程内唯一，可用 UUID。同一请求重发返回原提案状态，改变内容、快照或提案类型必须换新键。source 由调用者填写，不能用于身份认证。不要附带凭证、私人聊天、整份日志或宿主机路径。

新增知识或用例不传 base。修订应给出 `"base":{"id":"当前修订 ID","revision":2}` 及完整替代内容。审核前如果快照索引、构建上下文、原记录或其最新修订有变化，接收将失败，请重新阅读后提交。原修订不会被覆盖。每份提案最大 160000 字节。

### propose_knowledge

```json
{
  "snapshotId": "替换为快照 ID",
  "idempotencyKey": "demo-knowledge-1",
  "source": "Codex / task-17",
  "rationale": "补充档位换算定义，未验证运行时绑定",
  "title": "配额档位换算",
  "summary": "配额示例中的换算入口",
  "content": "quota_state_to_bytes 接收一个 unsigned long 类型的档位参数。",
  "references": [{"path":"src/quota/demo_quota.c","line":25,"evidence":"static unsigned int quota_state_to_bytes(unsigned long state)"}]
}
```

知识与用例须给出 1 到 12 个源码引用。evidence 从指定行首逐字引用，保留缩进，去除首尾空白后至少 8 字符。提交和接收都会核验。系统可核对源码文本，结论是否成立仍需审阅。文章修订应保留有效引用及原有交互链接。新增文章作为 AI 笔记保存，接收不授予人工校验签名。

### propose_test

将上例的幂等键改为新值，保留 source、rationale、snapshotId、references 和 title。去掉 summary、content 并增加以下字段。可选 preconditions 表示前置条件。

```json
{
  "category": "配额",
  "priority": "P1",
  "preconditions": "准备配额示例",
  "steps": [{"action":"输入档位 0","expected":"返回 0 字节"}]
}
```

接收后保存为正式用例修订，沿用原有用例编号及关联。新用例按第一条证据定位源码。保存不会自动执行测试。

### propose_verification

绑定已发布的用例修订。testedCommit 填快照 commit、Repo 内容摘要或该快照已登记的外部提交完整 SHA。提供已脱敏的执行证据。outcome 仅支持 PASS、FAIL、BLOCKED、ERROR。

```json
{
  "snapshotId": "替换为快照 ID",
  "idempotencyKey": "demo-evidence-1",
  "source": "CI / job-17",
  "rationale": "回传本地测试结果",
  "base": {"id":"替换为用例修订 ID","revision":1},
  "testedCommit":"替换为被测版本",
  "environment":"测试机编号与系统版本",
  "artifact":"构建编号",
  "outcome":"FAIL",
  "actual":"填写实际观察",
  "evidence":"填写已脱敏的原始日志摘录"
}
```

## 人工审核

在当前快照的「Agent 提案」点击刷新，选择待审项，对照原文、依据、目标版本和新内容。可填审核意见，再接收或拒绝。「已处理」保留审核记录与来源。外部结果归档为独立证据，不生成正式运行、不冒充实测通过，也不解除交付条件。报告的原始真实性和被测产物仍须人工核实。
