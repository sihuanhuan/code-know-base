# 个人 Linux 主机部署

## 选择部署方式

推荐一个普通用户、一个网站进程、一个持久化数据目录。按需增加 DSH 和 clangd。以下命令适用于新部署。已有实例先记录版本和数据路径，按文末步骤备份。

| 要用的功能 | 必要条件 | 如何确认 |
| --- | --- | --- |
| 阅读、检索、笔记、教学工程 | Node.js 24+、npm、Git | 打开示例文件，在顶栏查到一个函数 |
| 真实多仓同步 | Repo CLI、Python 3、Git 和非交互仓库权限 | 服务账号能执行 `repo version`、`repo list -p`，见 [Repo 手册](REPO.md) |
| 语义导航 | clangd、同版本编译数据库、头文件和工具链 | 导入后检查定义与引用的来源是 clangd |
| 隔离问答、后台任务 | dsh 与服务账号的模型配置 | 发送一个新问题，检查回答及源码链接 |
| 3080 双端续聊、DSH Skill 在线测试 | 同账号的 dsh Web、Codebase 插件、同一数据目录 | 两端在同一快照上互发新消息 |
| 文件提炼、专题规划 | 网站独立配置 DeepSeek API | 查看模型配置状态，获准后先测试小范围 |
| 其他 Agent 只读查询 | 已发布快照和 [MCP 客户端配置](MCP.md) | 核对 `baseline`，调用 `get_context` |

## 安装网站

下例使用当前用户的家目录。把应用、运行数据、同步基线与独立开发检出分开放置。后两者的布局见[路径约束](DEV-WORKSPACE.md)。预留完整同步树、历史快照、数据库、附件、构建输出和备份空间。

```sh
umask 077
node --version
npm --version
git --version
mkdir -p "$HOME/apps" "$HOME/.local/share/codebase"
cd "$HOME/apps"
git clone https://github.com/sihuanhuan/code-know-base.git codebase
cd codebase
npm ci
npm run build
cat > .env <<EOF
HOST=127.0.0.1
PORT=4310
COOLDEVICE_DATA=$HOME/.local/share/codebase
EOF
chmod 600 .env
npm start
```

网站从当前目录读取 `.env`，进程已有的环境变量优先。示例通过 shell 写入展开后的绝对路径。手工编辑时填写实际路径。可选配置参见 [环境模板](../.env.example)。首次使用空目录默认生成教学工程，若需要空白工作台，在首次启动前加上 `COOLDEVICE_NO_DEMO=1`。

在另一个终端执行 `curl -fsS http://127.0.0.1:4310/api/bootstrap -o /dev/null`，再打开网站检查教学工程。已设置网站令牌时请用浏览器登录验证。若要切换为常驻服务，先退出前台进程，避免多个写入者共用同一目录。

## 配置 DSH 与模型

使用网站服务账号运行，确保该用户对 npm 全局安装目录有写权限。已安装兼容版本时跳过安装。

```sh
npm install -g @deepseek-ai/dsh@0.2.2-rc.5
dsh --version
command -v dsh
```

1. **隔离模式**。运行 `dsh web`，使用终端打印的完整登录链接配置模型。配置完成后 ACP 可独立运行。网站找不到命令时，将 `DSH_BIN` 设为以上输出的绝对路径并重启网站。
2. **共享模式**。复用同一个 3080 服务。网站 `.env` 增加 `COOLDEVICE_SHARED_DSH=1`，重启网站。若 3080 已运行，按[插件说明](NATIVE-DSH.md)配置数据目录并在需要时重启原服务。首次启动可在应用根目录使用 `npm run dsh:web`，它从网站环境读取 `COOLDEVICE_DATA` 并设置插件使用的 `CODEBASE_DATA`。直接使用 `dsh web` 时需自行设置后者。两种启动命令任选其一。
3. 在 DSH Web 添加本地插件，选择应用根目录下的 `plugins/codebase`，启用后绑定工程与快照。保持项目目录和依赖可用。网站和 DSH Web 在共享时都需运行，下面的 systemd 模板仅管理网站。
4. **直接 API 可选**。在「项目与设置 → 关注区知识提炼」配置模型。密钥保存在服务账号的 `~/.config/codebase/deepseek.json`，同账号实例共享。DSH 的模型配置和网站 API 配置相互独立。禁止将密钥、访问令牌、登录链接或配置副本提交到仓库。

