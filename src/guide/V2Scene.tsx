import { useState } from "react";
import {
  BookOpen,
  MessagesSquare,
  ClipboardCheck,
  Workflow,
  History,
  Plug,
  ArrowRight,
  TriangleAlert,
  ShieldCheck,
} from "lucide-react";
import { Panel, Picks, Row, Signal, Steps } from "./Scenes";

export const v2Chapters = [
  {
    id: "v2-agents",
    icon: Plug,
    label: "Agent 与 MCP",
    title: "先核对基线，再决定读哪些源码",
    page: "Agent 与 MCP",
    url: "agents",
    entry: "Agent 与 MCP → 任务上下文 → 工作区核对",
    actions: ["运行示例查询", "核对文件指纹"],
    steps: [
      "选择开发目录的代码状态，观察同一个查询会获得哪些材料。",
      "把索引列出的路径与工作区指纹进行比对。正式操作只需提交摘要和相对路径。",
      "切换工作区状态重试。知识可以指路，真正修改前还要在开发目录阅读目标代码。",
    ],
  },
  {
    id: "v2-sessions",
    icon: MessagesSquare,
    label: "dsh 原生会话",
    title: "从原生讨论中挑出可复用的结论",
    page: "dsh 会话",
    url: "sessions",
    entry: "dsh 会话 → 选择并提炼 → 前往知识问答提炼",
    actions: ["选择并提炼", "查看提炼分支"],
    steps: [
      "这里有三条示例消息。先进入选择模式，保留需要长期复用的内容。",
      "勾选消息，预览将送往知识问答的选段。原会话继续由 dsh 保存。",
      "进入真实知识问答后，再选择生成知识草稿、需求或 TODO。分支里的修改不会写回原对话。",
    ],
  },
  {
    id: "v2-modules",
    icon: BookOpen,
    label: "模块知识",
    title: "找出未被知识引用的文件",
    page: "知识库",
    url: "knowledge",
    entry: "知识库 → 模块知识 → 覆盖与缺口 / 增量复核 / 待审草稿",
    actions: ["定位知识缺口", "预览待审草稿"],
    steps: [
      "选择一个模块。覆盖率按本快照中有效知识引用的文件数计算。",
      "优先补充影响行为却没有说明的实现文件，核对来源行号。",
      "实际生成只创建草稿。批准前核对证据；已人工校验的文章请在原文维护。",
    ],
  },
  {
    id: "v2-proposals",
    icon: ClipboardCheck,
    label: "提案审核",
    title: "区分知识、用例和外部验证证据",
    page: "提案审核",
    url: "proposals",
    entry: "Agent 与 MCP → 提案审核 → 对比依据 → 接收或拒绝",
    actions: ["核对提案依据", "模拟审核决定"],
    steps: [
      "选择一类外部提案。Agent 需启用提案权限，普通只读接入无法写入。",
      "阅读材料和适用范围，自行决定是否接收。这里的选择不会提交到工程。",
      "对比不同提案的后果。接收外部声明不会把测试标成已通过。",
    ],
  },
  {
    id: "v2-records",
    icon: History,
    label: "工程记录",
    title: "从验收缺口追到验证报告",
    page: "工程记录",
    url: "records",
    entry: "工程记录 → 验收缺口 / 结果回退 → 查看报告",
    actions: ["查找关联记录", "对比报告"],
    steps: [
      "挑选验收缺口或结果回退，查看这两类记录的判断依据。",
      "同一任务中有提案、提交和报告。核对报告对应的用例和被测版本。",
      "查看报告细节再决定补用例还是排查回退。没有实测证据时保留缺口。",
    ],
  },
  {
    id: "v2-automation",
    icon: Workflow,
    label: "自动化",
    title: "只在关注路径变化时运行复核",
    page: "自动化",
    url: "automation",
    entry: "自动化 → 新快照 → 变更路径条件 → 预览材料 → 执行记录",
    actions: ["匹配触发条件", "查看模拟执行记录"],
    steps: [
      "选择一组主线变化。Repo 仍全量同步，工作流只匹配关注路径。",
      "比较路径命中、未命中和模型超时三种情况。自动触发从启用后的新快照开始。",
      "示例只允许连接中断或超时重试一次。实际工作流按配置执行，失败后请查看任务记录。",
    ],
  },
];

