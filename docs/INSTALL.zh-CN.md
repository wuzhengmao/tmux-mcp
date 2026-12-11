# 安装说明（DSH + Claude Code）

在一台新机器上装好 tmux-mcp，让 **DeepSeek Harness（DSH）** 与 **Claude Code（CC）**
都能通过 `mcp__tmux__*` 工具在真实终端里承载长任务。

两个插件各自自带 `runtime/tmux-mcp-server.cjs`（esbuild 单文件，零外部依赖），
**不需要**安装全局 `tmux-mcp`，**不需要** Python / venv / pip，首次启动也**不联网**。
升级插件就是升级内置 MCP server。

---

## 目录

1. [前置条件](#1-前置条件)
2. [安装 DSH 插件](#2-安装-dsh-插件)
3. [安装 Claude Code 插件](#3-安装-claude-code-插件)
4. [验证清单](#4-验证清单)
5. [Windows / WSL](#5-windows--wsl)
6. [`--via` 与 `--tmux-bin`](#6---via-与---tmux-bin)
7. [升级](#7-升级)
8. [卸载](#8-卸载)
9. [常见问题](#9-常见问题)
10. [从源码开发](#10-从源码开发)

---

## 1. 前置条件

| 组件 | 要求 | 检查 |
| --- | --- | --- |
| Node.js | DSH 插件：22.19+ 或 24+；CC 插件：20+ | `node -v` |
| tmux | 3.x（Linux / macOS / WSL） | `tmux -V` |
| WSL | 仅 Windows 需要，且 WSL 内装 tmux | `wsl -e bash -lc 'tmux -V'` |
| Termius | 可选但推荐；tmux 任务通常放在 Termius tab 里 | — |

**Windows 没有原生 tmux。** 所有 tmux 命令都必须在 WSL 里执行；
两个插件在 `win32` 上会自动给 MCP server 加 `--via=wsl`，用户不需要手写。

如果 WSL 里没有 tmux：

```powershell
wsl -e sudo apt update
wsl -e sudo apt install -y tmux
```

如果 tmux 不在 PATH（自编译、放在非标准目录），用 `--tmux-bin` 或
`TMUX_MCP_TMUX_BIN` 指定绝对路径，见第 6 章。

---

## 2. 安装 DSH 插件

### 2a. npm 安装（推荐）

`--profile` 必须指定，值是你平时启动 DSH 用的 profile 名（未显式指定时通常是 `web`）：

```bash
dsh plugin --profile web add dsh-tmux-mcp@0.1.1
```

装完**重启 DSH**（或重载 profile）。插件会自动：

- 注册 `tmux-remote-ops` skill；
- 注册常驻 tmux 约定（系统提示段）；
- 校验包内 runtime 后注册 `tmux` MCP server（`mcp__tmux__*`）。

### 2b. 本地插件目录（开发 / 离线）

本地目录安装不会自动跑 npm 生命周期，先在插件目录生成 runtime / SKILL / POLICY：

```bash
cd <tmux-mcp 仓库>/plugins/deepseek-harness
npm run sync
dsh plugin --profile web add "file:<tmux-mcp 仓库>/plugins/deepseek-harness"
```

也可以在 DSH 界面用 **Plugins → Add plugin** 选择该目录。

> 本包替换旧的手工「配置型」`dsh-tmux-mcp`（只有 `cordis.patch.yml`，把全局
> `tmux-mcp` bin 接进 DSH）。两者都注册 `tmux` 会冲突：先卸载旧包，再装这个。

排障日志：`$DSH_HOME/logs/tmux-mcp.log`（Windows 一般是
`C:\Users\<你>\.dsh\logs\tmux-mcp.log`）。

---

## 3. 安装 Claude Code 插件

### 3a. 从 marketplace 安装（推荐）

marketplace 条目指向本仓库内的 `plugins/claude-code`，安装时直接复制仓库内容，
**不依赖 npm 发布**。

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

CLI 等价命令（可脚本化）：

```bash
claude plugin marketplace add <tmux-mcp 仓库目录>
claude plugin install tmux-mcp@tmux-mcp
```

装完**重开会话**（或 `/reload-plugins`）。插件会自动：

- 发现 `skills/tmux-remote-ops/SKILL.md`；
- SessionStart 钩子注入 `POLICY.md` 并校验 runtime；
- 通过 `.mcp.json` 启动 `tmux` MCP server。

### 3b. 本地加载（开发调试）

```bash
cd <tmux-mcp 仓库>/plugins/claude-code
npm run sync          # 生成 runtime / skills / POLICY.md 副本
claude --plugin-dir <tmux-mcp 仓库>/plugins/claude-code
```

排障日志：`~/.claude/tmux-mcp/logs/launch.log`（可用 `TMUX_MCP_DATA_HOME` 换根目录）。

### 3c. 放行工具权限

插件不能替用户授予工具权限。往 `~/.claude/settings.json` 加：

```json
{
  "permissions": {
    "allow": ["mcp__tmux__*"]
  }
}
```

不加这一步，headless 模式下 CC 会静默拒绝每一个 tmux 调用，报
`haven't granted it yet`。

### 3d. 与手工注册冲突

如果之前手工注册过 `tmux`：

```bash
claude mcp remove tmux
rm -rf ~/.claude/skills/tmux-remote-ops
```

否则 `claude mcp list` 可能报 `Conflicting scopes`，两份 skill 也会重复。

---

## 4. 验证清单

| # | 检查 | 期望 |
| --- | --- | --- |
| 1 | `tmux -V`（Windows：`wsl -e tmux -V`） | 3.x |
| 2 | DSH 重启后，会话里出现 `mcp__tmux__*` | 13 个工具 |
| 3 | DSH 里调 `mcp__tmux__list-sessions` | 返回 JSON 数组（无 session 时可能是空/报 no server） |
| 4 | CC `/mcp` 里 `tmux` | connected |
| 5 | CC 里 `ToolSearch "tmux"` 后调 `list-sessions` | 正常返回 |
| 6 | 本机建一个测试 session 后 `execute-command` 跑 `printf 'a\nb\n'`，再 `get-command-result` | 输出包含 `a`、`b`，顺序正确 |

第 6 条是「丢首行」bug 的回归检查：**两行输出必须两行都在。**

---

## 5. Windows / WSL

- 本机 tmux 只在 WSL 里；插件在 `win32` 上自动加 `--via=wsl`，内部执行 `wsl tmux ...`。
- PowerShell / cmd tab 里**不要直接敲 `tmux`**，会 `not recognized`。
- 手工验证：

```powershell
wsl -e bash -lc "command -v tmux || echo NO_TMUX"
wsl -e tmux list-sessions
```

- 路径用 WSL 视角：`C:\work` → `/mnt/c/work`。
- WSL 里没 tmux → `wsl -e sudo apt install -y tmux`。
- 没有 WSL → 安装 WSL，或只用远程 Linux 主机上的 tmux。

---

## 6. `--via` 与 `--tmux-bin`

MCP server 的运行前缀有三种来源，优先级 **CLI > 环境变量 > 平台自动判断**：

| CLI | 环境变量 | 取值 | 结果 |
| --- | --- | --- | --- |
| `--via` | `TMUX_MCP_VIA` | `auto` | Windows → `wsl tmux`；其它 → `tmux` |
| `--via` | `TMUX_MCP_VIA` | `native` | `tmux` |
| `--via` | `TMUX_MCP_VIA` | `wsl` | `wsl tmux` |
| `--tmux-bin` | `TMUX_MCP_TMUX_BIN` | 路径 | 直接执行该文件 |

- `--tmux-bin` **优先于** `--via`，两者同时给出时按 `--tmux-bin` 走。
- `--tmux-bin` 是「可执行文件覆盖」，不会再自动加 `wsl` 前缀。Windows 上要指定
  WSL 里的 tmux 时，建议用 `--via=wsl`；确实要绝对路径时写 WSL 路径并在 WSL 里执行。
- 插件场景：DSH 可在插件 config 里设 `via` / `shellType`；CC 可用环境变量
  `TMUX_MCP_VIA` / `TMUX_MCP_TMUX_BIN`。
- `--shell-type`（`bash` / `zsh` / `fish`）只影响结束标记取 `$?` 还是 `$status`。
  插件可通过 `TMUX_MCP_SHELL_TYPE` 透传。

---

## 7. 升级

| 安装方式 | 怎么升级 |
| --- | --- |
| DSH npm 插件 | `dsh plugin --profile web update dsh-tmux-mcp`，或 `dsh plugin --profile web add dsh-tmux-mcp@<新版本>`，然后重启 DSH |
| DSH 本地插件目录 | `git pull`，重启 DSH |
| CC marketplace | `/plugin marketplace update tmux-mcp` → `/plugin update tmux-mcp@tmux-mcp`，然后重开会话 |
| CC 本地加载 | `git pull`，在插件目录跑 `npm run sync`，重启 CC |

**升级插件即升级内置 MCP server。** runtime 单文件随 npm 包发布；
插件启动时会校验版本戳与 sha256，版本分叉会给出明确错误，而不是悄悄跑旧代码。

版本关系：

- MCP server：根 `package.json` 的 `version`（当前 0.2.2）；
- 插件：自己的 `version`（当前 0.1.1）加 `tmuxMcpVersion`（当前 0.2.2）。
- 发新插件时两者要同步：先 `npm run bundle`，再 bump 根版本与插件 `tmuxMcpVersion`。

---

## 8. 卸载

```bash
# DSH
dsh plugin --profile web remove dsh-tmux-mcp

# Claude Code（插件）
/plugin uninstall tmux-mcp@tmux-mcp

# Claude Code（手工注册）
claude mcp remove tmux
```

然后重启对应客户端。插件卸载不会删除 tmux 里的 session，也不会残留 venv
（本来就没有 venv）；日志文件可以手动删除：

- DSH：`$DSH_HOME/logs/tmux-mcp.log`
- CC：`~/.claude/tmux-mcp/logs/launch.log`

---

## 9. 常见问题

**插件装了，但工具列表里没有 `mcp__tmux__*`**

1. DSH 必须**重启**（单进程，插件只在启动时加载）；CC 要重开会话或 `/reload-plugins`。
2. 看日志：
   - DSH：`$DSH_HOME/logs/tmux-mcp.log`，找 `已注册 MCP 服务器`；
   - CC：`~/.claude/tmux-mcp/logs/launch.log`，找 `运行时已就绪`。
3. 日志里 `找不到 MCP 运行时文件` → 安装包不完整，重新安装。
4. `版本 ... 与插件声明的 tmuxMcpVersion ... 不一致` → 重新安装，不要手工替换 runtime。
5. `没有找到 mcpManager 服务` → DSH profile 里缺 MCP manager，把日志报给插件作者。
   若日志里紧跟着出现 `mcpManager 在等待 N 次后出现`，说明只是装载顺序靠后，属正常情况。

**改了插件源码，重启后行为没变**

`dsh plugin add` 是把插件目录**复制**进 `$DSH_HOME/profiles/<profile>/node_modules/`（pnpm
的 file: 依赖），不是软链。改完源码必须重新执行一次安装命令刷新副本，再重启 DSH：

```bash
cd <tmux-mcp 仓库>/plugins/deepseek-harness && npm run sync
dsh plugin --profile web add "file:<tmux-mcp 仓库>/plugins/deepseek-harness"
```

CC 插件从 marketplace 安装的同样是副本，改完源码要重装或更新 marketplace。

**Windows 报 `wsl` 不存在 / `WSL 里没有安装 tmux`**

- 先装 WSL，再 `wsl -e sudo apt install -y tmux`。
- 或者只用远程 Linux 主机，不要在本机跑 tmux。

**`--via` / `--tmux-bin` 怎么用**

- 普通 Linux/macOS：不用传，默认 `native`。
- Windows：默认 `auto` 已经等价于 `wsl`；显式写 `--via=wsl` 也可以。
- tmux 不在 PATH：`--tmux-bin /opt/tmux/bin/tmux`，或设 `TMUX_MCP_TMUX_BIN`。
- 两者同时给：`--tmux-bin` 优先。

**`get-command-result` 一直 pending**

命令可能在等输入（密码、确认提示），或掉进了交互程序。先 `capture-pane` 看画面，
不要盲目重发；交互程序改用 `rawMode` / `noEnter`。

**`Command output could not be captured properly`**

输出超过 1000 行，开始标记被挤出捕获窗口。把输出重定向到文件，再用 `tail` / `grep`
分段读取。

**`no server running`**

tmux server 没启动。`create-session` 或 `tmux new-session -A -d -s agent` 会拉起它。

**CC 报 `haven't granted it yet`**

少了第 3c 节的 `permissions.allow`。这是权限拒绝，不是连接失败。

**`claude mcp list` 报 `Conflicting scopes`**

手工注册和插件都提供了 `tmux`。删掉手工那份：`claude mcp remove tmux`。

---

## 10. 从源码开发

```bash
cd /home/wuzm/git/tmux-mcp
npm install
npm run build       # tsc -> build/
npm test            # 构建 + node --test
npm run bundle      # esbuild -> runtime/tmux-mcp-server.cjs
npm run probe       # initialize + tools/list，断言 13 个工具
npm run smoke       # 真实 tmux：建临时 session -> 执行 -> 取结果 -> 清理
```

两个插件：

```bash
cd plugins/deepseek-harness && npm run verify
cd plugins/claude-code      && npm run verify
```

`verify` = 语法检查 + 单测 + `sync:check`（runtime / SKILL / POLICY 必须与仓库根
逐字节一致）。改完根目录的 `src/`、`skills/` 后，先在根目录 `npm run bundle`，
再跑插件 `npm test`（`pretest` 会自动同步副本）。