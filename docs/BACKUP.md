# 数据目录备份与恢复

适用于运行 Node.js 24+ 的个人 Linux 或 macOS 主机。脚本位于 `server/backup.ts`，在已安装应用依赖的目录内运行。每次操作都要显式指定路径，脚本不读取 `.env`，也不会通过网页触发备份或恢复。

## 统计空间

在「项目与设置 → 存储与备份」点击「统计空间」。统计展示当前服务全部项目的数据库、索引快照、Git 镜像、托管工作区、构建配置、测试附件和其他文件的逻辑大小。硬链接按文件路径累计，稀疏文件按逻辑大小计算。扫描不跟随符号链接。权限不足或扫描时文件变化可能造成遗漏，页面会显示跳过的条目数。大型 Repo 目录可能需要较长时间。可用空间是数据目录所在卷当前用户能使用的空间。

## 创建与校验

确认服务实际使用的 `COOLDEVICE_DATA`。停服前等待或取消正在运行的同步、AI、测试和构建任务，停止服务及其他写入进程。确认所有应用数据目录已停止写入。备份工具会检查 SQLite 数据版本及复制过程中文件的部分变化，但无法替代停服或对跨文件更新提供在线事务保证。

在其他位置的已有父目录下指定一个尚不存在的备份目录，示例使用 `/backup/workbench-v1`。请按实际部署替换路径。数据和备份目录不能互相嵌套。工具会先写临时目录，校验成功后发布。

```sh
npx tsx server/backup.ts create /srv/workbench-data /backup/workbench-v1
npx tsx server/backup.ts verify /backup/workbench-v1
```

成功时返回 `verified: true`、原数据路径和创建时间。失败时退出码非零。保存整个备份目录，包括 `manifest.jsonl` 和 `data/`。备份包含项目源码、日志、附件、历史会话和可能的私密信息，请按私有数据保护并保存在独立介质上。备份未加密，清单内的 SHA-256 可发现文件损坏，无法识别同时篡改清单和数据的攻击。只从可信介质恢复。

- 使用 SQLite 备份接口将主库和已提交的 WAL 内容写入一份独立数据库。临时 WAL、SHM 和回滚日志不会单独携带。对数据库执行 `PRAGMA integrity_check`，并核验应用记录表。
- 逐项核对文件名、类型、普通权限位、链接目标和文件摘要。只允许可解析且留在数据树内的相对符号链接。绝对链接、外部链接、悬空链接和设备等特殊文件会导致备份失败。请先检查失败路径及该项目使用的文件布局，不要为了备份直接删除源码中的链接。
- 备份完整复制普通文件，硬链接关系、ACL、扩展属性、原文件属主和时间戳不保留。备份与恢复的根目录默认仅操作账户可访问。请用与应用相同的账户执行。
- 外部 Repo 工作区、原仓库、dsh 用户状态和凭据、网站 API 配置（`~/.config/codebase/deepseek.json`）、工具链、应用版本及环境配置由部署人员另行备份。浏览器内尚未提交的草稿不在服务器数据中。

## 恢复

推荐同路径恢复。停止服务并保留完整的旧目录，将它移至独立位置，确认目标路径不存在。保留当前应用版本和依赖，检查外部工具、dsh 用户状态和 Repo 工作区。恢复前后都要防止其他进程写入数据和备份目录。

```sh
npx tsx server/backup.ts restore /backup/workbench-v1 /srv/workbench-data
```

目标目录必须尚不存在，恢复会在临时副本上核对清单、哈希及数据库，再发布到目标。恢复操作保留原备份。再次运行服务前检查以下项目。

1. 逐个核对 Git 镜像的 `git --git-dir /srv/workbench-data/repos/<项目编号>.git worktree list --porcelain`，以及快照的 `git -C /srv/workbench-data/snapshots/<快照编号> rev-parse HEAD`。
2. 核对 Repo 子仓版本、构建目录、编译命令与原路径是否一致。换路径恢复时，Git 工作树、编译数据库、仓库配置和 dsh 会话可能仍指向原绝对路径。脚本不会重写这些引用。未完成修复和验证前，请勿在异地副本中执行同步、编译或 AI 任务。
3. 确认自动同步和工作流是否会在启动时触发。启动服务后检查历史文章、源码引用、会话、TODO、补丁和测试附件。清单校验无法证明外部依赖可用，建议在隔离路径或独立机器演练同路径恢复。

## 历史保留与清理预览

在「项目与设置 → 存储与备份 → 历史快照保留与清理预览」设置每个项目的最近版本数和天数，默认保留最近 5 个以及近 30 天内的所有版本。策略仅存于本浏览器。当前基线、历史前驱、引用过的快照、Git 工作树、运行中任务所属工程、目录异常或时间不明的快照均受保护。常规线性历史因存在前驱引用，可能没有任何候选，这是正常结果。预览统计候选的索引文本逻辑字节数，不代表实际可释放空间。

此界面只读取数据，既没有删除接口也不会在后台清理。快照仍可能被外部工具、浏览器书签和非标准链接引用。不要手动删除 Git 工作树、前驱记录或证据文件，预览结果不能当作删除授权。

## 在线数据库备份与恢复演练

在线备份使用 SQLite 备份接口读取已提交内容，包括 WAL 中的记录。应用可以保持运行。备份产物仅含数据库和校验清单，不含工作树、编译配置文件、测试附件或其他独立文件。另行保留匹配的完整离线备份。在线副本格式为 `codebase-database-v1`，常规 restore 会拒绝将它发布为完整数据目录。

```sh
npm run backup -- online /srv/codebase/data /srv/codebase-backups/db-001
npm run backup -- verify /srv/codebase-backups/db-001
npm run backup -- drill /srv/codebase-backups/db-001 /srv/codebase-backups
```

演练可用于在线数据库副本或离线全量备份。第二个路径为已经存在、具有足够空间的独立演练父目录。工具将清单所列内容恢复到新建的私有临时目录，核对摘要、SQLite 完整性、项目与当前快照归属，并报告项目、快照、知识和测试记录的数量。演练不启动服务，不执行被恢复的工程代码，也不会重写工作树指针。无论成功或失败都清理本次演练的临时目录。强制断电可能遗留临时目录，需要运维核实。

## Linux 后台定时示例

[systemd 服务](../config/systemd/codebase-database-backup.service)和[定时器](../config/systemd/codebase-database-backup.timer)默认按主机时间每日 04:15 触发，并在 10 分钟内随机错峰。每次使用独立的 systemd 运行 ID 创建备份，完成后立即演练。运行前确认应用账户、Node.js 24 路径、已安装依赖的工作目录、数据目录和独立备份卷。备份父目录须已存在且仅授权账户可读写。建议预留至少两份数据库的空间用于备份及演练，定期人工检查容量并按实际策略轮换。

以下步骤供管理员按本机环境修改示例后执行。先手动运行一次并检查结果，再启用定时器。

```sh
sudo install -m 0644 config/systemd/codebase-database-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start codebase-database-backup.service
sudo journalctl -u codebase-database-backup.service -n 30
sudo systemctl enable --now codebase-database-backup.timer
```

不会自动清除历史备份或用备份覆盖线上数据。在线备份和演练不替代定期停服全量备份，也不验证外部依赖是否可用。
