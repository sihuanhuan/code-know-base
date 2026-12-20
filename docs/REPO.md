# Repo 工程接入

**同步始终是完整工程，分析才按目录筛选。** 这里的 Repo 指 Android / Gerrit 的多 Git 仓库管理工具。使用可信工程和有写权限的独立服务账户，先检查 `git --version`、`repo version`。使用支持 `repo manifest -r --json -o -` 的新版 CLI（本地验证 2.75）。按 [Repo 安装说明](https://gerrit.googlesource.com/git-repo/+/HEAD/README.md) 安装；systemd 找不到命令时设置 `REPO_BIN` 为绝对路径，确保 Python 3、Git、SSH 及非交互凭据可用。

## 接入和关注

完整实例见 [Linux 温控子系统示范](../examples/linux-thermal/README.md)，包含资源预算、独立清单、单文件与目录混合关注、专项编译和语义验证。

在「项目与设置 → 连接仓库」选择：

- **现有 Repo**：填已初始化、含 `.repo/manifest.xml` 的工程根目录（如 `/srv/build/platform`）。服务会在此目录直接执行 `repo sync`，它会写入工作区，可能更新或变基本地分支。先保存本地工作，不要与手工同步、构建同时运行。建议使用专门的构建副本。
- **Manifest 新建**：填清单 Git 地址、分支和 XML 相对路径（默认 `default.xml`）。首次在 `COOLDEVICE_DATA/workspaces/<id>` 执行 `repo init`，之后也在此目录执行 `repo sync`。首次下载 Repo 本体及清单需要网络或可访问的内部镜像。完整编译路径可在设置页查看。
- **单 Git 仓库**：保留原有独立镜像和 worktree 行为。旧数据库未设置 kind 的记录按 Git 处理，不迁移原始文件、示例及对话。

用 `repo list -p` 核对子仓的**检出路径**，不是远端名称。仓内目录或文件相对子仓，多个用逗号分开。例如：

| 子仓检出路径 | 仓内目录或文件 | 实际进入知识库 |
| --- | --- | --- |
| services/api | src, include | services/api/src、services/api/include |
| libs/common | include | libs/common/include |

未选择的 `toolchain` 和 `services/api/test` 同样同步，仍可用于本地编译，但不进入新快照、代码搜索、AI 分析、自动 TODO 和源码变更摘要。修改关注范围后保存会再次同步；旧文章、对话、TODO 和历史快照不删除。首次填错目录可直接调整，错误见「收件箱」和「任务记录」。

## 版本与编译

1. 手动、每日、修改关注范围、重建索引都执行不带项目参数的 `repo sync`，不加目录限制、强制覆盖或清理选项。范围由 Repo 已启用的 manifest、groups 及其配置决定；如果工程初始化时排除了依赖，需先在 Repo 层补全。单次命令超时 4 小时。
2. 成功后读取固定版本清单，将全工程的 path/name/commit 存入 `repo-versions/<digest>.json`。Repo 快照的 `commit` 字段是**关注内容指纹**，不是 Git SHA。真实 SHA 见 `snapshot.repoSync.projects`。增量模式仅范围外变化时只刷新 `repo.lastSync`，复用原知识快照，不追加自动 AI 任务。重建索引会创建新快照。
3. 按固定 Git tree 和 blob 读取关注文件，不复制未提交修改、生成物或符号链接。当前支持扁平 manifest，最多 30 个关注路径、5000 个常规文件，单文件不超过 1 MiB，文本总量不超过 64 MiB。二进制和超大单文件不入库。新增路径必须是已提交的常规文件或包含常规文件的目录；原已关注路径被清空时按删除处理。子仓消失或路径拼错时同步任务失败，需调整配置。
4. 在**完整工作区**按项目流程编译，并导入该工程的 `compile_commands.json`，源码根目录填生成数据库时的工程根。仅保留关注文件的编译记录；主文件指向快照，其余头文件、工作目录和生成物仍依赖本地完整工程。外部依赖变化后需复核配置并重新验证 clangd。历史源码可复现，不代表外部构建环境可复现。网站不自动编译，也不保证构建成功。
5. Repo 的 diff 使用相对工程根的完整路径，每份仅限一个子仓。校验在独立临时 Git 索引中进行，不写回。例：修改 `a/services/api/src/a.c` 时在 `services/api` 子仓检查基线 SHA，执行 `git apply --check -p3 /path/change.diff`。确认版本、内容和构建后再决定是否手工应用。

## 故障和备份

同步失败不发布新知识快照，但 Repo 可能已经更新部分子仓，应用不回滚你的工作区。检查磁盘、网络、凭据和 `repo status`，解决冲突后重试，不要直接清理本地改动。服务的同步锁仅在同一进程生效。备份时停服务，保存整个数据目录；外接的工作区、工具链、生成物与本地修改需单独备份。仅导出知识 JSON 不能恢复工程。
