import type { CaseInput, TestCase } from "../shared/testing";

export function latestCases(rows: TestCase[]) {
  const current = new Map<string, TestCase>();
  for (const row of rows) {
    if ((current.get(row.number)?.revision ?? 0) < row.revision)
      current.set(row.number, row);
  }
  return [...current.values()];
}

export const caseInput = ({
  snapshotId,
  title,
  category,
  priority,
  preconditions = "",
  steps,
  links = {},
  tags = [],
}: CaseInput): CaseInput => ({
  snapshotId,
  title,
  category,
  priority,
  preconditions,
  steps,
  links,
  tags,
});

export function readCases(text: string, snapshotId: string): CaseInput[] {
  const json = JSON.parse(text);
  const rows = Array.isArray(json) ? json : json?.cases;
  if (!Array.isArray(rows) || !rows.length || rows.length > 200)
    throw new Error("每批需包含 1 至 200 条 JSON 用例");
  return rows.map((row, index) => {
    if (
      !row ||
      typeof row.title !== "string" ||
      !row.title.trim() ||
      !Array.isArray(row.steps) ||
      !row.steps.length ||
      row.steps.some(
        (step: CaseInput["steps"][number]) =>
          typeof step?.action !== "string" || typeof step.expected !== "string",
      )
    )
      throw new Error(`第 ${index + 1} 条用例缺少标题、操作或预期结果`);
    return caseInput({ snapshotId, priority: "P1", category: "功能", ...row });
  });
}

const escapeMd = (text: string) =>
  text.replace(/([\\<>\[\]*_~#|])/g, "\\$1").replace(/\r?\n/g, "<br>");
export function casesMarkdown(rows: TestCase[]) {
  return rows
    .map((row) =>
      [
        `## ${row.number} · v${row.revision} · ${escapeMd(row.title)}`,
        `${row.priority} · ${escapeMd(row.category)} · ${row.tags.map(escapeMd).join(" / ")}`,
        "快照：" + row.snapshotId,
        row.preconditions && "前置条件：" + escapeMd(row.preconditions),
        ...Object.entries(row.links).map(
          ([key, value]) => `${key}: ${escapeMd(String(value))}`,
        ),
        "| # | 操作步骤 | 预期结果 |\n|---|---|---|\n" +
          row.steps
            .map(
              (s, i) =>
                `| ${i + 1} | ${escapeMd(s.action)} | ${escapeMd(s.expected)} |`,
            )
            .join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n"),
    )
    .join("\n\n");
}

export function downloadCases(rows: TestCase[], markdown: boolean) {
  const text = markdown
    ? casesMarkdown(rows)
    : JSON.stringify({ cases: rows.map(caseInput) }, null, 2);
  const url = URL.createObjectURL(
    new Blob([text], {
      type: markdown ? "text/markdown;charset=utf-8" : "application/json",
    }),
  );
  const link = document.createElement("a");
  link.download = "test-cases." + (markdown ? "md" : "json");
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
