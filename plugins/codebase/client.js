window.__ModuleLoader__.load({
  id: "@local/codebase",
  factory(require) {
    const R = require("react"),
      h = R.createElement;
    const endpoint = "/api/codebase/settings";
    async function get(options) {
      const response = await fetch(endpoint, options);
      if (!response.ok) throw Error("保存失败，请检查数据目录和工程绑定。");
      return response.json();
    }
    function Panel() {
      const [rows, setRows] = R.useState([]),
        [draft, set] = R.useState(null),
        [notice, msg] = R.useState("正在读取工程…"),
        [busy, lock] = R.useState(false);
      R.useEffect(() => {
        let live = true;
        get()
          .then((list) => {
            if (live) {
              setRows(list);
              set(list[0]);
              msg(list.length ? "" : "请先在 Codebase 网站同步工程。");
            }
          })
          .catch(() => {
            if (live) msg("无法读取工程，请检查数据目录和插件状态。");
          });
        return () => {
          live = false;
        };
      }, []);
      if (!draft) return h("p", null, notice);
      const change = (patch) => {
        set({ ...draft, ...patch });
        msg("");
      };
      async function save() {
        lock(true);
        try {
          const next = await get({
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draft),
          });
          setRows(rows.map((p) => (p.snapshot === next.snapshot ? next : p)));
          set(next);
          msg("已保存，新会话将使用此配置。");
        } catch (e) {
          msg(e.message);
        } finally {
          lock(false);
        }
      }
      const field = {
        background: "transparent",
        color: "inherit",
        border: "1px solid #8995aa77",
        borderRadius: 8,
        padding: "10px 12px",
        width: "100%",
        boxSizing: "border-box",
        marginTop: 6,
      };
      const check = (key, label) =>
        h(
          "label",
          { style: { display: "flex", alignItems: "center", gap: 9 } },
          h("input", {
            type: "checkbox",
            checked: draft[key],
            onChange: (e) => change({ [key]: e.target.checked }),
          }),
          label,
        );
      return h(
        "fieldset",
        {
          disabled: busy,
          style: {
            display: "grid",
            gap: 16,
            padding: 18,
            border: "1px solid #8995aa55",
            borderRadius: 14,
            fontSize: 14,
            margin: "14px 0",
          },
        },
        h(
          "strong",
          null,
          "工程工作区 · " + (draft.linked ? "已关联" : "待关联"),
        ),
        h(
          "label",
          null,
          "工程与快照",
          h(
            "select",
            {
              style: field,
              value: draft.snapshot,
              onChange: (e) => {
                set(rows.find((r) => r.snapshot === e.target.value));
                msg("");
              },
            },
            rows.map((p) =>
              h(
                "option",
                { value: p.snapshot, key: p.snapshot },
                p.name +
                  " · " +
                  p.hash.slice(0, 10) +
                  (p.current ? " · 当前" : ""),
              ),
            ),
          ),
        ),
        h(
          "label",
          null,
          "工作区名称",
          h("input", {
            style: field,
            maxLength: 70,
            placeholder: draft.defaultTitle,
            value: draft.title,
            onChange: (e) => change({ title: e.target.value }),
          }),
        ),
        check("auto", "新建工程会话时自动从标准模式切换到 Codebase"),
        check("onlyCodebase", "网站只展示 Codebase 模式的会话"),
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: 14 } },
          h(
            "button",
            {
              type: "button",
              onClick: save,
              style: {
                background: "#2865d6",
                color: "white",
                padding: "9px 16px",
                borderRadius: 9,
                cursor: "pointer",
              },
            },
            draft.linked ? "保存配置" : "关联工作区",
          ),
          h("span", { role: "status" }, notice),
        ),
      );
    }
    return {
      inject: ["slots", "sessions", "remote", "remote.agentPresets"],
      apply(ctx) {
        // A blank session may have been reused and reset to the default by dsh.
        // Apply only once per navigation, leaving explicit chip selections alone.
        ctx.effect(() => {
          let active = true,
            current = "";
          const selected = () =>
            Object.values(ctx.sessions.list.getSnapshot().byId).find(
              (s) => s.blank && s.retainedBy?.mainView > 0,
            );
          const watch = () => {
            const s = selected();
            if (!s || !s.cwd?.includes("/dsh-workspaces/")) {
              current = "";
              return;
            }
            if (current === s.id || !s.projectionValues?.agentPreset) return;
            current = s.id;
            // Reused blank sessions may initially carry the previous selection.
            // Recheck the live projection when the host returns the preferences.
            get()
              .then(async (rows) => {
                const latest = selected();
                if (
                  active &&
                  latest?.id === s.id &&
                  latest.projectionValues?.agentPreset === "standard" &&
                  rows.some((p) => p.auto && p.cwd === latest.cwd)
                ) {
                  const result = await ctx.remote.agentPresets.select(
                    s.id,
                    "codebase",
                  );
                  if (!result.ok) console.warn("Codebase preset refused");
                }
              })
              .catch(() => console.warn("Codebase preset unavailable"));
          };
          const stop = ctx.sessions.list.subscribe(watch);
          watch();
          return () => {
            active = false;
            stop();
          };
        }, "Codebase blank workspace preset");
        ctx.slots.inject("plugins.bundle.config", () =>
          ctx.slots.register(
            { name: "plugins.bundle.config", key: "@local/codebase" },
            Panel,
          ),
        );
      },
    };
  },
});
