import { useEffect, useRef } from "react";
import Editor, { loader, type OnMount } from "@monaco-editor/react";
import * as monaco from "monaco-editor/editor/editor.api";
import "monaco-editor/languages/definitions/cpp/register";
import "monaco-editor/languages/definitions/markdown/register";
import "monaco-editor/editor/contrib/hover/browser/hoverContribution";
import "monaco-editor/editor/contrib/gotoSymbol/browser/goToCommands";
import "monaco-editor/editor/contrib/gotoSymbol/browser/link/goToDefinitionAtPosition";
import "monaco-editor/editor/standalone/browser/referenceSearch/standaloneReferenceSearch";
import "monaco-editor/editor/contrib/contextmenu/browser/contextmenu";
import "monaco-editor/editor/contrib/find/browser/findController";
import "monaco-editor/editor/contrib/folding/browser/folding";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import { post } from "./api";
import { readSession, writeSession } from "./reading";
import { sourceLanguage, type CodeSelection } from "../shared/source";
import type { CodeSymbol, Snapshot } from "../server/types";
(self as any).MonacoEnvironment = { getWorker: () => new EditorWorker() };
loader.config({ monaco });
monaco.editor.defineTheme("cooldevice", {
  base: "vs",
  inherit: true,
  rules: [
    { token: "comment", foreground: "8B96A8" },
    { token: "keyword", foreground: "A4479D" },
    { token: "type", foreground: "175EAB" },
    { token: "string", foreground: "2A8067" },
    { token: "number", foreground: "C0792D" },
  ],
  colors: {
    "editor.background": "#ffffff",
    "editor.foreground": "#344258",
    "editorLineNumber.foreground": "#A7AFBC",
    "editorLineNumber.activeForeground": "#60708A",
    "editor.lineHighlightBackground": "#F5F8FD",
    "editor.selectionBackground": "#DDEAFE",
    "editorCursor.foreground": "#356AE6",
    "editorIndentGuide.background1": "#EEF1F6",
    "editorWidget.border": "#E0E6F0",
    "editorHoverWidget.background": "#FFFFFF",
  },
});

