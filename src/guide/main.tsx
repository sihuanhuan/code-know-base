import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Compass,
  FlaskConical,
  GitBranch,
  GitPullRequest,
  Inbox,
  ListTodo,
  MessagesSquare,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Workflow,
} from "lucide-react";
import { Scene } from "./Scenes";
import { V2Scene, v2Chapters } from "./V2Scene";
import "./guide.css";
const classic = [
  {
    id: "chat",
    icon: MessagesSquare,
    label: "对话建需求",
    title: "从一句话开始排查延迟",
    page: "知识问答",
    url: "chat",
    actions: ["发送并整理", "加入研发工作台"],
    steps: [
      "选一个延迟阈值，发送这条需求。",
      "核对提案中的目标和验收标准，再决定是否采纳。",
      "需求已关联原会话。正式项目中也可以多选历史消息，自动提炼需求并核对验收条件。",
    ],
  },
  {
    id: "development",
    icon: GitPullRequest,
    label: "评审与续聊",
    title: "让模型补充规则，保留人工决策",
    page: "研发工作台",
    url: "development",
    actions: ["继续讨论", "采纳验收标准"],
    steps: [
      "需求里还缺少连续超限时的处理方式，回到关联讨论补充。",
      "比较修改前后的验收规则。锁定的约束会保留。",
      "需求更新到 v2。原计划和旧授权需要重新确认，历史内容仍可恢复。",
    ],
  },
  {
    id: "search",
    icon: Search,
    label: "分类搜索",
    title: "找到同一问题的代码与讨论",
    page: "搜索",
    url: "search",
    actions: ["查看知识结果", "定位源码"],
    steps: [
      "在搜索框中试试函数名或中文关键词，也可以按分类筛选。",
      "文章的证据固定在原快照。打开链接，查看对应源码。",
      "定位到函数定义。真实项目中可以继续搜索目录、文件或其他快照。",
    ],
  },
  {
    id: "code",
    icon: Code2,
    label: "代码与调用",
    title: "从函数定义追踪调用关系",
    page: "代码浏览",
    url: "code",
    actions: ["查看调用关系", "跳到调用者"],
    steps: [
      "悬停或选中函数名查看讲解，再观察调用方向。",
      "沿着箭头反向追踪，找到哪个函数传入了延迟值。",
      "已定位到调用位置。正式项目中还可用跳转栈返回、加书签、批注或查看 Blame。",
    ],
  },
  {
    id: "knowledge",
    icon: BookOpen,
    label: "交互知识",
    title: "逐次观察延迟计数如何变化",
    page: "知识库",
    url: "knowledge",
    actions: ["定位首次触发", "查看复位条件"],
    steps: [
      "点选采样柱，观察连续超限的次数。虚线对应需求里的阈值。",
      "第三次连续超限才记录。继续查看下一次正常采样。",
      "恢复正常后重新计数。文章中的状态演示可以逐步播放，也能跳回源码证据。",
    ],
  },
  {
    id: "todo",
    icon: ListTodo,
    label: "问题与 TODO",
    title: "把审查发现变成可跟踪的问题",
    page: "TODO",
    url: "todos",
    actions: ["确认加入待办", "生成补丁建议"],
    steps: [
      "检查候选问题的条件和证据。确认后才进入正式待办。",
      "在 TODO 对话里提出修改范围和预期结果。",
      "补丁保留了独立版本。还可以继续讨论实现，按原基线生成下一版。",
    ],
  },
  {
    id: "patch",
    icon: GitBranch,
    label: "隔离开发",
    title: "在独立副本中核对修复方案",
    page: "研发工作台",
    url: "development",
    actions: ["评审开发计划", "校验并隔离暂存"],
    steps: [
      "选定修改文件，检查计划和待澄清问题。",
      "核对将要应用的补丁。正式操作需要明确批准或导入 diff。",
      "副本已更新，原仓库保持不变。实际提交、编译和烧录由可信脚本逐步授权。",
    ],
  },
  {
    id: "test",
    icon: FlaskConical,
    label: "测试验证",
    title: "用边界用例验证修复效果",
    page: "测试验证",
    url: "testing",
    actions: ["运行基线样例", "对照修复结果"],
    steps: [
      "查看输入和预期，重点关注超限之间夹着正常值的情况。",
      "基线有一项失败。对同一批输入查看修复后的判定。",
      "这里展示的是模拟结果。正式验证要绑定用例、快照和补丁，再记录实测证据或导入 JUnit XML。",
    ],
  },
  {
    id: "archive",
    icon: Sparkles,
    label: "沉淀知识",
    title: "把讨论合并进已有文章",
    page: "知识问答",
    url: "chat",
    actions: ["生成合并稿", "采纳示例修订"],
    steps: [
      "选取与问题相关的讨论，匹配同一快照的文章。",
      "核对旧结论、补充条件和代码证据。正式保存前可以编辑合并稿。",
      "新修订保留来源和历史，可以在知识库中查看关联文章与证据。",
    ],
  },
  {
    id: "workflow",
    icon: Workflow,
    label: "工作流与任务",
    title: "每天检查关注目录的变化",
    page: "自动化",
    url: "automation",
    actions: ["预览材料", "查看模拟执行"],
    steps: [
      "选择触发规则，核对只读工作流中的两个步骤。",
      "预览列出准备提交的材料和缺失信息，不调用模型。",
      "任务记录提供步骤、日志和失败原因。由对话生成的流程默认停用，需在「自动化」中启用。",
    ],
  },
  {
    id: "inbox",
    icon: Inbox,
    label: "收件箱与复核",
    title: "找出本次更新影响了哪些结论",
    page: "收件箱",
    url: "inbox",
    actions: ["对比关联证据", "标记待验证"],
    steps: [
      "收件箱聚合关注项变化、任务失败与待审稿。查看一条代码变更。",
      "比较两版源码。函数条件变了，哪些验收标准受影响？",
      "旧结论已保留。可以从知识复核发起讨论，再决定是否更新文章或用例。",
    ],
  },
  {
    id: "setup",
    icon: Boxes,
    label: "项目接入",
    title: "把这套流程用到自己的工程",
    page: "项目与设置",
    url: "settings",
    actions: ["预览同步范围", "检查接入状态"],
    steps: [
      "选择关注的子仓和目录。这里仅展示接入流程。",
      "Repo 同步完整工程供构建，索引和分析仅覆盖选中的范围。",
      "同步、索引、语义导航和形成知识各自有独立状态。接入真实工程前，请先核对目录与同步配置。",
    ],
  },
];
const classicEntries = [
  "顶栏「提问」 → 输入需求 → 加入研发工作台",
  "研发工作台 → 选择需求 → 继续讨论",
  "顶栏「搜索知识与代码」 → 分类结果",
  "代码浏览 → 选择函数 → 调用关系",
  "知识库 → 新建个人笔记 → 状态演示 / 对比图",
  "TODO → 候选 → 加入待办",
  "研发工作台 → 开发计划 → 导入统一 diff",
  "测试验证 → 用例 → 计划 → 执行 → 报告",
  "知识问答 → 整理对话 → 知识库 → 生成知识合并稿",
  "自动化 → 工作流 → 预览材料",
  "收件箱 → 关注项 → 知识复核",
  "项目与设置 → 接入项目 → 知识分析范围",
];
const fromHash = () => {
  const v2 = v2Chapters.some((c) => "#" + c.id === location.hash);
  const index = Math.max(
    0,
    (v2 ? v2Chapters : classic).findIndex((c) => "#" + c.id === location.hash),
  );
  return { v2, index };
};
const pad = (n: number) => String(n).padStart(2, "0");
const isOnline = /^https?:$/.test(location.protocol);
const query = new URLSearchParams();
for (const key of ["repo", "snapshot"]) {
  const value = new URLSearchParams(location.search).get(key);
  if (value) query.set(key, value);
}

