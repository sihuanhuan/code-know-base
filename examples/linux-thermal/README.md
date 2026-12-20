# Linux 温控子系统示范

用上游单个 Git 子仓验证通用工作台：Repo 管理完整检出，分析范围仅包含 [project.json](project.json) 中的两个目录和四个公共头文件。网站无需内置任何温控专用规则。此目录是示范配置，不包含内核源码、构建产物或预制的 AI 结论。

## 成本预算

以下为规划估算，不是本机实测编译成绩。假设 Linux ARM64、SSD、4–6 个并行编译任务、约 8 GiB 可用内存、LLVM、独立输出目录，不开启完整调试信息。编译时间从依赖和源码就绪后开始。

| 场景 | 预计网络传输 | 建议预留磁盘（含源码、临时文件与构建产物） | 首次编译 |
| --- | --- | --- | --- |
| 深度 1、完整源码、只做文本索引 | 约 0.25–0.5 GB | 4–6 GiB | 无 |
| 深度 1、完整源码、温控专项 | 同上 | 10–15 GiB | 2–10 分钟 |
| 深度 1、完整源码、arm64 defconfig 的 Image 和 modules | 同上 | 20–35 GiB | 20–90 分钟 |
| 完整 Git 历史、相同 Image 和 modules | 约 5–9 GB | 30–50 GiB | 同上 |

单独给 Linux 虚拟机、镜像和工具链再留 5–10 GiB。启用 DWARF、LTO、ccache、多套配置或长期保留快照可能显著增加用量。以上不含 AI 费用和耗时。完整构建指所选配置，不是 allmodconfig。

下载秒数约为传输 MB 除以有效 MB/s。以浅历史为例，5 MB/s 需 50–100 秒；0.1 MB/s 需约 42–83 分钟。另计 Git 协商、解包和检出。源码压缩包不是 Git 仓库，不能用 tar.xz 文件大小直接推算 Repo 实际传输量。当前服务单次 Repo 命令超时 4 小时，网络不稳定时建议先在 Linux 主机用可靠镜像预同步。

## 选择版本

[default.xml](default.xml) 固定在 [v6.12](https://github.com/torvalds/linux/tree/v6.12)，预计提交为 `adc218676eef25575469234709c2d87185ca223a`，适合可重复的阅读和构建实验，不作部署推荐。深度 1 只限制 Git 历史，不限制文件或子仓；对旧提交的 blame 和历史分析会受限。

要验证每日演进，另建工程，将清单的 revision 换成 `refs/heads/master` 跟踪主线，或选择维护分支。固定标签不会产生每日上游变化。不要直接在个人开发分支试验自动同步。

## 接入

在区分大小写的 Linux 文件系统上运行工作台、Repo、clangd 和构建工具。macOS 上建议在 ARM64 Linux 虚拟机内部或 Docker Linux 命名卷中操作，避免直接绑定默认不区分大小写的 APFS 目录。内核和平台工具需要 Git、Repo、Python 3、make、C 编译器、Clang、LLVM、LLD、flex、bison、bc、libssl-dev、libelf-dev 等；按具体发行版补齐依赖。

以下命令从工作台项目根开始，仅在确认预算后执行。在服务器上准备独立可写的空目录，知识数据目录不要放在工程内。

```sh
MANIFEST="$(realpath examples/linux-thermal/default.xml)"
WORK=/srv/codebase/linux-thermal
mkdir -p "$WORK"
cd "$WORK"
repo init --standalone-manifest -u "file://$MANIFEST"
repo list -a -p
```

此时只初始化清单，不同步内核。首次大下载发生在接入工作台时。选择「项目与设置 → 连接仓库 → 现有 Repo」，按 [project.json](project.json) 填根目录、子仓路径和仓内路径。也可以在工作台项目根通过以下命令接入本机无令牌预览服务，二选一。更改路径时应先同步修改 JSON 的 source。

```sh
curl -fsS -H 'Content-Type: application/json' --data-binary @examples/linux-thermal/project.json http://127.0.0.1:4310/api/repos
```

网站执行完整的 `repo sync`。等待任务完成，核对设置中的实际子仓 SHA，确认搜索能命中 `thermal_core.c`、`thermal.h` 与 `power_allocator.rst`，未关注的 `init/main.c` 仍在本地而不在关注快照中。默认关闭每日同步和自动 AI。

## 专项编译与验证

在上述 Linux 工程根执行。编译只针对配置启用的温控对象，既不安装也不启动内核。工作台导入编译数据库时，源码根选 **Repo 工程根**，不是 linux 子目录或 out 目录。

```sh
WORK=/srv/codebase/linux-thermal
SRC="$WORK/linux"
OUT="$WORK/out/arm64"
git -C "$SRC" rev-parse HEAD
du -sh "$WORK/.repo" "$SRC"
make -C "$SRC" O="$OUT" ARCH=arm64 LLVM=1 defconfig
grep '^CONFIG_THERMAL=y' "$OUT/.config"
time make -C "$SRC" O="$OUT" ARCH=arm64 LLVM=1 -j4 drivers/thermal/
python3 "$SRC/scripts/clang-tools/gen_compile_commands.py" -d "$OUT" -o "$OUT/compile_commands.json"
du -sh "$OUT"
```

若未启用 CONFIG_THERMAL，先通过 menuconfig 选择温控核心和目标 governor，并核对构建依赖；不要将空结果视为编译成功。核对数据库包含 thermal_core.c，导入后检查 clangd 的定义跳转和函数悬停。若需验证最终链接，再运行 `make -C "$SRC" O="$OUT" ARCH=arm64 LLVM=1 -j4 Image modules`。只构建目录不证明整个内核能链接、运行或在硬件上正确调温。

最后以“温度超过 trip 后如何调整 cooling device 状态？”发起上下文会话，检查回答是否区分 governor 选择、候选回调、配置条件与运行时事实。把带源码证据的结论归档；后续比较版本时优先检查这些证据的变化。
