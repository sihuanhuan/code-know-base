import { useRef, useState } from "react";
import {
  Plus,
  Upload,
  Download,
  Copy,
  Pencil,
  MessagesSquare,
  Trash2,
  ArrowUpRight,
} from "lucide-react";
import type { CaseInput, TestCase, TestLinks } from "../shared/testing";
import type { TestSectionProps } from "./TestWorkspace";
import { TestEditor, TestPatchPicker } from "./TestEditor";
import {
  caseInput,
  latestCases,
  readCases,
  downloadCases,
} from "./testCaseData";
import { post } from "./api";

type Props = TestSectionProps & {
  selectedId?: string;
  select: (id: string) => void;
};
const blank = (
  snapshotId: string,
  title = "",
  links: TestLinks = {},
): CaseInput => ({
  snapshotId,
  title,
  links,
  category: "功能",
  priority: "P1",
  preconditions: "",
  tags: [],
  steps: [{ action: "", expected: "" }],
});

export default function TestCases({
  data,
  catalog,
  notify,
  reload,
  url,
  snapshotId,
  snapshots,
  todos,
  starter,
  select,
  selectedId,
  onDiscuss,
  samples,
  onOpen,
}: Props) {
  const [query, setQuery] = useState("");
  const [priority, setPriority] = useState("");
  const [category, setCategory] = useState("");
  const [draft, setDraft] = useState<CaseInput | undefined>(() =>
    starter && !starter.caseId && !selectedId
      ? {
          ...blank(snapshotId, starter.title, starter.links),
          preconditions: starter.preconditions ?? "",
          steps: starter.steps ?? [{ action: "", expected: "" }],
        }
      : undefined,
  );
  const [batch, setBatch] = useState<CaseInput[]>();
  const file = useRef<HTMLInputElement>(null);
  const latest = latestCases(data.cases);
  const filtered = latest.filter(
    (c) =>
      (!priority || c.priority === priority) &&
      (!category || c.category === category) &&
      [c.title, c.number, c.category, c.links.path, ...c.tags]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );
  const selected = data.cases.find((c) => c.id === selectedId);
  const current =
    (selected && filtered.find((c) => c.number === selected.number)) ||
    filtered[0];
  const row = current?.number === selected?.number ? selected : current;
  const label = (id: string) =>
    snapshots.find((s) => s.id === id)?.commit.slice(0, 10) ?? id.slice(0, 8);
  const links = row?.links;
  const oldRevision =
    !!row && catalog.cases.some((c) => c.previousId === row.id);
  const clear = () => {
    setQuery("");
    setPriority("");
    setCategory("");
  };
  const done = async (id: string) => {
    setDraft(undefined);
    setBatch(undefined);
    clear();
    select(id);
    await reload();
  };
  const showLink = (field: TestLinks, name: string) => (
    <button onClick={() => onOpen(field, row!.snapshotId)}>
      {name}
      <ArrowUpRight size={12} />
    </button>
  );
  return (
    <>
      <div className="qa-tools">
        <input
          type="search"
          placeholder="搜索用例、标签或路径"
          aria-label="搜索用例"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="筛选优先级"
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
        >
          <option value="">全部优先级</option>
          <option>P0</option>
          <option>P1</option>
          <option>P2</option>
        </select>
        <select
          aria-label="筛选分类"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">全部分类</option>
          {[...new Set(latest.map((c) => c.category))].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <span className="qa-total">{filtered.length} 条用例</span>
        <div className="qa-actions">
          {!!samples?.length && (
            <button className="button small" onClick={() => setBatch(samples)}>
              导入示例
            </button>
          )}
          <input
            type="file"
            ref={file}
            hidden
            accept=".json,application/json"
            aria-label="用例 JSON 文件"
            onChange={async (e) => {
              const selected = e.target.files?.[0];
              e.target.value = "";
              if (!selected) return;
              try {
                if (selected.size > 8 * 1024 * 1024)
                  throw new Error("JSON 文件超过 8 MiB");
                setBatch(readCases(await selected.text(), snapshotId));
              } catch (e) {
                notify(e);
              }
            }}
          />
          <button
            className="button small"
            onClick={() => file.current?.click()}
          >
            <Upload size={13} />
            导入 JSON
          </button>
          {[false, true].map((md) => (
            <button
              key={String(md)}
              className="button small"
              disabled={!filtered.length}
              title={`导出筛选结果（${filtered.length} 条）`}
              onClick={() => downloadCases(filtered, md)}
            >
              <Download size={13} />
              导出 {md ? "Markdown" : "JSON"}
            </button>
          ))}
          <button
            className="button small primary"
            onClick={() => setDraft(blank(snapshotId))}
          >
            <Plus size={13} />
            新建用例
          </button>
        </div>
      </div>
      {!row ? (
        <div className="qa-empty">
          {latest.length ? (
            <>
              <p>没有符合筛选条件的用例</p>
              <button className="button" onClick={clear}>
                清空筛选
              </button>
            </>
          ) : (
            "当前快照暂无测试用例"
          )}
        </div>
      ) : (
        <div className="qa-split">
          <aside className="qa-list" aria-label="测试用例">
            {filtered.map((item) => (
              <button
                key={item.id}
                aria-current={row.number === item.number}
                onClick={() => select(item.id)}
              >
                <small>
                  {item.number} · {item.priority} · {item.category}
                </small>
                <strong title={item.title}>{item.title}</strong>
              </button>
            ))}
          </aside>
          <section className="qa-detail">
            <div className="qa-actions">
              <span>
                {row.number} · {label(row.snapshotId)}
              </span>
              <select
                aria-label="用例修订"
                value={row.id}
                onChange={(e) => select(e.target.value)}
              >
                {data.cases
                  .filter((c) => c.number === row.number)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      v{c.revision}
                    </option>
                  ))}
              </select>
              <button
                className="button small"
                onClick={() =>
                  setDraft({
                    ...caseInput(row),
                    title: row.title.slice(0, 195) + " · 副本",
                  })
                }
              >
                <Copy size={13} />
                复制用例
              </button>
              <button
                className="button small"
                disabled={oldRevision}
                title={oldRevision ? "此用例已有新修订" : "修订用例"}
                onClick={() =>
                  setDraft({ ...caseInput(row), previousId: row.id })
                }
              >
                <Pencil size={13} />
                修订用例
              </button>
              {onDiscuss && (
                <button
                  className="button small"
                  onClick={() => onDiscuss(row.id)}
                >
                  <MessagesSquare size={13} />
                  讨论与修订
                </button>
              )}
            </div>
            <h3>{row.title}</h3>
            <p className="qa-muted">
              {[row.priority, row.category, ...row.tags].join(" · ")}
            </p>
            {links && (
              <div className="qa-links">
                {links.path &&
                  showLink(
                    {
                      path: links.path,
                      line: links.line,
                      endLine: links.endLine,
                    },
                    links.path + (links.line ? ":" + links.line : ""),
                  )}
                {links.symbolId &&
                  links.path &&
                  showLink(
                    {
                      path: links.path,
                      line: links.line,
                      endLine: links.endLine,
                    },
                    "关联函数",
                  )}
                {links.articleId &&
                  showLink({ articleId: links.articleId }, "关联知识")}
                {links.todoId &&
                  showLink({ todoId: links.todoId }, "关联 TODO")}
                {links.patchId &&
                  links.todoId &&
                  showLink(
                    { todoId: links.todoId, patchId: links.patchId },
                    "关联补丁",
                  )}
              </div>
            )}
            {row.preconditions && (
              <>
                <h4>前置条件</h4>
                <p>{row.preconditions}</p>
              </>
            )}
            <div className="qa-steps">
              <div>
                <strong>#</strong>
                <strong>操作步骤</strong>
                <strong>预期结果</strong>
              </div>
              {row.steps.map((step, i) => (
                <div key={i}>
                  <span>{i + 1}</span>
                  <span>{step.action}</span>
                  <span>{step.expected}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
      {batch && (
        <TestEditor
          title={`导入 ${batch.length} 条用例`}
          saveLabel="确认导入"
          onCancel={() => setBatch(undefined)}
          onSave={async () => {
            const result = await post<{ cases: TestCase[] }>(url + "/import", {
              cases: batch.map(caseInput),
            });
            await done(result.cases[0].id);
          }}
        >
          <p>将创建独立用例，保留现有记录。</p>
          {batch.map((item, i) => (
            <div key={i}>
              {i + 1}. {item.title} · {item.steps.length} 步
            </div>
          ))}
        </TestEditor>
      )}
      {draft && (
        <TestEditor
          title={draft.previousId ? "修订用例" : "新建用例"}
          saveLabel="保存用例"
          onCancel={() => setDraft(undefined)}
          onSave={async () => {
            const item = await post<TestCase>(url + "/cases", {
              ...draft,
              tags: draft.tags.map((t) => t.trim()).filter(Boolean),
            });
            await done(item.id);
          }}
        >
          <label>
            用例标题
            <input
              required
              maxLength={200}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </label>
          <div className="qa-row">
            <label>
              分类
              <input
                required
                maxLength={80}
                value={draft.category}
                onChange={(e) =>
                  setDraft({ ...draft, category: e.target.value })
                }
              />
            </label>
            <label>
              优先级
              <select
                aria-label="优先级"
                value={draft.priority}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    priority: e.target.value as CaseInput["priority"],
                  })
                }
              >
                <option>P0</option>
                <option>P1</option>
                <option>P2</option>
              </select>
            </label>
            <label>
              用例快照
              <input aria-label="用例快照" value={label(snapshotId)} readOnly />
            </label>
          </div>
          <label>
            标签
            <input
              value={draft.tags.join(",")}
              placeholder="逗号分隔"
              onChange={(e) =>
                setDraft({ ...draft, tags: e.target.value.split(/[,，]/) })
              }
            />
          </label>
          <div className="qa-row">
            <TestPatchPicker
              todos={todos}
              snapshotId={draft.snapshotId}
              todoId={draft.links.todoId}
              patchId={draft.links.patchId}
              onChange={(todoId, patchId) =>
                setDraft({
                  ...draft,
                  links: { ...draft.links, todoId, patchId },
                })
              }
            />
          </div>
          {(draft.links.path ||
            draft.links.symbolId ||
            draft.links.articleId) && (
            <div className="qa-links">
              {draft.links.path} {draft.links.symbolId && "关联函数"}{" "}
              {draft.links.articleId && "关联知识"}
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    links: {
                      todoId: draft.links.todoId,
                      patchId: draft.links.patchId,
                    },
                  })
                }
              >
                移除引用
              </button>
            </div>
          )}
          <label>
            前置条件
            <textarea
              maxLength={20000}
              value={draft.preconditions}
              onChange={(e) =>
                setDraft({ ...draft, preconditions: e.target.value })
              }
            />
          </label>
          {draft.steps.map((step, i) => (
            <div className="qa-row" key={i}>
              {(["action", "expected"] as const).map((key) => (
                <label key={key}>
                  {key === "action" ? "操作步骤" : "预期结果"} {i + 1}
                  <textarea
                    required
                    maxLength={4000}
                    value={step[key]}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        steps: draft.steps.map((s, n) =>
                          n === i ? { ...s, [key]: e.target.value } : s,
                        ),
                      })
                    }
                  />
                </label>
              ))}
              <button
                type="button"
                title="删除步骤"
                aria-label={`删除步骤 ${i + 1}`}
                disabled={draft.steps.length === 1}
                onClick={() =>
                  setDraft({
                    ...draft,
                    steps: draft.steps.filter((_, n) => n !== i),
                  })
                }
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="button small"
            disabled={draft.steps.length >= 100}
            onClick={() =>
              setDraft({
                ...draft,
                steps: [...draft.steps, { action: "", expected: "" }],
              })
            }
          >
            <Plus size={13} />
            添加步骤
          </button>
        </TestEditor>
      )}
    </>
  );
}