export default function CodeView(props: {
  snapshot: Snapshot;
  path: string;
  content: string;
  symbols: CodeSymbol[];
  jumpLine?: number;
  jumpEndLine?: number;
  jumpRequest: number;
  onNavigate: (path: string, line?: number) => void;
  onSelection: (range: CodeSelection) => void;
  onAsk?: () => void;
}) {
  const latest = useRef(props);
  latest.current = props;
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null),
    decorations = useRef<monaco.editor.IEditorDecorationsCollection | null>(
      null,
    );
  const uri = `file:///cooldevice/${props.snapshot.id}/${props.path}`;
  const appliedTarget = useRef("");
  const targetKey = () =>
    `${latest.current.snapshot.id}:${latest.current.path}:${latest.current.jumpLine || 0}:${latest.current.jumpEndLine || 0}:${latest.current.jumpRequest}`;
  const jump = (editor: monaco.editor.IStandaloneCodeEditor) => {
    const p = latest.current,
      model = editor.getModel();
    if (!p.jumpLine || !model) return;
    const line = Math.max(1, Math.min(p.jumpLine, model.getLineCount()));
    const endLine = Math.max(
      line,
      Math.min(p.jumpEndLine || line, model.getLineCount()),
    );
    if (endLine > line)
      editor.setSelection(
        new monaco.Range(line, 1, endLine, model.getLineMaxColumn(endLine)),
      );
    else editor.setPosition({ lineNumber: line, column: 1 });
    editor.revealLineInCenter(line, monaco.editor.ScrollType.Immediate);
  };
  const update = () => {
    const editor = editorRef.current,
      p = latest.current,
      model = editor?.getModel();
    if (
      !editor ||
      !model ||
      model.isDisposed() ||
      model.uri.toString() !==
        monaco.Uri.parse(
          `file:///cooldevice/${p.snapshot.id}/${p.path}`,
        ).toString()
    )
      return;
    const lineCount = model.getLineCount();
    const markers: monaco.editor.IModelDeltaDecoration[] = p.symbols
      .filter(
        (s) =>
          s.path === p.path && s.brief && s.line >= 1 && s.line <= lineCount,
      )
      .map((s) => {
        let line = s.line;
        for (
          let row = s.line;
          row <= Math.min(s.endLine, s.line + 12, lineCount);
          row++
        ) {
          if (model.getLineContent(row).includes("{")) {
            if (row > s.line && model.getLineContent(row).trim() === "{")
              line = row - 1;
            break;
          }
        }
        const brief =
          s.brief!.length > 36 ? s.brief!.slice(0, 36) + "…" : s.brief;
        const column = model.getLineMaxColumn(line);
        return {
          range: new monaco.Range(line, column, line, column),
          options: {
            showIfCollapsed: true,
            after: {
              content: `  // ${brief}${s.analysisStatus === "stale" ? " · 待更新" : ""}`,
              inlineClassName:
                s.analysisStatus === "stale"
                  ? "ai-inline-hint stale"
                  : "ai-inline-hint",
            },
            hoverMessage: {
              value: `${s.origin === "example" ? "**教学示例讲解**" : "**dsh 函数分析**"}\n\n${s.detail ?? s.brief}`,
              isTrusted: false,
            },
          },
        };
      });
    decorations.current?.clear();
    decorations.current = editor.createDecorationsCollection(markers);
  };
  const mount: OnMount = (editor) => {
    editorRef.current = editor;
    update();
    const storageKey = `editor.${props.snapshot.id}.${props.path}`;
    const saveView = () => {
      if (editor.getModel())
        writeSession(storageKey, {
          view: editor.saveViewState(),
          targetLine: latest.current.jumpLine || 0,
          targetEndLine: latest.current.jumpEndLine || 0,
        });
    };
    const scrollListener = editor.onDidScrollChange(saveView);
    const selectionListener = editor.onDidChangeCursorSelection((e) => {
      const {
        startLineNumber: line,
        endLineNumber,
        endColumn,
        positionLineNumber,
      } = e.selection;
      const endLine =
        endLineNumber > line && endColumn === 1
          ? endLineNumber - 1
          : endLineNumber;
      latest.current.onSelection({
        line,
        endLine,
        cursorLine: Math.min(endLine, positionLineNumber),
        explicit: !e.selection.isEmpty(),
      });
      saveView();
    });
    const askAction = editor.addAction({
      id: "cooldevice.ask-selection",
      label: "围绕选中代码提问",
      contextMenuGroupId: "navigation",
      contextMenuOrder: 0,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI],
      run: () => {
        latest.current.onAsk?.();
      },
    });
    const contentListener = editor.onDidChangeModelContent(update);
    const modelListener = editor.onDidChangeModel(update);
    const hover = monaco.languages.registerHoverProvider(["c", "cpp"], {
      provideHover(model, position) {
        const p = latest.current;
        if (model !== editor.getModel()) return null;
        const word = model.getWordAtPosition(position);
        const s =
          p.symbols.find(
            (s) =>
              s.name === word?.word &&
              s.path === p.path &&
              s.line === position.lineNumber,
          ) ??
          p.symbols.find((s) => s.name === word?.word && s.path === p.path) ??
          p.symbols.find((s) => s.name === word?.word);
        if (s && !s.detail)
          return {
            contents: [
              {
                value: `\`\`\`cpp\n${s.signature}\n\`\`\`\n\n文本候选 · ${s.path}:${s.line}`,
                isTrusted: false,
              },
            ],
          };
        return s?.detail
          ? {
              contents: [
                {
                  value: `**${s.signature}**\n\n${s.analysisStatus === "stale" ? "⚠ 分析对应旧上下文，待更新。\n\n" : ""}${s.origin === "example" ? "*教学示例讲解，非 AI 生成*\n\n" : ""}${s.detail}`,
                  isTrusted: false,
                  supportHtml: false,
                },
              ],
            }
          : null;
      },
    });
    const definition = monaco.languages.registerDefinitionProvider(
      ["c", "cpp"],
      {
        async provideDefinition(model, position) {
          const p = latest.current;
          if (model !== editor.getModel()) return null;
          let targets: { path: string; line: number; column?: number }[] = [];
          if (p.snapshot.compileDb) {
            try {
              const result = await post(`/snapshots/${p.snapshot.id}/lsp`, {
                method: "definition",
                path: p.path,
                line: position.lineNumber,
                column: position.column,
              });
              targets = result.items;
            } catch {}
          }
          if (!targets.length) {
            const word = model.getWordAtPosition(position)?.word;
            const matches = p.symbols.filter((s) => s.name === word);
            const local = matches.filter((s) => s.path === p.path);
            targets = local.length ? local : matches;
          }
          return targets.map((t) => ({
            uri: monaco.Uri.parse(
              `file:///cooldevice/${p.snapshot.id}/${t.path}`,
            ),
            range: new monaco.Range(
              t.line,
              t.column ?? 1,
              t.line,
              (t.column ?? 1) + 1,
            ),
          }));
        },
      },
    );
    const opener = monaco.editor.registerEditorOpener({
      openCodeEditor(_source, resource, selection) {
        const prefix = `/cooldevice/${latest.current.snapshot.id}/`;
        if (!resource.path.startsWith(prefix)) return false;
        const line =
          selection &&
          ("startLineNumber" in selection
            ? selection.startLineNumber
            : selection.lineNumber);
        latest.current.onNavigate(
          resource.path.slice(prefix.length),
          line || 1,
        );
        return true;
      },
    });
    editor.onDidDispose(() => {
      contentListener.dispose();
      modelListener.dispose();
      hover.dispose();
      definition.dispose();
      opener.dispose();
      scrollListener.dispose();
      selectionListener.dispose();
      askAction.dispose();
    });
    const saved = readSession<{
      view: monaco.editor.ICodeEditorViewState;
      targetLine: number;
      targetEndLine?: number;
    } | null>(storageKey, null);
    appliedTarget.current = targetKey();
    // Switching tabs resumes a view even if it was first opened by a line link.
    // A new link (including a repeated jump to the same range) wins over storage.
    if (
      saved?.view &&
      (!props.jumpLine ||
        (!props.jumpRequest &&
          saved.targetLine === props.jumpLine &&
          (saved.targetEndLine || 0) === (props.jumpEndLine || 0)))
    )
      editor.restoreViewState(saved.view);
    else jump(editor);
  };
  useEffect(update, [props.symbols, props.path, props.content]);
  useEffect(() => {
    if (editorRef.current && appliedTarget.current !== targetKey()) {
      appliedTarget.current = targetKey();
      jump(editorRef.current);
    }
  }, [props.jumpLine, props.jumpEndLine, props.jumpRequest, props.path]);
  return (
    <Editor
      height="100%"
      path={uri}
      saveViewState={false}
      value={props.content}
      language={sourceLanguage(props.path)}
      theme="cooldevice"
      onMount={mount}
      options={{
        readOnly: true,
        domReadOnly: true,
        minimap: { enabled: false },
        fontSize: 12,
        lineHeight: 23,
        fontFamily: "'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
        padding: { top: 22, bottom: 30 },
        lineNumbersMinChars: 4,
        scrollBeyondLastLine: false,
        renderLineHighlight: "line",
        contextmenu: true,
        glyphMargin: false,
        folding: true,
        automaticLayout: true,
        smoothScrolling: true,
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        renderValidationDecorations: "off",
        // Horizontal annotations are measured lazily. Keep the saved vertical
        // extent stable while Monaco discovers whether the bottom bar is needed.
        scrollbar: { verticalScrollbarSize: 7, horizontalScrollbarSize: 7, ignoreHorizontalScrollbarInContentHeight:true },
      }}
      loading={<div className="loading">正在加载本地代码编辑器…</div>}
    />
  );
}
