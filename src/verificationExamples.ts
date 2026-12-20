import type { CaseInput } from "../shared/testing";
import type { CodeSymbol } from "../server/types";

const examples = [
  [
    "IOPMrootDomain.cpp",
    "setThermalState",
    "温控状态变更通知",
    "在受控环境发送合法的状态变更事件，记录通知顺序与最终状态。",
    "最终状态与输入一致；通知记录能对应到本次变更，无异常退出。",
  ],
  [
    "IOPMrootDomain.cpp",
    "setThermalState",
    "重复温控事件的一致性",
    "连续发送两次相同的合法状态事件，记录两次处理后的状态和通知次数。",
    "两次处理后状态一致，无状态回退或异常；保留通知记录。",
  ],
  [
    "sched_prim.c",
    "thread_select",
    "线程阻塞后的调度切换",
    "记录两个可运行线程的标识，使当前线程阻塞并采集下一次调度轨迹。",
    "阻塞期间未重新选中该阻塞线程，调度轨迹中存在其他可运行线程。",
  ],
  [
    "sched_clutch.c",
    "sched_clutch_choose_thread",
    "Clutch 调度候选选择",
    "在启用 Clutch 的测试构建中记录候选队列和下一次线程选择结果。",
    "被选中的线程处于可运行状态，属于对应处理器允许的候选集合。",
  ],
];
export function verificationExamples(
  snapshotId: string,
  symbols: CodeSymbol[],
): CaseInput[] {
  return examples.flatMap<CaseInput>(
    ([file, name, title, action, expected]) => {
      const s = symbols.find(
        (s) => s.name === name && s.path.endsWith("/" + file),
      );
      return s
        ? [
            {
              snapshotId,
              title,
              priority: "P1",
              category: "回归",
              tags: ["XNU", "示例"],
              preconditions:
                "具备与本快照匹配的测试构建、隔离测试环境和可观测的事件轨迹。缺少条件时记录为阻塞。",
              links: { symbolId: s.id, path: s.path, line: s.line },
              steps: [{ action, expected }],
            },
          ]
        : [];
    },
  );
}
