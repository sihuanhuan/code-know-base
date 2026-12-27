# ADB 启动检查适配示例

[verify.py](../examples/adb/verify.py) 实现 [交付协议](DELIVERY.md) 的最后一步 verify，仅适用于已授权的单台 Android 测试设备。示例默认关闭，不会扫描、连接、烧录、重启、调试应用或更改设备。自动化测试完全使用模拟程序。

## 适用范围

验收标准必须恰好是以下两项，各一行，顺序不限。

- ADB 设备在线
- Android 系统启动完成

验收中含其他业务条件时会在调用 ADB 前拒绝。此适配器仅验证上线与启动，不能据此确认业务功能、性能、代码合入或安全性。通过后平台将该任务的 verify 记为通过，因此请只用于上述启动验收任务。若需验证具体功能，维护另外审核过的专项适配器。不要将此脚本设为 localTest，本地测试阶段不允许访问设备。

## 管理员部署

在 Linux 服务主机准备 Python 3.9+、经审核的 Android SDK Platform-Tools 和已授权的独立测试设备。脚本使用 `/usr/bin/python3`，只访问本机 ADB server 的 5037 端口。由受信服务在同一账户环境下维护好本机 ADB server，先人工完成设备 USB 调试授权。没有配对、网络设备接入或自动选取默认设备的逻辑。

将专用脚本、配置和平台工具安装到应用、工作区及数据目录之外，遵守交付适配器的权限要求。以下为目录布局示例。

```text
/opt/codebase-tools/boot-lab-a/
  verify.py              0700  仅管理员或服务账户可执行
  verify.json            0600  由管理员维护
  platform-tools/adb     0700  原版平台工具，非链接
  evidence/              0700  由服务账户独占写入
```

各级目录须由 root 或服务账户持有，禁止组和其他用户写入。推荐使用专用低权限账户。脚本只调用固定相对位置的 ADB 二进制，不读取系统 PATH 中的 adb。策略、脚本和平台工具都属于受信部署边界，不得让客户端或模型改写。

1. 复制 [verify.example.json](../examples/adb/verify.example.json) 到安装目录的 verify.json。每个安装目录只绑定一个工程和一个设备。初始 enabled 为 false。
2. 在已有交付配置中，为对应工程设置 devices 与 steps.verify，保留原有提交、构建、下载和刷写步骤。请勿伪造前置回执来跳过实际交付。以下片段仅演示需要合并的字段。

```json
{
  "example-repo": {
    "devices": ["lab-a"],
    "steps": {
      "verify": {
        "program": "/opt/codebase-tools/boot-lab-a/verify.py",
        "timeoutMs": 25000
      }
    }
  }
}
```

3. 策略中的 repoId 对应工程 ID，device 对应设备别名。serial 是管理员核对过的具体 USB 序列号，只接受字母、数字、点、下划线、短横线，以字母或数字开头。model 和 fingerprint 填目标设备型号、目标产物的完整 Android 构建指纹，依据可信制品清单填写。
4. 每次新交付时，将 changeHash 绑定到该次暂存变更的 64 位十六进制指纹，flashReference 绑定到本次刷写阶段的真实 reference。由管理员或其受信发布系统核对并原子更新策略，将 enabled 置为 true。审批 ID 由工作台签发，脚本不会生成授权。
5. 在工作台核对工程、变更、目标设备与验收标准，单独授权「设备验证」。同一安装目录禁止并发执行。同一审批 ID 不能重复使用。若失败或超时，先核查实际状态，再决定是否重新审批。暂不需要验证时关闭 enabled。

## 固定检查与证据

每条命令都显式指定 `-H 127.0.0.1 -P 5037 -s <指定序列号>`。程序只按顺序执行以下四次只读检查，单次超时 4 秒，任一步不符合预期就终止。

| 操作 | 通过标准 |
| --- | --- |
| get-state | device |
| shell getprop ro.product.model | 与策略型号完全一致 |
| shell getprop ro.build.fingerprint | 与目标构建指纹完全一致 |
| shell getprop sys.boot_completed | 1 |

回执只返回摘要、通过标记和记录编号。evidence 目录文件名为审批 ID 的 SHA-256 加 .json，包含时间、工程、任务、快照、设备别名、变更指纹、刷写引用和各项检查布尔值。设备序列号、原始输出和系统路径不回传。已进入实测的失败尝试也会保留记录，中断可能留下未完成的记录。请按主机策略保留和清理证据。验证脚本信任管理员提供的型号、构建指纹和刷写记录，不能独立证明产物来源。

## 离线验证

```sh
npx tsx --test tests/adb-verify.test.ts
```

测试在独立临时目录创建模拟 adb，使用实际 runDelivery 协议校验命令白名单、设备、审批重放、配置权限、上下文不一致、离线、错版和未完成启动等路径。无需安装 Android SDK 或连接设备。
