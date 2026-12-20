# 录制 2K 功能演示

演示围绕配额教学项目中的一个问题展开。上限为 10，写入 11 会怎样？从源码阅读、分类搜索、上下文问答开始，把同一段讨论整理为 TODO、需求和知识修订，回看证据、标记复核，再到研发工作台规划修改，校验并下载补丁，起草用例、模拟执行、制作交互笔记。最后预览工作流，回到原讨论。

## 录制与回放

使用 Node.js 24、Git、本项目依赖、Chrome 和中文字体。在项目根目录执行以下命令。

```sh
npx playwright install ffmpeg
npm run demo:record -- --check
npm run demo:record
```

没有 Chrome 时可用 `npx playwright install chromium`，运行命令时指定 `PLAYWRIGHT_CHANNEL=chromium`。脚本使用无头浏览器，无需调整系统显示分辨率。`--check` 以短等待时间验证同一组操作与断言，不生成视频。两条命令都先构建当前版本。

- `recordings/workbench-2k.webm` 为带中文操作提示和鼠标指示的 2560×1440 无声录屏。
- `recordings/chapters.txt` 记录各章起始时间。支持章节的播放器还可以使用 MP4 内嵌的章节。
- 另装带 libx264 的 FFmpeg 并加入 PATH，或设置 `FFMPEG_BIN=/绝对路径/ffmpeg`，脚本会额外输出 `recordings/workbench-2k.mp4`。Playwright 自带的精简版用于录制 WebM。
- 同名产物会在重录时更新。操作或断言失败时检查终端报错和 `recordings/failure.png`。产物已排除在 Git 之外。

## 隔离范围

脚本在本机回环地址随机端口启动构建产物，使用临时 SQLite、样例工程和独立浏览器上下文。只录浏览器页面，不采集桌面。脚本提供固定的模拟模型回复，使用真实的消息选择、合并确认、修改授权、补丁校验和测试页面。脚本结束后关闭服务并清理临时工程。

全程不使用日常项目、模型账户或真实交付脚本，不进行远端提交、编译、烧录或设备连接。模拟执行只用于检查测试流程。补丁演示会比较校验前后的源文件内容，并未对变更后的程序作实际功能验证。

## 维护

[录制脚本](../scripts/demo.ts) 按页面可访问名称定位控件。修改按钮文案或操作流程时，一起更新场景和断言。章节标题、字幕与时间标记由 `caption` 驱动。若修改了教学源码，需同时检查证据引用和统一 diff 的上下文。字幕、指针和进度条只在[录制页面](../scripts/demo-stage.html)显示。