function Guide() {
  const [{ v2, index }, select] = useState(fromHash);
  const chapters = v2 ? v2Chapters : classic;
  const names = v2
    ? ["理解与对话", "评审与维护"]
    : ["从想法到需求", "理解工程", "修改与验证", "沉淀与维护"];
  const starts = v2 ? [0, 3] : [0, 2, 5, 8];
  const entryPoint = v2 ? v2Chapters[index].entry : classicEntries[index];
  const values = chapters.map(() => 0);
  const [coreProgress, recordCore] = useState(() => classic.map(() => 0));
  const [v2Progress, recordV2] = useState(() => v2Chapters.map(() => 0));
  const [progress, record] = v2
    ? ([v2Progress, recordV2] as const)
    : ([coreProgress, recordCore] as const);
  const CurrentScene = v2 ? V2Scene : Scene;
  const [playing, play] = useState(false),
    [speed, setSpeed] = useState(1);
  const [limit, updateLimit] = useState(20);
  const [run, reset] = useState(0);
  const step = progress[index],
    chapter = chapters[index];
  const done = progress.filter((v) => v === 2).length;
  const show = (n: number, newMode = v2) => {
    select({ v2: newMode, index: n });
    try {
      history.replaceState(
        null,
        "",
        "#" + (newMode ? v2Chapters : classic)[n].id,
      );
    } catch {}
  };
  const change = (s: number) =>
    record((old) => old.map((v, i) => (i === index ? s : v)));
  const visit = (n: number) => {
    play(false);
    show(n);
  };
  const advance = () => {
    if (step < 2) change(step + 1);
    else if (index + 1 < chapters.length) show(index + 1);
    else {
      play(false);
      record(values);
      show(0);
      reset((v) => v + 1);
    }
  };
  useEffect(() => {
    const onHash = () => {
      play(false);
      select(fromHash());
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (!playing) return;
    if (step === 2 && index === chapters.length - 1) {
      play(false);
      return;
    }
    const timer = setTimeout(advance, (step === 2 ? 4200 : 5200) / speed);
    return () => clearTimeout(timer);
  }, [v2, index, step, playing, speed]);
  const label =
    step === 2
      ? index === chapters.length - 1
        ? "从头体验"
        : "下一章"
      : chapter.actions[step];
  return (
    <div className="tour">
      <header className="top">
        <div className="brand">
          <Boxes size={23} />
          <b>
            codebase<span>.</span>
          </b>
        </div>
        <strong className="pair">
          <Compass size={17} />
          功能导览
        </strong>
        <span className="divider" />
        <span className="muted pair">
          <ShieldCheck size={15} />
          独立示例 · 不写入工程
        </span>
        <div className="space" />
        <select
          aria-label="播放速度"
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
        >
          {[1, 1.5, 2].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        <button
          className="play"
          onClick={() => {
            if (!playing && index === chapters.length - 1 && step === 2) {
              record(values);
              show(0);
              reset((v) => v + 1);
            }
            play(!playing);
          }}
        >
          {playing ? <Pause /> : <Play />}
          {playing ? "暂停演示" : "连续播放"}
        </button>
      </header>
      <aside className="rail">
        <div className="guide-mode" role="group" aria-label="选择导览路线">
          <button
            aria-pressed={!v2}
            onClick={() => {
              play(false);
              if (v2) show(0, false);
            }}
          >
            基础流程
          </button>
          <button
            aria-pressed={v2}
            onClick={() => {
              play(false);
              if (!v2) show(0, true);
            }}
          >
            V2 工程协作
          </button>
        </div>
        <div className="summary">
          <span>体验进度</span>
          <b>
            {done} / {chapters.length}
          </b>
        </div>
        <progress aria-label="体验进度" max={chapters.length} value={done} />
        <nav aria-label="导览章节">
          {chapters.map((c, i) => (
            <section key={c.id}>
              {starts.includes(i) && <h3>{names[starts.indexOf(i)]}</h3>}
              <button
                aria-current={i === index ? "step" : undefined}
                onClick={() => visit(i)}
              >
                <c.icon />
                {c.label}
                <span>
                  {progress[i] === 2 ? (
                    <Check size={15} aria-label="已完成" />
                  ) : (
                    pad(i + 1)
                  )}
                </span>
              </button>
            </section>
          ))}
        </nav>
      </aside>
      <main>
        <div className="pageTitle">
          <div className="chapterNo">{pad(index + 1)}</div>
          <div>
            <div className="crumb">
              调度延迟诊断
              <ChevronRight size={13} />
              {chapter.label}
            </div>
            <h1>{chapter.title}</h1>
          </div>
          <div className="space" />
          {isOnline && (
            <a
              href={"/" + chapter.url + (query.size ? "?" + query : "")}
              target="_blank"
              rel="noopener noreferrer"
            >
              打开{chapter.page}
              <ArrowUpRight />
            </a>
          )}
        </div>
        <div
          className="example"
          onClickCapture={() => play(false)}
          onInput={() => play(false)}
        >
          <CurrentScene
            key={chapter.id + "-" + run}
            id={chapter.id}
            limit={limit}
            setLimit={(n) => {
              updateLimit(n);
              record(values);
            }}
            step={step}
            go={change}
          />
        </div>
        <div className="coach">
          <span className={"cue" + (step === 2 ? " ready" : "")}>
            {step === 2 ? <Check /> : <Activity />}
            {step === 2 ? "结果" : "操作 " + (step + 1) + " / 2"}
          </span>
          <div className="advice" role="status">
            {chapter.steps[step]}
            <small>网站入口　{entryPoint}</small>
          </div>
          <button
            disabled={step === 0}
            title="重演本章"
            aria-label="重演本章"
            onClick={() => {
              play(false);
              change(0);
              reset((v) => v + 1);
            }}
          >
            <RotateCcw />
          </button>
          <button
            className="action"
            onClick={() => {
              play(false);
              advance();
            }}
          >
            {label}
            <ArrowRight />
          </button>
        </div>
        <footer>
          <button disabled={!index} onClick={() => visit(index - 1)}>
            <ChevronLeft />
            上一章
          </button>
          <div className="track">
            {chapters.map((c, i) => (
              <button
                key={c.id}
                title={c.label}
                aria-label={"转到" + c.label}
                data-status={
                  index === i ? "current" : progress[i] === 2 ? "done" : "idle"
                }
                onClick={() => visit(i)}
              />
            ))}
          </div>
          <button
            disabled={index === chapters.length - 1}
            onClick={() => visit(index + 1)}
          >
            跳到下一章
            <ChevronRight />
          </button>
        </footer>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Guide />);
