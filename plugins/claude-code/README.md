# cc-tmux-mcp · Claude Code 插件

把 [tmux-mcp](https://github.com/wuzhengmao/tmux-mcp) 接进 Claude Code 的**插件包**。
装一次，三样东西一起到位：

| 得到什么 | 怎么来的 |
| --- | --- |
| `tmux-remote-ops` skill | 包内 `skills/tmux-remote-ops/SKILL.md`，随插件自动发现 |
| 常驻 tmux 约定 | 包内 `POLICY.md`，SessionStart 钩子通过 `additionalContext` 注入，每轮都在；不依赖 skill 命中或 `AGENTS.md` |
| `tmux` MCP 服务器（`mcp__tmux__*` 工具） | `.mcp.json` 注册 stdio server；启动器校验包内单文件 runtime 后直接 spawn |

**不需要**手动跑 `claude mcp add`，**不需要** venv / Python / pip，**不需要**联网。
MCP server 由 esbuild 打成 `runtime/tmux-mcp-server.cjs`（CJS 单文件，零外部依赖），随插件分发；
`SKILL.md`、`POLICY.md` 由 `scripts/sync-runtime.mjs` 从仓库源文件同步进包，与源文件逐字节一致
（`npm run sync:check` 会校验）。

## 安装

### 从 marketplace 安装（推荐）

marketplace 条目指向本仓库内的 `plugins/claude-code`，安装时直接复制仓库内容，
不依赖 npm 发布。

从本地仓库目录安装：

```
/plugin marketplace add <tmux-mcp 仓库目录>
/plugin install tmux-mcp@tmux-mcp
```

或从 GitHub 安装（仓库已推到 GitHub 时）：

```
/plugin marketplace add wuzhengmao/tmux-mcp
/plugin install tmux-mcp@tmux-mcp
```

升级时先更新 marketplace，再更新插件：

```
/plugin marketplace update tmux-mcp
/plugin update tmux-mcp@tmux-mcp
```

### 本地开发

本地加载前先生成 runtime 与 skill 副本：

```bash
cd plugins/claude-code
npm run sync
claude --plugin-dir <tmux-mcp 仓库>/plugins/claude-code
```

装完**重开会话**（或 `/reload-plugins`），`mcp__tmux__*` 与 skill 才会出现在会话里。
MCP 服务器在插件加载后由 Claude Code 拉起；runtime 是本地单文件，启动是秒级的。

## 前置条件

1. **Node.js 20+**：`node` 必须在 PATH 上。启动器与 hook 都靠它执行；
   Claude Code 用 npm 安装时天然满足，原生安装且系统没有 Node 时需要另装。
2. **tmux 3.x**：
   - Linux / macOS：`tmux -V` 有输出。
   - Windows：tmux 在 WSL 里；`wsl -e bash -lc 'tmux -V'` 有输出。
     没有就 `wsl -e sudo apt install tmux`。启动器在 `win32` 上自动加 `--via=wsl`。
3. tmux 不在 PATH 时设 `TMUX_MCP_TMUX_BIN` 指向绝对路径；它与 `--via` 同时给出时
   `TMUX_MCP_TMUX_BIN` 优先。

## 运行时校验

```
Claude Code 加载插件
 ├─ skill          → skills/ 目录自动发现，不依赖 runtime
 ├─ SessionStart   → node scripts/launch.mjs --check
 │                    ├─ 输出 POLICY.md 的 additionalContext（恰好一行 JSON）
 │                    └─ ensureRuntime：存在 / 非空 / 版本戳 / sha256 / Node >= 20
 └─ MCP server     → node scripts/launch.mjs
     └─ spawn(process.execPath, [runtime.cjs, ...(win32 ? ['--via=wsl'] : [])],
              { stdio: 'inherit', cwd: 包根,
                env: { ...process.env, TMUX_MCP_CLIENT: 'cc', ELECTRON_RUN_AS_NODE: '1' } })
```

- 校验失败时 `--check` 只记日志、仍以 0 退出，不阻塞会话；skill 不受影响。
- 正常启动分支不写 stdout；校验失败才以 1 退出，原因写进
  `<dataHome>/tmux-mcp/logs/launch.log`，`dataHome` 默认 `~/.claude`，
  可用 `TMUX_MCP_DATA_HOME` 覆盖。
- 升级插件即升级内置 MCP server，不需要单独装 `tmux-mcp`。

## 文件结构

```
plugins/claude-code/
├── .claude-plugin/plugin.json  # 插件清单
├── .mcp.json                   # tmux stdio server，指向启动器
├── skills/
│   └── tmux-remote-ops/SKILL.md   # 构建产物：从仓库 skills/ 同步
├── POLICY.md                   # 构建产物：从仓库 skills/ 同步
├── hooks/hooks.json            # SessionStart：注入约定并校验 runtime
├── lib/runtime.mjs             # 单文件 runtime 的存在性 / 版本戳 / sha256 / Node 校验
├── scripts/launch.mjs          # 自举校验 + spawn runtime
├── scripts/sync-runtime.mjs
├── runtime/tmux-mcp-server.cjs # 构建产物：从仓库根同步
├── tests/                      # node:test，全部离线
├── LICENSE
└── README.md
```

`runtime/`、`skills/.../SKILL.md` 与 `POLICY.md` 由 `scripts/sync-runtime.mjs` 从仓库源文件生成：
`npm test`、`npm pack` 和 `npm publish` 前都会自动同步，所以发布出去的 tarball
始终与源文件逐字节一致。本地用 `--plugin-dir` 加载前先跑一次 `npm run sync`。

改完源文件后跑：

```bash
npm run verify        # 语法检查 + 副本一致性 + 全部单测
```

## 与手工安装的关系

如果之前手工注册过 `tmux`：

- **删掉旧的 MCP 注册**：`claude mcp remove tmux`。否则同名 server 会冲突
  （`claude mcp list` 会报 `Conflicting scopes`），哪一边的工具生效取决于加载顺序。
- **删掉手工 skill**：`~/.claude/skills/tmux-remote-ops/`。插件已自带同名 skill，两份共存会重复。
- `~/.claude/settings.json` 里的 `permissions.allow: ["mcp__tmux__*"]` 仍然需要保留——
  插件不能替用户授予工具权限。

## 排障

校验过程的每一步都同时写入 `<HOME>/.claude/tmux-mcp/logs/launch.log`：

```
2026-12-11T... 已注入 SessionStart additionalContext chars=...
2026-12-11T... 运行时校验通过：version=0.2.2 node=24.22.3
2026-12-11T... 运行时已就绪：.../runtime/tmux-mcp-server.cjs version=0.2.2
```

| 现象 | 原因与处理 |
| --- | --- |
| 工具列表里没有 `mcp__tmux__*` | 先看上面的日志；`/mcp` 里 `tmux` 应为 connected。插件装完要重开会话或 `/reload-plugins` |
| 日志里 `找不到 MCP 运行时文件` | 安装包不完整。重新安装插件；本地开发先 `npm run sync` |
| `版本 ... 与插件声明的 tmuxMcpVersion ... 不一致` | runtime 与插件版本分叉。重新安装，不要手工替换 runtime |
| `sha256 不一致` | 文件损坏，或换行符被工具改写。重新安装；仓库侧保持 `.gitattributes` 的 `-text` 规则 |
| `需要 Node.js 20+` | 升级 Node 后重开会话 |
| `WSL 里没有安装 tmux` | 在 WSL 里 `sudo apt install tmux` |
| `找不到 wsl` | Windows 未安装 WSL；安装后重试，或改用远程 Linux 主机 |
| 提示 `haven't granted it yet` | 这是权限拒绝，不是连接失败；把 `mcp__tmux__*` 加进 `permissions.allow` |

## 发布

插件发布到公网 npm（包名 `cc-tmux-mcp`）。仓库的 `.github/workflows/publish.yml`
只配置了 `workflow_dispatch`，**只支持手动触发**。

1. 根目录 `npm run bundle` 生成新的 runtime，并 bump 根 `package.json` 版本。
2. 同步 bump `plugins/claude-code/package.json` 的 `tmuxMcpVersion`；需要发新插件版本时
   再 bump `version`，并同步 `.claude-plugin/plugin.json` 与根 `.claude-plugin/marketplace.json`
   里的版本（单测会校验它们一致）。
3. GitHub 仓库页面 → **Actions** → **Publish to npm** → **Run workflow**，
   `package` 选 `claude-code`（或 `both`），再选 dist-tag（`latest` / `next`）。

`npm publish` 会依次触发 `prepublishOnly` → `npm run verify`（`check && test && sync:check`）
和 `prepack` → 同步 runtime / SKILL / POLICY，所以干净 checkout 也能直接发布。
workflow 用 `--provenance` 发布，依赖 `package.json` 的 `repository` 字段。

`NPM_TOKEN` 必须是 npm 的 **Automation** token，或勾选了 **Bypass 2FA** 的 Granular token；
普通 token 在账号开了 2FA 时会 403。

## 卸载

```
/plugin uninstall tmux-mcp@tmux-mcp
```

runtime 随插件删除，不残留 venv 或用户数据。tmux 里的 session 由用户自己管理，
卸载插件不会动它们。

## 许可

MIT，见 [LICENSE](./LICENSE)。