const source = "kernel/sched/latency.c:23";
const messages = [
  "明天再讨论排期。",
  "调度延迟恢复正常时，计数怎么处理？",
  "trace_latency 的修复方案应在正常采样后清零，并补充间断超限用例。",
];
type Props = {
  id: string;
  step: number;
  limit: number;
  go: (n: number) => void;
};
export function V2Scene({ id, step, limit, go }: Props) {
  const [choice, pick] = useState(0);
  const [selected, select] = useState([1, 2]);
  const [accept, approve] = useState(true);
  const first = step > 0,
    done = step === 2;
  const topic = v2Chapters.find((c) => c.id === id)!;
  const controls = (options: string[]) => (
    <Picks
      options={options}
      selected={choice}
      pick={(n) => {
        pick(n);
        approve(true);
        go(0);
      }}
    />
  );
  const panel = (left: React.ReactNode, right: React.ReactNode) => (
    <>
      <Panel icon={topic.icon} title={topic.label} meta="本地演练">
        {left}
      </Panel>
      <Panel
        icon={ShieldCheck}
        title={done ? "结果与下一步" : first ? "核对依据" : "操作预览"}
        meta="调度延迟 · b4d12ca"
      >
        {right}
        <div className="guide-stages" aria-label="演练步骤">
          {["选择材料", "核对依据", "查看结果"].map((name, i) => (
            <button
              key={name}
              aria-current={step === i ? "step" : undefined}
              disabled={i > step + 1}
              onClick={() => go(i)}
            >
              {i + 1} · {name}
            </button>
          ))}
        </div>
      </Panel>
    </>
  );
  if (id === "v2-agents")
    return panel(
      <>
        <h2>什么情况下会重复记录延迟？</h2>
        <Row name="同步基线">
          <code>/baseline/main · b4d12ca</code>
        </Row>
        <Row name="独立开发">
          <code>/dev/latency-fix</code>
        </Row>
        {controls(["同一提交", "本地有修改", "缺少指纹"])}
        <small>
          示例仅比对状态。真实查询可在 Agent 与 MCP 页复制 Codex、Claude
          Code、OpenCode 或 dsh 接入配置。
        </small>
      </>,
      <>
        <div className="micro">
          <code>get_context</code>
          <ArrowRight />
          <code>check_freshness</code>
        </div>
        {first ? (
          <>
            <Row name="先读源码">
              <code>{source}</code>
            </Row>
            <Row name="再看知识">延迟采样的复位条件 · v2</Row>
          </>
        ) : (
          <p>优先获取任务上下文，按推荐顺序阅读函数、文章和测试用例。</p>
        )}
        {done ? (
          <Signal good={!choice}>
            {
              [
                "match · 提交一致且工作树干净。复用基线说明，再核对具体实现。",
                "changed · 目标文件已变化。先读开发目录中的 diff，回查计数分支。",
                "unknown · 无法验证工作树。先补充文件指纹，再判断知识是否适用。",
              ][choice]
            }
          </Signal>
        ) : (
          <small>知识与代码来自固定快照。平台不会自动同步开发目录。</small>
        )}
      </>,
    );
  if (id === "v2-sessions")
    return panel(
      <>
        <h2>仅选择需要保留的消息</h2>
        {messages.map((m, i) => (
          <label
            key={m}
            className="guide-turn"
            data-picked={first && selected.includes(i)}
          >
            {first && (
              <input
                type="checkbox"
                checked={selected.includes(i)}
                disabled={selected.length === 1 && selected[0] === i}
                onChange={(e) => {
                  select(
                    e.target.checked
                      ? [...selected, i]
                      : selected.filter((n) => n !== i),
                  );
                  go(1);
                }}
              />
            )}
            <span>
              <small>{i === 2 ? "dsh" : "你"}</small>
              {m}
            </span>
          </label>
        ))}
      </>,
      <>
        <h2>
          {first
            ? "选中 " + selected.length + " / 3 条"
            : "基线分析 · 只读 MCP"}
        </h2>
        {first ? (
          messages.map((m, i) => selected.includes(i) && <p key={m}>{m}</p>)
        ) : (
          <p>
            需要从终端继续？在原生会话里选择「命令行续聊」，复制命令即可继续同一讨论。
          </p>
        )}
        <Signal good={done}>
          {done
            ? "已模拟生成独立分支。知识、需求和 TODO 都需在问答中进一步提炼。"
            : "只复制可见正文，不导入系统消息、思考和工具输出。"}
        </Signal>
      </>,
    );
  if (id === "v2-modules") {
    const scopes = [
      ["core.c", "tick.c", "latency.c"],
      ["clock.c", "trace.c"],
    ][choice];
    const missing = scopes.at(-1);
    return panel(
      <>
        <h2>覆盖与缺口</h2>
        {controls(["kernel/sched", "kernel/time"])}
        {scopes.map((name) => (
          <Row name={name} key={name}>
            <span className={name === missing ? "fail" : "pass"}>
              {name === missing ? "尚无知识引用" : "已有同版引用"}
            </span>
          </Row>
        ))}
        <div className="reading">
          <b>
            {scopes.length - 1} / {scopes.length}
          </b>
          <span>文件已覆盖</span>
        </div>
      </>,
      <>
        <h2>{first ? missing : "从路径定位缺失的依据"}</h2>
        {first && <code>{choice ? "kernel/time/trace.c:31" : source}</code>}
        {done ? (
          <>
            <div className="added">
              {choice
                ? "说明采样时间的单位及换算顺序。"
                : "说明超过 " +
                  limit +
                  " ms 的连续计数，以及正常采样后的复位规则。"}
            </div>
            <Signal>待审稿尚未发布，覆盖率保持不变。</Signal>
          </>
        ) : (
          <p>
            查看增量复核可以找出失效结论。标记已复核仅表示看过差异，不会改写文章。
          </p>
        )}
      </>,
    );
  }
  if (id === "v2-proposals")
    return panel(
      <>
        <h2>待审提案</h2>
        {controls(["知识修订", "测试用例", "外部验证"])}
        <Row name="材料">
          {
            [
              "补充调度采样复位规则",
              "增加间断超限后不应记录的边界用例",
              "外部运行方声明已通过设备测试",
            ][choice]
          }
        </Row>
        <Row name="来源">外部 Agent · b4d12ca</Row>
        {first && (
          <Picks
            options={["接收", "拒绝"]}
            selected={accept ? 0 : 1}
            pick={(n) => {
              approve(!n);
              go(1);
            }}
          />
        )}
      </>,
      <>
        <h2>
          {first
            ? ["关联现有文章 v2", "输入与预期", "外部声明 · 已脱敏"][choice]
            : "先检查基准版本与证据"}
        </h2>
        {first ? (
          <code>
            {
              [
                source,
                "34 → 4 → 38 → 36 ms · 预期记录 0 次",
                "报告 R-42 · 设备样本 A · 仅一轮",
              ][choice]
            }
          </code>
        ) : (
          <p>
            核对是否与当前文章、用例及被测版本一致。资料冲突时可拒绝并写下原因。
          </p>
        )}
        {done && (
          <Signal good={accept}>
            {accept
              ? [
                  "新修订保留原文，作者仍为 AI，未签署人工校验。",
                  "接收用例，等待加入测试计划并执行。",
                  "仅归档外部证据，交付状态保持不变。",
                ][choice]
              : "提案已模拟拒绝，原有工程资料保持不变。"}
          </Signal>
        )}
      </>,
    );
  if (id === "v2-records")
    return panel(
      <>
        <h2>调度延迟 · 验收记录</h2>
        {controls(["验收缺口", "结果回退"])}
        <Steps
          items={[
            "需求 · 连续 3 次超限才记录",
            "开发提交 · a21d0c8",
            "验证报告 · R-42",
          ]}
          index={step}
        />
        <small>演示记录，仅用于理解追踪关系。</small>
      </>,
      <>
        <h2>{choice ? "同一用例结果变化" : "仍缺哪些测试证据？"}</h2>
        {first ? (
          <table>
            <thead>
              <tr>
                <th>用例</th>
                <th>基准报告</th>
                <th>当前报告</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>连续超限</td>
                <td>通过</td>
                <td>通过</td>
              </tr>
              <tr>
                <td>间断超限</td>
                <td>通过</td>
                <td className="fail">{choice ? "失败" : "未执行"}</td>
              </tr>
            </tbody>
          </table>
        ) : (
          <p>按类型筛选记录，从需求回看验收条件和关联报告。</p>
        )}
        {done && (
          <div className="notice">
            <TriangleAlert />
            {choice
              ? "已知用例回退。查看报告与基准报告，比较提交、配置和日志。"
              : "没有执行记录。将间断超限用例加入验证计划，补实测结果。"}
          </div>
        )}
      </>,
    );
  const miss = choice === 1,
    timeout = choice === 2;
  return panel(
    <>
      <h2>新快照 · 只读复核</h2>
      <Row name="路径条件">
        <code>kernel/sched</code>
      </Row>
      <Row name="重试条件">仅连接中断或超时 · 最多 1 次</Row>
      {controls(["调度代码变化", "其他目录变化", "命中后超时"])}
      <code>{miss ? "kernel/time/clock.c" : "kernel/sched/latency.c"}</code>
    </>,
    <>
      <h2>
        {first
          ? miss
            ? "未命中条件"
            : "路径匹配成功"
          : "完整同步 → 关注范围索引"}
      </h2>
      <Steps
        items={[
          "发布新快照",
          miss ? "核对路径条件" : "匹配调度目录",
          miss
            ? "无需调用模型"
            : timeout
              ? "模型超时后重试 1 次"
              : "生成知识复核建议",
        ]}
        index={step}
      />
      {done && (
        <Signal good={!timeout}>
          {miss
            ? "跳过工作流。全量同步范围不受影响。"
            : timeout
              ? "重试后仍超时，后续步骤未执行。请查看执行记录并核对失败原因。"
              : "模拟完成。复核建议需人工处理，不自动批准或修改代码。"}
        </Signal>
      )}
    </>,
  );
}
