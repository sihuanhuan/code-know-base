import { useState, type ReactNode } from "react";
import {
  Activity,
  ArrowDown,
  ArrowRight,
  BookOpen,
  Boxes,
  Check,
  CheckCircle2,
  Circle,
  ClipboardList,
  Code2,
  FileCode2,
  FileDiff,
  FlaskConical,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Inbox,
  Layers3,
  Link2,
  ListTodo,
  LockKeyhole,
  MessagesSquare,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  Workflow,
  type LucideIcon,
} from "lucide-react";
type Props = {
  id: string;
  step: number;
  limit: number;
  setLimit: (limit: number) => void;
  go: (step: number) => void;
};
export function Panel({
  icon: Icon,
  title,
  meta,
  children,
}: {
  icon: LucideIcon;
  title: string;
  meta?: string;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <header>
        <Icon />
        <strong>{title}</strong>
        <small>{meta}</small>
      </header>
      <div className="contents">{children}</div>
    </section>
  );
}
export function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="row">
      <small>{name}</small>
      <div>{children}</div>
    </div>
  );
}
export function Picks({
  options,
  selected,
  pick,
}: {
  options: string[];
  selected: number;
  pick: (i: number) => void;
}) {
  return (
    <div className="picks">
      {options.map((name, i) => (
        <button
          key={name}
          aria-pressed={i === selected}
          onClick={() => pick(i)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
export function Signal({
  good = false,
  children,
}: {
  good?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={good ? "signal good" : "signal"}>
      {good ? <CheckCircle2 /> : <Link2 />}
      <div>{children}</div>
    </div>
  );
}
export function Steps({ items, index }: { items: string[]; index: number }) {
  return (
    <div className="steps">
      {items.map((s, i) => (
        <div key={s} data-state={i <= index ? "ready" : "waiting"}>
          {i <= index ? <CheckCircle2 /> : <Circle />}
          {s}
        </div>
      ))}
    </div>
  );
}
const levels = [10, 20, 30];
const samples = () => [5, 34, 38, 36, 4, 24];
function run(values: number[], n: number, fixed = true) {
  let count = 0;
  return values.map((value) => {
    if (value > n) count = Math.min(4, count + 1);
    else if (fixed) count = 0;
    return { value, count, log: count === 3 && value > n };
  });
}
function Timeline({
  n,
  index,
  onSelect,
}: {
  n: number;
  index?: number;
  onSelect?: (i: number) => void;
}) {
  const rows = run(samples(), n);
  return (
    <div className="timeline">
      <div className="legend">
        <span>采样延迟 · ms</span>
        <span>阈值 {n} ms</span>
      </div>
      <div className="bars">
        <div className="threshold" style={{ bottom: (n / 46) * 100 + "%" }} />
        {rows.map((r, i) => {
          const bar = (
            <span
              className={
                "bar" + (r.value > n ? " high" : "") + (r.log ? " log" : "")
              }
              style={{ height: (r.value / 46) * 100 + "%" }}
            >
              <b>{r.value}</b>
            </span>
          );
          return onSelect ? (
            <button
              key={i}
              aria-label={"采样 " + (i + 1) + "，" + r.value + " 毫秒"}
              aria-pressed={index === i}
              onClick={() => onSelect(i)}
            >
              {bar}
            </button>
          ) : (
            <div className="sample" key={i}>
              {bar}
            </div>
          );
        })}
      </div>
      <div className="ticks">
        {rows.map((_, i) => (
          <span key={i}>#{i + 1}</span>
        ))}
      </div>
    </div>
  );
}
const path = "kernel/sched/latency.c";
function Code({
  limit,
  fix = false,
  caller = false,
  onSymbol,
}: {
  limit: number;
  fix?: boolean;
  caller?: boolean;
  onSymbol?: () => void;
}) {
  const [hover, setHover] = useState(false);
  const rows = caller
    ? [
        "static void sched_tick(unsigned ms)",
        "{",
        "    if (diagnostics_enabled)",
        "        trace_latency(ms);",
        "}",
      ]
    : [
        "void trace_latency(unsigned ms)",
        "{",
        "    if (ms <= " + limit + ") {",
        ...(fix ? ["        consecutive = 0;"] : []),
        "        return;",
        "    }",
        "    if (++consecutive == 3)",
        "        emit_log(ms);",
        "}",
      ];
  return (
    <div className="source">
      <div className="filename">
        <FileCode2 />
        {path}
      </div>
      {rows.map((line, i) => {
        const [prefix, suffix] = line.split("trace_latency");
        return (
          <div
            key={line + i}
            className={
              "line" +
              (suffix !== undefined
                ? " focus"
                : line.includes(" = 0;")
                  ? " inserted"
                  : "")
            }
          >
            <small>{(caller ? 62 : 23) + i}</small>
            <code>
              {prefix}
              {suffix !== undefined && (
                <>
                  {onSymbol ? (
                    <button
                      onFocus={() => setHover(true)}
                      onBlur={() => setHover(false)}
                      onMouseEnter={() => setHover(true)}
                      onMouseLeave={() => setHover(false)}
                      onClick={onSymbol}
                    >
                      trace_latency
                    </button>
                  ) : (
                    <b>trace_latency</b>
                  )}
                  {suffix}
                </>
              )}
            </code>
          </div>
        );
      })}
      <div className="explain">
        <Sparkles />
        {hover
          ? "trace_latency 检查延迟并更新计数。当前实现遗漏了正常采样时的清零操作。"
          : caller
            ? "sched_tick · 仅在开启诊断时调用"
            : "trace_latency · 统计超限事件"}
      </div>
    </div>
  );
}
function Lookup({ step, go, limit }: Props) {
  const [text, search] = useState("延迟"),
    [kind, filter] = useState(0),
    [hit, pick] = useState(-1);
  const rows = [
    ["知识", "调度延迟诊断机制", "连续超限计数与复位 · v1"],
    ["函数", "trace_latency", "延迟采样 · latency.c:23"],
    ["需求", "调度延迟诊断", "REQ-042 · v2"],
    ["对话", "连续延迟的记录规则", "连续三次超限时记录一次"],
  ];
  return (
    <>
      <Panel icon={Search} title="全局搜索" meta="当前快照">
        <input
          type="search"
          aria-label="搜索示例"
          value={text}
          onChange={(e) => {
            search(e.target.value);
            pick(-1);
            go(0);
          }}
        />
        <Picks
          options={["全部", ...rows.map((r) => r[0])]}
          selected={kind}
          pick={filter}
        />
        <div className="hits">
          {rows.map(
            ([k, title, subtitle], i) =>
              (!kind || kind === i + 1) &&
              [k, title, subtitle]
                .join(" ")
                .toLowerCase()
                .includes(text.trim().toLowerCase()) && (
                <button
                  key={k}
                  aria-pressed={
                    step === 2 ? i === 1 : step === 1 ? i === 0 : hit === i
                  }
                  onClick={() => {
                    pick(i);
                    go(i === 0 ? 1 : i === 1 ? 2 : 0);
                  }}
                >
                  <em>{k}</em>
                  <div>
                    {title}
                    <small>{subtitle}</small>
                  </div>
                  <ArrowRight />
                </button>
              ),
          )}
          <span>没有匹配的示例，可搜索「延迟」或「trace_latency」。</span>
        </div>
      </Panel>
      <Panel
        icon={step === 2 ? Code2 : BookOpen}
        title={step === 2 ? "源码预览" : "结果预览"}
        meta="基线 a8e43bc"
      >
        {!step && hit === -1 ? (
          <>
            <h2>搜索「{text}」</h2>
            <p>同一快照的知识、函数、需求和对话可以互相印证。</p>
            <button className="jump" onClick={() => go(1)}>
              <BookOpen />
              调度延迟诊断机制 · 知识
              <ArrowRight />
            </button>
          </>
        ) : step === 2 ? (
          <Code limit={limit} />
        ) : (
          <>
            <h2>{rows[step ? 0 : hit][1]}</h2>
            <p>
              {!step && hit === 2
                ? "需求明确默认关闭诊断，不修改调度策略。"
                : !step && hit === 3
                  ? "用户要求按连续次数触发，恢复正常后重新计数。"
                  : "连续三次超过 " +
                    limit +
                    " ms 后记录一次。关联证据固定在原始版本。"}
            </p>
            <button className="jump" onClick={() => go(2)}>
              <FileCode2 />
              {path} · L23
              <ArrowRight />
            </button>
            <Signal>关联内容 · 1 条需求、1 个函数、1 篇知识</Signal>
          </>
        )}
      </Panel>
    </>
  );
}
export function Scene(props: Props) {
  const { id, step, limit: n, go, setLimit } = props;
  const [choice, pick] = useState(0);
  const v = step === 2,
    active = step > 0;
  const goal = "记录超过 " + n + " ms 的调度延迟";
  const rule = "连续 3 次超限只记录一次，恢复正常后重新计数。";
  if (id === "chat")
    return (
      <>
        <Panel icon={MessagesSquare} title="全局会话" meta="示例对话">
          <div className="prompt">
            <div className="person">你</div>
            <p>帮我增加调度延迟诊断。{goal}，默认关闭，别改调度策略。</p>
          </div>
          {!active && (
            <Row name="试选诊断阈值">
              <Picks
                options={levels.map((l) => l + " ms")}
                selected={levels.indexOf(n)}
                pick={(i) => setLimit(levels[i])}
              />
            </Row>
          )}
          {active ? (
            <div className="answer">
              <strong>
                <Sparkles />
                知识助手
              </strong>
              <p>已整理需求。连续多次超过阈值时，每次记录，还是合并为一条？</p>
              <Signal good={v}>
                {v
                  ? "原讨论已绑定 REQ-042，可随时续聊。"
                  : "待澄清 · 连续超限的记录规则"}
              </Signal>
            </div>
          ) : (
            <div className="micro">
              <GitCommitHorizontal />
              快照 a8e43bc <span>·</span> 自动识别意图
            </div>
          )}
        </Panel>
        <Panel
          icon={active ? ClipboardList : Activity}
          title={v ? "研发工作台" : active ? "需求提案" : "延迟采样"}
          meta={v ? "REQ-042 · v1" : active ? "等待采纳" : "示例数据"}
        >
          {active ? (
            <>
              <h2>调度延迟诊断</h2>
              <Row name="目标">{goal}</Row>
              <Row name="验收标准">默认关闭，关闭时不输出诊断日志。</Row>
              <Row name="约束">
                <span className="pair">
                  <LockKeyhole />
                  保持调度策略不变
                </span>
              </Row>
              <Signal good={v}>
                {v ? "已保存 · 等待规划" : "建议修改范围尚未授权"}
              </Signal>
            </>
          ) : (
            <>
              <Timeline n={n} />
              <Signal>
                6 次采样中有 {samples().filter((value) => value > n).length}{" "}
                次超限。需要决定连续超限时的日志策略。
              </Signal>
            </>
          )}
        </Panel>
      </>
    );
  if (id === "development")
    return (
      <>
        <Panel
          icon={GitPullRequest}
          title="研发工作台"
          meta={"REQ-042 · " + (v ? "v2" : "v1")}
        >
          <h2>调度延迟诊断</h2>
          <Row name="目标">{goal}</Row>
          <Row name="已锁定的决策">
            <span className="pair">
              <LockKeyhole />
              不影响原有调度策略
            </span>
          </Row>
          <Row name="验收标准">
            01　默认关闭。{v && <div className="inserted">02　{rule}</div>}
          </Row>
        </Panel>
        <Panel icon={MessagesSquare} title="关联讨论" meta="原会话">
          <div className="prompt">
            <strong>你</strong>
            <p>{rule}</p>
          </div>
          {active ? (
            <>
              <div className="added">＋ {rule}</div>
              <Signal good={v}>
                {v
                  ? "已采纳 · 原决策保持锁定"
                  : "仅追加验收标准，目标与约束保持原样"}
              </Signal>
            </>
          ) : (
            <button className="jump" onClick={() => go(1)}>
              <MessagesSquare />
              从已保存的需求继续讨论
              <ArrowRight />
            </button>
          )}
        </Panel>
      </>
    );
  if (id === "search") return <Lookup {...props} />;
  if (id === "code")
    return (
      <>
        <Panel icon={Code2} title="代码浏览" meta="示例 C 代码">
          <Code
            limit={n}
            caller={v}
            onSymbol={() => {
              pick(1);
              go(1);
            }}
          />
        </Panel>
        <Panel icon={GitBranch} title="关联与调用" meta="静态候选">
          {!active ? (
            <>
              <h2>trace_latency()</h2>
              <p>诊断开关开启后，函数接收延迟值并维护连续超限计数。</p>
              <button className="jump" onClick={() => go(1)}>
                <GitBranch />1 个调用者 · 1 个被调用函数
                <ArrowRight />
              </button>
            </>
          ) : (
            <div className="chain">
              {["sched_tick", "trace_latency", "emit_log"].map((f, i) => (
                <div key={f}>
                  {i > 0 && <ArrowDown />}
                  <button
                    aria-pressed={i === (v ? 0 : choice === 2 ? 2 : 1)}
                    onClick={() => {
                      pick(i);
                      go(i === 0 ? 2 : 1);
                    }}
                  >
                    <Code2 />
                    {f}()<small>{["调用者", "当前函数", "被调用"][i]}</small>
                  </button>
                </div>
              ))}
            </div>
          )}
          <Signal>
            {v
              ? "sched_tick 在开启诊断时调用 trace_latency。"
              : choice === 2
                ? "emit_log 接收本次超限时长并记录事件。"
                : active
                  ? "向上追踪调用者，向下查看被调用函数。"
                  : "函数名可查看讲解，候选关系仍需结合源码确认。"}
          </Signal>
        </Panel>
      </>
    );
  if (id === "knowledge") {
    const i = v ? 4 : active ? 3 : choice;
    const result = run(samples(), n)[i];
    return (
      <>
        <Panel
          icon={BookOpen}
          title="知识库 · 连续超限规则"
          meta="文章内交互示意"
        >
          <Timeline
            n={n}
            index={i}
            onSelect={(j) => {
              pick(j);
              go(j === 3 ? 1 : j === 4 ? 2 : 0);
            }}
          />
          <p>超过 {n} ms 才计数，等于阈值视为正常。</p>
        </Panel>
        <Panel
          icon={Layers3}
          title="状态演示"
          meta={"采样 " + (i + 1) + " / 6"}
        >
          <div className="reading">
            <b>{result.value}</b> ms <ArrowRight />
            <span>{result.value > n ? "超限" : "正常"}</span>
          </div>
          <div className="counter">
            {[1, 2, 3].map((k) => (
              <span key={k} className={result.count >= k ? "filled" : ""}>
                {k}
              </span>
            ))}
          </div>
          <Row name="连续超限">{result.count} / 3</Row>
          <Signal good={result.log}>
            {result.log
              ? "达到触发条件，输出一次日志。"
              : result.count
                ? "计数增加，暂不记录日志。"
                : "正常采样，计数归零。"}
          </Signal>
        </Panel>
      </>
    );
  }
  return <Later {...props} />;
}

function Later({ id, step, limit: n, go }: Props) {
  const [choice, pick] = useState(0);
  const v = step === 2,
    active = step > 0;
  const diff = (
    <div className="diff">
      <div className="filename">
        <FileDiff />
        {path}
      </div>
      <pre>
        {"  if (ms <= " + n + ") {\n"}
        <b className="inserted">{"+     consecutive = 0;\n"}</b>
        {"      return;\n  }"}
      </pre>
    </div>
  );
  const inputs = [
    [n + 2, n + 1, n - 2, n + 4],
    [n + 5, n + 4, n + 1],
    [n + 1, n + 2, n, n + 3],
  ];
  if (id === "todo")
    return (
      <>
        <Panel
          icon={ListTodo}
          title="TODO 工作台"
          meta={active ? "处理中" : "待确认候选"}
        >
          <h2>正常采样没有清除超限计数</h2>
          <Row name="来源">代码审查 · {path} L25</Row>
          <Row name="复现输入">{inputs[0].join(" → ")} ms</Row>
          <Row name="实际行为">第四次采样误报，超限次数跨过了正常值。</Row>
          <Signal good={active}>
            {active ? "TODO-18 · 已纳入待办" : "候选问题尚未确认"}
          </Signal>
        </Panel>
        <Panel
          icon={v ? FileDiff : MessagesSquare}
          title={v ? "补丁建议 · v1" : "问题讨论"}
          meta="TODO-18"
        >
          {v ? (
            diff
          ) : active ? (
            <div className="prompt">
              请只修改采样计数逻辑，保持日志格式不变。补充正常值和等于阈值的边界用例。
            </div>
          ) : (
            <Code limit={n} />
          )}
          {active && (
            <Signal>
              {v
                ? "基线 a8e43bc · 等待检查和验证"
                : "关联材料包括问题描述、源码位置和当前快照。"}
            </Signal>
          )}
        </Panel>
      </>
    );
  if (id === "patch")
    return (
      <>
        <Panel icon={GitPullRequest} title="隔离开发" meta="受控示例">
          <h2>修复连续计数的复位条件</h2>
          <Row name="允许修改">{path}</Row>
          <Row name="验证方法">
            比较相同输入下的日志次数，检查等于阈值时的行为。
          </Row>
          <Steps
            items={[
              "评审计划",
              "检查补丁上下文",
              "应用到独立副本",
              "提交与编译",
            ]}
            index={v ? 2 : active ? 0 : -1}
          />
        </Panel>
        <Panel
          icon={ShieldCheck}
          title="变更预览"
          meta={v ? "已隔离暂存" : "尚未应用"}
        >
          {v ? <Code limit={n} fix /> : diff}
          <Signal good={v}>
            {v
              ? "副本 +1 行 · 原始工程 0 行变更"
              : "一个已有文件 · 无新增文件和权限变更"}
          </Signal>
        </Panel>
      </>
    );
  if (id === "test") {
    const reports = inputs.map((list, i) => {
      const result = run(list, n, v),
        expected = i === 1 ? 1 : 0,
        logs = result.filter((r) => r.log).length;
      return { result, logs, expected, pass: logs === expected };
    });
    const current = reports[choice];
    return (
      <>
        <Panel
          icon={FlaskConical}
          title="回归用例"
          meta={active ? (v ? "修复版" : "基线") : "待执行"}
        >
          <div className="cases">
            {["中间恢复正常", "连续三次超限", "等于阈值"].map((title, i) => (
              <button
                key={title}
                aria-pressed={choice === i}
                onClick={() => pick(i)}
              >
                <small>TC-0{i + 1}</small>
                <strong>{title}</strong>
                <em
                  className={active ? (reports[i].pass ? "pass" : "fail") : ""}
                >
                  {active ? (reports[i].pass ? "通过" : "失败") : "等待"}
                </em>
              </button>
            ))}
          </div>
          <Signal good={v}>
            {active
              ? "模拟结果 · " +
                reports.filter((r) => r.pass).length +
                " / 3 通过"
              : "选择用例，核对采样序列和预期结果。"}
          </Signal>
        </Panel>
        <Panel icon={Activity} title="计数过程" meta="本地模拟">
          <table>
            <thead>
              <tr>
                <th>采样</th>
                <th>延迟</th>
                <th>连续计数</th>
                <th>日志</th>
              </tr>
            </thead>
            <tbody>
              {current.result.map((r, i) => (
                <tr key={i}>
                  <td>#{i + 1}</td>
                  <td>{r.value} ms</td>
                  <td>{active ? r.count : "·"}</td>
                  <td>{active ? (r.log ? "记录" : "无") : "·"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Row name="日志数">
            预期 {current.expected} 次
            {active && "　实际 " + current.logs + " 次"}
          </Row>
        </Panel>
      </>
    );
  }
  if (id === "archive")
    return (
      <>
        <Panel icon={MessagesSquare} title="选中消息" meta="知识沉淀">
          <div className="prompt">
            <CheckCircle2 /> 连续三次超限才记录，恢复正常后重新计数。
          </div>
          <div className="answer">
            <strong>
              <Sparkles />
              知识助手
            </strong>
            <p>等于 {n} ms 也要清零。修复样例中，三条边界用例均符合预期。</p>
          </div>
          <Signal>匹配到已有文章 · 调度延迟诊断机制</Signal>
        </Panel>
        <Panel
          icon={BookOpen}
          title={v ? "文章修订" : active ? "合并稿" : "原文"}
          meta={v ? "v2" : "v1"}
        >
          <h2>调度延迟诊断机制</h2>
          <p>采样延迟超过 {n} ms 时累加计数，连续超限三次写入一条诊断日志。</p>
          {active && (
            <div className="added">
              ＋ 延迟小于或等于 {n} ms 时清零。合并时需核对等于阈值的边界用例。
            </div>
          )}
          <Row name="来源">
            {active ? "关联对话 · TC-03 · latency.c" : "latency.c"}
          </Row>
          {v && <Signal good>已保存 v2 · 保留原文与讨论来源</Signal>}
        </Panel>
      </>
    );
  if (id === "workflow")
    return (
      <>
        <Panel icon={Workflow} title="工作流" meta="未启用">
          <h2>调度变更复核</h2>
          <Picks
            options={["每天 09:00", "新快照", "手动"]}
            selected={choice}
            pick={(i) => {
              pick(i);
              go(0);
            }}
          />
          <Row name="步骤 01">提取 kernel/sched 下的索引差异。</Row>
          <Row name="步骤 02">核对变化影响的知识与待办，列出待复核内容。</Row>
        </Panel>
        <Panel
          icon={Activity}
          title={v ? "任务记录" : "材料预览"}
          meta={["上海时间", "新版本触发", "按需执行"][choice]}
        >
          {v ? (
            <Steps
              items={[
                "锁定示例快照 b4d12ca",
                "读取 1 份源码差异",
                "识别 1 篇关联知识",
                "生成复核建议",
              ]}
              index={3}
            />
          ) : active ? (
            <>
              <Row name="源码">{path} · 1 处变化</Row>
              <Row name="知识">调度延迟诊断机制 · v2</Row>
              <Row name="未提供">未索引文件、设备运行日志</Row>
            </>
          ) : (
            <div className="chain">
              {["读取变更", "匹配知识", "提交复核建议"].map((item, i) => (
                <div key={item}>
                  {i > 0 && <ArrowDown />}
                  <strong>{item}</strong>
                </div>
              ))}
            </div>
          )}
          <Signal good={v}>
            {v
              ? "结果收件箱 · 1 个关注项需要复核"
              : "此工作流仅分析工程，不能覆盖正式知识。"}
          </Signal>
        </Panel>
      </>
    );
  if (id === "inbox")
    return (
      <>
        <Panel icon={Inbox} title="结果收件箱" meta="关注项">
          <h2>阈值比较条件有变化</h2>
          <Row name="关注函数">trace_latency()</Row>
          <Row name="关联文章">调度延迟诊断机制 · v2</Row>
          <Row name="受影响用例">TC-03　等于阈值</Row>
          <Signal good={v}>
            {v ? "已标记待验证 · 原结论保留" : "待处理 · 复核判断条件"}
          </Signal>
        </Panel>
        <Panel
          icon={FileDiff}
          title={active ? "证据对比" : "当前结论"}
          meta="a8e43bc → b4d12ca"
        >
          {active ? (
            <div className="diff">
              <div className="filename">
                <FileCode2 />
                {path}
              </div>
              <pre>
                <b className="removed">{"− if (ms <= " + n + ") {\n"}</b>
                <b className="inserted">{"+ if (ms < " + n + ") {"}</b>
              </pre>
            </div>
          ) : (
            <p>当前文章认为等于 {n} ms 时需要清零。</p>
          )}
          <div className="notice">
            <TriangleAlert />
            {active
              ? "新条件不再包含等于阈值的情形，需要确认这是预期变化还是回归。"
              : "源码版本前进后需要核对原始证据。"}
          </div>
          {v && <Row name="后续动作">发起修订讨论，补充边界验证。</Row>}
        </Panel>
      </>
    );
  const scopes = [
    "kernel / sched",
    "系统服务 / metrics",
    "vendor / display",
    "build / tools",
  ];
  const count = choice + 1;
  return (
    <>
      <Panel icon={Settings2} title="Repo 工程" meta="接入示例">
        <Picks
          options={["仅调度", "调度与监测"]}
          selected={choice}
          pick={(i) => {
            pick(i);
            go(0);
          }}
        />
        <table>
          <thead>
            <tr>
              <th>子仓 / 目录</th>
              <th>同步</th>
              <th>分析</th>
            </tr>
          </thead>
          <tbody>
            {scopes.map((s, i) => (
              <tr key={s}>
                <td>{s}</td>
                <td>全量</td>
                <td className={i < count ? "pass" : ""}>
                  {i < count ? "关注" : "跳过"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <Panel icon={Boxes} title="接入检查" meta="示例状态">
        {v ? (
          <Steps
            items={[
              "已同步 · 4 个子仓",
              "已索引 · " + count + " 个关注目录",
              "可语义导航 · 待配置",
              "已形成知识 · 待分析",
            ]}
            index={1}
          />
        ) : (
          <>
            <h2>{active ? "完整工程与关注范围" : "准备接入"}</h2>
            <div className="scopeMap">
              {scopes.map((s, i) => (
                <div key={s} className={active && i < count ? "on" : ""}>
                  <Boxes />
                  {s}
                </div>
              ))}
            </div>
          </>
        )}
        <Signal>
          {v
            ? "下一步 · 导入编译数据库并验证 clangd 导航。"
            : active
              ? "保留 4 个子仓的编译依赖，分析 " + count + " 个关注目录。"
              : "完整同步与定向分析分别配置。"}
        </Signal>
      </Panel>
    </>
  );
}
