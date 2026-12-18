# 个人 Linux 主机部署

## 环境

多仓工程额外安装 Repo CLI，服务账户需有完整工程写权限。设置 `REPO_BIN` 为可执行文件绝对路径，预留全部子仓和编译产物空间。接入前阅读 [Repo 接入与写入边界](REPO.md)。

- Node.js 24 或更高版本，Git。
- 安装 `dsh`，推荐从已验证版本 `@deepseek-ai/dsh@0.2.2-rc.5` 开始。
- 需要语义导航时安装与工具链相容的 clangd。
- 实际内核构建另外准备架构工具链、Kbuild 依赖、配置及生成头文件；网站本身不负责安装这些依赖。

```sh
npm install -g @deepseek-ai/dsh@0.2.2-rc.5
dsh web
```

先在 dsh Web 中配置 API。网站默认 overlay 可以读取该用户的凭据，因此服务应使用同一 Linux 账户和 dsh home；使用独立服务账户时须为它单独配置凭据。不要把 API key 写进被分析仓库。

## 安装应用

在应用目录运行：

```sh
npm ci
npm run build
```

准备应用 `.env`（参考根目录 `.env.example`），例如：

```dotenv
HOST=127.0.0.1
PORT=4310
COOLDEVICE_DATA=/srv/cooldevice-data
DSH_BIN=/home/your-user/.npm-global/bin/dsh
CLANGD_BIN=/usr/bin/clangd
```

以上路径均需按实际 Linux 主机修改。数据目录归服务用户所有；仓库 mirror、历史 worktree 和模型记录会持续占用磁盘。

然后：

```sh
npm start
```

远程个人访问优先 SSH 本地转发：

```sh
ssh -L 4310:127.0.0.1:4310 your-user@your-linux-host
```

浏览器打开 <http://127.0.0.1:4310>。

## systemd 常驻示例

下例是部署模板，尚未在本机安装服务。修改用户名、应用路径、Node/npm 路径和环境文件路径后使用。

```ini
[Unit]
Description=Cooldevice Knowledge Workbench
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=your-user
WorkingDirectory=/opt/cooldevice
EnvironmentFile=/opt/cooldevice/.env
Environment=PATH=/usr/local/bin:/usr/bin:/bin:/home/your-user/.npm-global/bin
ExecStart=/usr/bin/npm start
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=multi-user.target
```

每日同步是应用内部的持久化时间调度，需常驻进程。无需再安装 Codex automation 或额外系统 cron。前端页面关闭不会影响调度；进程停机期间不会执行，恢复时补一次到期任务。

## HTTP 暴露

若监听非回环地址，必须设置高强度 `COOLDEVICE_TOKEN`。建议保持回环监听，通过有 HTTPS 和访问控制的反向代理暴露；代理须保留 Host、Origin 一致性并关闭 SSE 缓冲。

网站的单令牌登录是个人访问保护，不提供团队角色隔离。请勿直接向公网开放不可信代码分析服务。

## 备份与迁移

停止应用后，整体备份 `COOLDEVICE_DATA` 和对应 dsh home。恢复时路径改变可能影响 Git worktree 关联、编译数据库和已有 dsh session 的 cwd 绑定；应保留原绝对路径，或显式修复 Git worktree 并为新路径新建对话。

网页的 JSON 导出用于保存和分享知识数据，不是完整灾备恢复包。当前未提供一键导入或自动历史快照清理；上线真实 Linux 仓库前应安排磁盘预算和备份。

停机备份、同路径恢复、升级回滚和常见故障操作见[维护与交接手册](MAINTENANCE.md)。扩展功能前先核对[设计约束](CONSTRAINTS.md)和[演进验收条件](ROADMAP.md)。