## 远程访问

远程个人访问优先 SSH 本地转发：

```sh
ssh -N -L 4310:127.0.0.1:4310 -L 3080:127.0.0.1:3080 your-user@your-linux-host
```

浏览器打开 <http://127.0.0.1:4310>。

## systemd 常驻示例

下例是部署模板，尚未在本机安装服务。修改用户名、应用路径、Node/npm 路径和环境文件路径后使用。

```ini
[Unit]
Description=Codebase Engineering Workbench
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=your-user
WorkingDirectory=/home/your-user/apps/codebase
EnvironmentFile=/home/your-user/apps/codebase/.env
Environment=PATH=/usr/local/bin:/usr/bin:/bin:/home/your-user/.npm-global/bin
ExecStart=/usr/bin/npm start
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=multi-user.target
```

保存为 `/etc/systemd/system/codebase.service`，用 `command -v node npm git` 确认非交互 PATH 可用。使用 nvm 时也要写入对应版本的 bin 目录。环境文件中用绝对路径，不依赖 shell 初始化脚本。

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now codebase.service
systemctl status codebase.service
journalctl -u codebase.service -n 80 --no-pager
```

每日同步是应用内部的持久化时间调度，需常驻进程。无需再安装 Codex automation 或额外系统 cron。前端页面关闭不会影响调度；进程停机期间不会执行，恢复时补一次到期任务。

## HTTP 暴露

若监听非回环地址，必须设置高强度 `COOLDEVICE_TOKEN`。建议保持回环监听，通过有 HTTPS 和访问控制的反向代理暴露；代理须保留 Host、Origin 一致性并关闭 SSE 缓冲。

网站的单令牌登录是个人访问保护，不提供团队角色隔离。请勿直接向公网开放不可信代码分析服务。

## 上线验收与排障

| 检查点 | 预期及异常处理 |
| --- | --- |
| 同步 | 在专用基线执行同步，核对子仓提交和关注路径。Repo 会更新整个工程，先保存本地工作 |
| 索引 | 访问关注文件、查符号并跳到正确源码。缺文件先查范围和索引日志。没有编译数据库时按文本候选理解 |
| 模型 | 用允许外发的小样本提问，点开引用核对条件和返回值。ACP 异常查服务账号、PATH、模型凭据及超时 |
| 会话 | 网站新建基线会话，3080 继续追问，回网站检查同一记录。缺失时核对插件、快照、数据路径和 `dsh-web.sock`。3080 要求认证时用该进程打印的完整链接 |
| 知识 | 打开「知识库 → 会话学习」，复核并编辑一条有效候选。确认后再次检索，待审条目不能作为已确认知识使用 |
| 持久化 | 重启后核对工程 ID、文章修订和任务记录。若变成全新实例，检查用户、工作目录与数据路径，先不要重复同步 |

## 升级与回滚

1. 记录 `git rev-parse HEAD`、运行版本和绝对路径，确认工作树干净。等待任务结束，停网站及持有数据目录的 DSH Web 等写入进程。按[备份手册](BACKUP.md)执行离线创建和校验。另存环境、服务配置、DSH 状态、网站 API 配置和外部工程。备份含敏感材料。
2. 在应用根目录执行 `git pull --ff-only`、`npm ci`、`npm run build`。保留 `skills/`、`plugins/codebase/` 和 `config/`。启动网站与原有 DSH Web，复查上述项目。外部 MCP 客户端重新加载进程。
3. 如需回滚，先停写并保留失败现场。恢复原应用版本、依赖和配置。若数据格式变化，按备份手册在原路径恢复升级前的配套数据，禁止旧程序直接写入新版数据库。核对文章、会话和快照后再恢复调度。

生产运维细节见[维护与交接手册](MAINTENANCE.md)。Linux systemd 模板须在目标机器验证，浏览器回归不能代替该步骤。
