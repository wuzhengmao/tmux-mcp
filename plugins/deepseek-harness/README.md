# dsh-tmux-mcp

把 [tmux-mcp](https://github.com/wuzhengmao/tmux-mcp) 接进 DeepSeek Harness 的 **DSH Bundle**。
装一次，三样东西一起到位：

| 得到什么 | 怎么来的 |
| --- | --- |
| `tmux-remote-ops` skill | 包内 `SKILL.md`，装载时通过 `ctx.skills.register()` 同步注册 |
| 常驻 tmux 约定 | 包内 `POLICY.md`，装载时通过 `ctx.systemPrompt.section()` 注册为系统提示段，每轮都在；不依赖 skill 命中或 `AGENTS.md` |
| `tmux` MCP 服务器（`mcp__tmux__*` 工具） | 校验包内单文件 runtime 后，通过 `ctx.mcpManager.register()` 交给 DSH 托管 |

**不需要** `npm i -g tmux-mcp`，**不需要**在首次启动时联网装依赖，**不需要** Python。
MCP server 由 esbuild 打成 `runtime/tmux-mcp-server.cjs`（CJS 单文件，零外部依赖），
随 npm 包分发；`SKILL.md`、`POLICY.md` 由 `scripts/sync-runtime.mjs` 从仓库源文件同步进包，
与源文件逐字节一致（`npm run sync:check` 会校验）。

## 安装

```bash
# 从 npm 安装（推荐；固定版本，升级时改版本号）
dsh plugin --profile web add dsh-tmux-mcp@0.1.1

# 本地开发：先同步包内 runtime / SKILL / POLICY，再安装
cd plugins/deepseek-harness && npm run sync
dsh plugin --profile web add "file:<tmux-mcp 仓库>/plugins/deepseek-harness"
```

装完**重启 DSH**（或重载 profile），工具才会出现在会话里。

> 本包替代旧的手工「配置型」`dsh-tmux-mcp`（只有一个 `cordis.patch.yml`，把全局
> `tmux-mcp` bin 接进 DSH）。先卸载旧包，再装这个版本；两者都注册 `tmux` 会冲突。

## 前置条件

1. **Node.js 22.19+ 或 24+**（DSH 自身的运行环境）。
2. **tmux 3.x**：
   - Linux / macOS：`tmux -V` 有输出。
   - Windows：tmux 在 WSL 里；`wsl -e bash -lc 'tmux -V'` 有输出。
     没有就 `wsl -e sudo apt install tmux`。
3. Windows 上插件默认给 MCP server 加 `--via=wsl`，即内部执行 `wsl tmux ...`。
   如果 tmux 不在 PATH，设 `TMUX_MCP_TMUX_BIN` 指向 WSL 里的绝对路径，或用
   DSH 配置里的 `via` / `tmux-bin`（见下）。

## 运行时校验

```
apply()
 ├─ skill          → 同步注册，不依赖 runtime
 ├─ 常驻约定        → 有 systemPrompt 就注册，没有只 warn
 └─ bootstrap (后台)
     ├─ ensureRuntime(packageRoot)
     │   ├─ runtime/tmux-mcp-server.cjs 存在且非空
     │   ├─ 文件末尾版本戳 version == package.json 的 tmuxMcpVersion
     │   ├─ sha256(正文) == 戳里的 sha256
     │   └─ Node 主版本 >= 20
     └─ ctx.mcpManager.register('tmux', {
          transport: 'stdio',
          command: process.execPath,
          args: [<包内 runtime>, ...(Windows ? ['--via=wsl'] : [])],
          env: { TMUX_MCP_CLIENT: 'dsh', ELECTRON_RUN_AS_NODE: '1' },
          cwd: <包根>,
          ...
        })
```

- **零联网**：没有 venv、没有 `npm install`、没有 pip。
- **失败只降级**：runtime 缺失 / 版本分叉 / Node 过低 / 注册异常时写一条 warn 日志并保留 skill，
  绝不从 `apply` 抛出——否则插件行会变成 failed，连带 skill 一起失效。
- 卸载时：先标记已卸载（异步校验据此放弃注册），再 `abort`，最后撤 MCP 注册。
- `command` 用 `process.execPath`（当前跑 DSH 的 node），不依赖用户 PATH 上的 `node`；
  `ELECTRON_RUN_AS_NODE=1` 兼容 Electron 外壳。

## 配置项（可选）

`cordis.patch.yml` 默认不传 config。需要覆盖时可在宿主侧给插件加：

| 字段 | 作用 |
| --- | --- |
| `via` | `auto` / `native` / `wsl`，生成 `--via=<值>`；优先于环境变量 `TMUX_MCP_VIA` |
| `shellType` | `bash` / `zsh` / `fish`，生成 env `TMUX_MCP_SHELL_TYPE`，影响 `$?` / `$status` 取退出码 |
| `dshHome` | 诊断日志根目录，默认 `$DSH_HOME` 或 `~/.dsh` |

## 文件结构

```
plugins/deepseek-harness/
├── cordis.patch.yml      # bundle patch：insert 一行 Host 插件
├── package.json          # dsh.manifestVersion + dsh.bundle.patch + tmuxMcpVersion
├── lib/index.js          # apply：注册 skill、常驻约定 + 校验并注册 MCP
├── lib/runtime.mjs       # 单文件 runtime 的存在性 / 版本戳 / sha256 / Node 校验
├── lib/skill.mjs         # 解析 SKILL.md frontmatter
├── runtime/tmux-mcp-server.cjs  # 构建产物：从仓库根同步
├── SKILL.md              # ← skills/tmux-remote-ops/SKILL.md 的副本
├── POLICY.md             # ← skills/tmux-remote-ops/POLICY.md 的副本
├── scripts/sync-runtime.mjs
├── locale/{zh,en}.json   # 插件目录里的标题与简介
├── icon.svg
└── tests/                # node:test，全部离线
```

`runtime/` 是构建产物，不需要手动维护：`npm test`、`npm pack` 与 `npm publish` 前会自动执行
`scripts/sync-runtime.mjs`，从仓库根同步 runtime、SKILL.md 与 POLICY.md。
改完源文件后跑：

```bash
npm run verify        # 语法检查 + 副本一致性 + 全部单测
```

## 排障

校验过程的每一步都同时写入 `<DSH_HOME>/logs/tmux-mcp.log`（Windows 一般是
`C:\Users\<你>\.dsh\logs\tmux-mcp.log`），GUI 启动时看不到控制台输出，直接看这个文件：

```
2026-12-11T... bootstrap 开始 pid=... dshHome=... dshHomeEnv=undefined
2026-12-11T... runtime: 运行时校验通过：version=0.2.2 node=24.22.3
2026-12-11T... ctx.get('mcpManager') → McpServerManager register=true
2026-12-11T... 已注册 MCP 服务器
```

| 现象 | 原因与处理 |
| --- | --- |
| 工具列表里没有 `mcp__tmux__*` | 先看日志；已经 `已注册 MCP 服务器` 但本会话没有工具，说明工具清单在会话开始时已定好，新开会话即可 |
| 日志里 `找不到 MCP 运行时文件` | 安装包不完整。重新 `dsh plugin --profile web add dsh-tmux-mcp@0.1.1` |
| `运行时版本 ... 与插件声明的 tmuxMcpVersion ... 不一致` | runtime 与插件版本分叉。重新安装，不要手工替换 runtime |
| `sha256 不一致` | 文件损坏，或换行符被工具改写。重新安装；仓库侧请保持 `.gitattributes` 的 `-text` 规则 |
| `需要 Node.js 20+` | 升级 DSH 使用的 Node |
| `WSL 里没有安装 tmux` | 在 WSL 里 `sudo apt install tmux` |
| `找不到 wsl` | Windows 未安装 WSL；安装后重试，或改用远程 Linux 主机 |
| `没有找到 mcpManager 服务` | DSH profile 里没有 MCP manager 服务，把日志报给插件作者。若紧跟 `mcpManager 在等待 N 次后出现`，那只是装载顺序靠后，属正常 |
| 改了源码、重启后行为没变 | `dsh plugin add` 是把插件目录**复制**进 profile 的 `node_modules`，不是软链。改完源码要重新 `npm run sync` + 重新 add 一次，再重启 DSH |
| `server "tmux" is already configured` | 旧的手工 `mcpServers` 条目或旧的配置型插件占着同一个名字，先删掉那份 |

## 发布

插件发布到公网 npm（包名 `dsh-tmux-mcp`）。仓库里的 `.github/workflows/publish.yml`
只配置了 `workflow_dispatch`，**只支持手动触发**。

1. 根目录 `npm run bundle` 生成新的 runtime，并 bump 根 `package.json` 版本。
2. 同步 bump 插件 `package.json` 的 `tmuxMcpVersion`；需要发新插件版本时再 bump `version`。
3. 手动触发 workflow，`package` 选 `deepseek-harness`（或 `both`），再选 dist-tag。

`npm publish` 会依次触发 `prepublishOnly` → `npm run verify`（`check && test && sync:check`）
和 `prepack` → 同步 runtime / SKILL / POLICY，所以干净 checkout 也能直接发布。

## 卸载

```bash
dsh plugin --profile web remove dsh-tmux-mcp
```

runtime 随包删除，不残留任何用户数据。tmux 里的 session 由用户自己管理，卸载插件不会动它们。

## 许可

MIT，见 [LICENSE](./LICENSE)。