<div align="center">
  <h1>agent-mark</h1>
  <p><b>跨桌面端 AI 长文零遮挡批注插件 — 首发支持 Antigravity 桌面版。</b></p>
  <p>点击任意段落、紧凑嵌套列表或划词选区，在右侧零遮挡批注面板中直接写意见；支持原生语音镜像听写、图片/文件附件、单条混排引用模式与 4 套独立视觉外观（阿波罗 / 薄荷 / 晴空 / 玻璃）。<br>零外部依赖 · 零改包保签名 · 纯本机运行零上传。</p>
  <p>
    <a href="./README.md">English</a> ·
    <a href="./README.zh-CN.md"><b>简体中文</b></a>
  </p>
  <p>
    <a href="#安装方式">安装</a> ·
    <a href="#架构与多桌面端路线图">架构与路线图</a> ·
    <a href="#找--评--记三件套">找/评/记三件套</a> ·
    <a href="#跨插件共生与无损迁移">共生与迁移</a>
  </p>
</div>

---

## 为什么需要 agent-mark？

AI 输出长篇方案、代码评审或调研报告时，在底部单一输入框里来回复制原文、靠「上面第三段第二条」沟通非常费劲。

**agent-mark** 把桌面端 AI 回复变成清爽、零遮挡的逐段审阅界面，并与 [**agent-finder**](https://github.com/sptang2027/agent-finder)（找）和 [**seen-it**](https://github.com/sptang2027/seen-it)（记）组成**「找 / 评 / 记」三件套**：

| 核心能力 | 解决什么痛点 | 亮点 |
| --- | --- | --- |
| **零遮挡右侧批注面板 + 段下微条** | 弹窗挡住正在看的原文、弹开时跳动 | 为对话区留出专属右侧空间，先测量定位于最终位置再显身、零下坠回弹；收起后在段落、紧凑嵌套列表项或复合引用块下方展示带序号微条 |
| **三种发送模式（支持单条混排）** | 整段引用太占上下文，不引原文又说不清位置 | 默认「**精简定位**」（极短首尾坐标），也可随时切「**仅发批注**」或「**完整原文**」（2500 字以上逐字保留不截断），支持全局设定与逐条独立覆写 |
| **原生语音镜像 + 图片/文件附件** | 逐条口述意见或贴参考图麻烦 | 直接复用桌面端原生录音听写，同时静默遮罩主输入框防止残字串写；每条批注可独立粘贴、拖入或选择图片与文件 |
| **独立 4 套外观（零依赖其他插件）** | 单独安装或跨桌面端使用也想保持审美一致 | 批注弹框顶栏与「本轮批注便签」抽屉顶栏内置克制 4 色块切换（**阿波罗 / 薄荷 / 晴空 / 玻璃**），也可通过 `window.__agentMarkSetUiTheme(theme)` 切换；独立保存于 `localStorage['agentMarkUiThemeV1']` 并跨标签实时同步 |
| **已发批注清爽卡片** | 发出后的编号模板在对话流里很长 | 自动把已发送的批注消息渲染成结构化卡片（可展开/收起定位依据），停用或卸载时无损还原原文 |
| **零改包与跨插件共生** | 改 `app.asar` 破坏签名导致「已损坏」 | 全程不改动 `/Applications/Antigravity.app`；与 **AGY Plus** 和 **agent-finder** 共享冷启动防双重启锁，自动联动搜索结果加批注 |

---

## 找 / 评 / 记三件套

每个插件都完全独立、可按需单独安装，组合使用体验更丝滑：

| 定位 | 工具 | 解决什么问题 |
| --- | --- | --- |
| **找** | [**agent-finder**](https://github.com/sptang2027/agent-finder) | 右侧边缘鱼眼时间轴、压缩前完整历史找回、同项目跨对话全文检索 |
| **评** | **agent-mark** *(本仓库)* | 跨桌面端 AI 长文零遮挡逐段/划词批注、语音镜像、附件与结构化汇总发送 |
| **记** | [**seen-it**](https://github.com/sptang2027/seen-it) | 给 AI 用的本机媒体与文档记忆库，看过的内容不再反复重抓省 Token |
| **底座** | [**agy-plus**](https://github.com/sptang2027/agy-plus) | 可选 Antigravity 桌面端中英文实时无损汉化与额度/上下文双环监测 |

---

## 架构与多桌面端路线图

`agent-mark` 将零 DOM 批注核心、通用交互界面与宿主桌面端适配器彻底分层，方便后续快速扩展到更多桌面端：

```text
agent-mark/
├── src/
│   ├── core/annotator-core.js         # 纯 JS 零 DOM 核心：排序、精简定位、提示词组装、解析与存储
│   ├── ui/annotator-ui.js             # 通用 UI 交互层：右侧面板、段下微条、语音镜像、4 主题与适配器接口
│   └── adapters/
│       └── antigravity/               # Antigravity 桌面版适配器（零改包回环 CDP）
│           ├── overlay-entry.js       # 独立 window.__agentMark* 运行入口与中性联动桥
│           ├── relaunch-lock.mjs      # 跨进程防双重启锁（45s TTL + .reap 原子回收）
│           ├── apps.mjs / targets.mjs # 进程树识别与回环白名单校验
│           └── cdp-daemon.mjs / cli.mjs
├── tools/build.mjs                    # 零依赖构建脚本（SHA-256 指纹 am-ag-<12>，支持 --check）
├── mac/                               # LaunchAgent 与安装 / 更新 / 卸载脚本
└── tests/                             # Node.js 22 原生回归测试套件
```

### 多桌面端支持规划

| 桌面客户端 | 顺位 / 状态 | 技术核实结论 |
| --- | --- | --- |
| **Antigravity 桌面版**（macOS） | ✅ 已完整支持（v1.0） | 零改包事件驱动回环 CDP；完整支持逐段/划词、嵌套列表、语音镜像、附件与 `agent-finder` 自动联动 |
| **DeepSeek Harness 桌面版** | 🔜 第一顺位 | 已核实 Electron 44 运行时，零改包 CDP 接入可行性高，直接对接 `src/adapters/` 适配器边界 |
| **Codex 桌面版**（`/Applications/ChatGPT.app`） | 🔜 第二顺位 | 已核实 Chromium 159 运行时，需在运行态进一步验证调试目录守卫后再发布适配器 |

> **边界说明**：`agent-mark` 聚焦具备长文富文本渲染能力的桌面端 GUI 客户端，**不做 Claude 与纯 CLI 客户端**。

---

## 隐私与安全

- **100% 本机运行**：所有暂存批注、外观偏好与附件均停留在你本机（`localStorage` + 内存 `File` 引用），零联网请求、零埋点上报。
- **仅回环 CDP 通信**：调试连接严格限定在 `127.0.0.1` 且校验端口与目标白名单，绝不注入外部网页。
- **零外部依赖**：纯 Node.js 22+ 原生能力构建，无需 `npm install`。

---

## 安装方式

- **环境要求**：macOS 13+、Node.js 22+、已安装 `Antigravity.app`

### 方式一：命令行安装（推荐）

```bash
cd ~
git clone https://github.com/sptang2027/agent-mark.git
cd agent-mark
chmod +x mac/install.sh Install-Agent-Mark.command Update-Agent-Mark.command Uninstall-Agent-Mark.command
./mac/install.sh
```

> 请克隆到用户主目录下的固定位置（不要放 `/tmp`），开机自启服务会直接引用该路径。

### 方式二：双击安装
双击根目录 **`Install-Agent-Mark.command`**（如 macOS 提示未识别开发者，右键 → 打开即可）。

### 方式三：交给 AI Agent 安装
把仓库地址发给你的编程 Agent：

> 帮我安装 https://github.com/sptang2027/agent-mark ，按仓库里的 `AGENTS.md` 执行即可。

### 冷启动自动重开一次属正常现象
受 macOS「不可能三角」（零改包保签名、保留原图标、冷启动不重开最多满足两项）限制，本工具优先保住原厂签名与原图标；点击原图标冷启动时，守护进程会在 3~10 秒内自动带 `--remote-debugging-port=0` 重开一次并完成挂载。

---

## 跨插件共生与无损迁移

- **与 `agent-finder` 自动联动**：对外暴露中性联动桥 `window.__agentMarkBridge`（`{ isPanelOpen, addExternalNote, getUiTheme, getLang, setUiTheme, version: '1' }`），并在未注册旧桥时自动挂载 `window.__agAnnotatorBridge` 兼容别名，新旧版 `agent-finder` 搜索结果都会自动显示一键加批注入口。
- **老用户暂存零丢失**：首次运行自动兼容读取 `agZhAnnotations:<conversationId>` 历史批注草稿、`agZhAnnotQuoteModeV2` 引用模式和 `agZhUiThemeV1` 主题偏好，平滑迁移不丢数据。
- **独立归属防误删**：所有自有根节点打 `data-agent-mark-own="1"`（同时保留 `data-ag-zh-ui="1"` 免翻译标记），隐藏原文打 `data-agent-mark-raw-hidden="1"`（兼容保留 `data-ag-annot-raw-hidden="1"`）；热更新只清理自有节点，绝不误删其他插件界面。
- **共享冷启动锁**：复用 `${os.tmpdir()}/antigravity-cdp-relaunch-desktop.lock`（45 秒 TTL + `.reap` 原子清理 + 二次核验），与 `AGY Plus`、`agent-finder` 同时运行时绝不会触发双重启。

---

## 常用命令与开发

| 操作 | 命令 | 双击快捷方式 |
| --- | --- | --- |
| 只读查看状态 | `node mac/bin/agent-mark.js --status` | — |
| 安装 | `./mac/install.sh` | `Install-Agent-Mark.command` |
| 更新 | `./mac/update.sh` | `Update-Agent-Mark.command` |
| 卸载 | `./mac/uninstall.sh` | `Uninstall-Agent-Mark.command` |
| 检查后台服务 | `launchctl list \| grep agent-mark` | — |

```bash
node tools/build.mjs                               # 构建 mac/bin/overlay.generated.mjs
node tools/build.mjs --check                       # 校验构建产物与源码完全同步
node --test --test-timeout=30000 tests/*.test.mjs  # 运行全部回归测试
```

## 开源许可

采用 [MIT 协议](./LICENSE) 开源；非官方社区项目，与 Google、DeepSeek 或 OpenAI 无关。
