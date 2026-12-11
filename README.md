# Tmux MCP Server

Model Context Protocol server that enables Claude Desktop to interact with and view tmux session content. This integration allows AI assistants to read from, control, and observe your terminal sessions.

> 本仓库是 [`nickgnd/tmux-mcp`](https://github.com/nickgnd/tmux-mcp) 的 fork，
> 在保留上游 MCP server 形态（npm 包名仍是 `tmux-mcp`）的前提下，修复了
> `get-command-result` 丢首行的确定性 bug，新增了不经过 shell 的执行层与 WSL 支持，
> 并附带 DeepSeek Harness / Claude Code 两个插件和一份中文 skill。

## 本 fork 的改动

### 修复

- **`get-command-result` 丢真实输出第一行**：原实现先 `trim()` 再砍掉
  `indexOf('\n') + 1`，导致 ≥2 行的输出必然少第一行。现在标记定位、退出码提取、
  正文裁剪全部集中到纯函数 `src/output.ts` 的 `parseCommandOutput()`，只去掉标记行
  自身，不丢任何真实输出行；兼容 CRLF，空输出返回 `''`，标记缺失或顺序颠倒返回 `null`。
- **执行层不再拼 shell 字符串**：`executeTmux` 从 `exec('tmux ' + command)` 改为
  `execFile('tmux', [...args])`，参数原样传递。`%`、引号、`$`、分号在 Windows cmd /
  PowerShell / 复杂命令下都不会再被系统 shell 解析或转义。
- **`execute-command` 的文本发送**：改为 `send-keys -t <pane> -l -- <文本>` 加单独一次
  `send-keys -t <pane> Enter`；`noEnter` 的特殊键走 `send-keys -t <pane> -- <Key>`，
  普通字符走 `-l -- <char>`。不再手工转义单引号。
- **失败信息可读**：`wsl` / `tmux` 不存在时返回中文提示（含 Windows 需要 WSL 与
  `sudo apt install tmux` 的指引），不再只抛 `Command failed`。

### 新增

- **`--via` / `TMUX_MCP_VIA`**：`auto`（默认）/ `native` / `wsl`。
  `auto` 在 Windows 上用 `wsl tmux`，其它平台用本机 `tmux`。
- **`--tmux-bin` / `TMUX_MCP_TMUX_BIN`**：直接指定 tmux 可执行文件（非 PATH 安装）。
  与 `--via` 同时给出时 `--tmux-bin` 优先。
- **单文件 runtime**：`npm run bundle` 用 esbuild 把整个 server 打成
  `runtime/tmux-mcp-server.cjs`（CJS、零外部依赖、带版本戳与 sha256），随插件分发，
  不需要 `npm i -g tmux-mcp`，也不在首次启动时联网。
- **DSH 插件 `dsh-tmux-mcp`**、**Claude Code 插件 `cc-tmux-mcp`**，以及两者共享的
  中文 skill `skills/tmux-remote-ops/{SKILL.md,POLICY.md}`。
- 根目录 `test/` 单测、`scripts/smoke.mjs` 真实 tmux 冒烟、`scripts/probe.mjs` stdio 协议探针。

### 版本

- MCP server：`0.2.2`
- 插件：`dsh-tmux-mcp@0.1.2`、`cc-tmux-mcp@0.1.1`（各自 `package.json` 用
  `tmuxMcpVersion: "0.2.2"` 声明所打包的 MCP 版本，运行时校验会核对版本戳与 sha256）

## 插件安装与升级

两个插件都自带 `runtime/tmux-mcp-server.cjs`，**升级插件就是升级内置 MCP server**，
不需要单独安装或更新 `tmux-mcp`。

### DeepSeek Harness

```bash
# 从 npm 安装（固定版本）
dsh plugin --profile web add dsh-tmux-mcp@0.1.2

# 本地开发：先生成包内 runtime / SKILL / POLICY，再安装
cd plugins/deepseek-harness && npm run sync
dsh plugin --profile web add "file:<tmux-mcp 仓库>/plugins/deepseek-harness"
```

升级：

```bash
dsh plugin --profile web update dsh-tmux-mcp
# 或指定新版本
dsh plugin --profile web add dsh-tmux-mcp@<新版本>
```

装完**重启 DSH 或重载 profile**。插件会自动注册 `tmux` MCP server
（`mcp__tmux__*`）、`tmux-remote-ops` skill 与常驻约定，详见
[plugins/deepseek-harness/README.md](plugins/deepseek-harness/README.md)。

> 本包用于替换旧的手工「配置型」`dsh-tmux-mcp`（把全局 `tmux-mcp` bin 接进 DSH）。
> 两者都注册 `tmux` 会冲突，先卸载旧包再装这个。

### Claude Code

从本地仓库目录安装（无需先把包发布到 npm）：

```
/plugin marketplace add <tmux-mcp 仓库目录>
/plugin install tmux-mcp@tmux-mcp
```

或从 GitHub 安装（需先把本仓库推到 GitHub，`marketplace.json` 与插件目录都在仓库里）：

```
/plugin marketplace add wuzhengmao/tmux-mcp
/plugin install tmux-mcp@tmux-mcp
```

升级：

```
/plugin marketplace update tmux-mcp
/plugin update tmux-mcp@tmux-mcp
```

装完重开会话（或 `/reload-plugins`）。`.mcp.json` 注册 `tmux` stdio server，
SessionStart 钩子注入 `POLICY.md` 并校验 runtime；详见
[plugins/claude-code/README.md](plugins/claude-code/README.md)。

### 前置条件

- Node.js 22.19+ / 24+（DSH 插件）；Claude Code 插件要求 Node 20+。
- tmux 3.x。Windows 本机的 tmux 在 WSL 里：`wsl -e sudo apt install tmux`；
  插件在 `win32` 上自动加 `--via=wsl`。
- 完整安装、升级、卸载与排障见 [docs/INSTALL.zh-CN.md](docs/INSTALL.zh-CN.md)。

## Features

- List and search tmux sessions
- View and navigate tmux windows and panes
- Capture and expose terminal content from any pane
- Execute commands in tmux panes and retrieve results (use it at your own risk ⚠️)
- Create new tmux sessions and windows
- Split panes horizontally or vertically with customizable sizes
- Kill tmux sessions, windows, and panes

Check out this short video to get excited!

</br>

[![youtube video](http://i.ytimg.com/vi/3W0pqRF1RS0/hqdefault.jpg)](https://www.youtube.com/watch?v=3W0pqRF1RS0)

## Prerequisites

- Node.js 20+
- tmux installed and running
- Windows: tmux inside WSL（本机没有原生 tmux）

## Usage

### Configure Claude Desktop

Add this MCP server to your Claude Desktop configuration:

```json
"mcpServers": {
  "tmux": {
    "command": "npx",
    "args": ["-y", "tmux-mcp"]
  }
}
```

### MCP server options

You can optionally specify the command line shell you are using, if unspecified it defaults to `bash`.

```json
"mcpServers": {
  "tmux": {
    "command": "npx",
    "args": ["-y", "tmux-mcp", "--shell-type=fish"]
  }
}
```

The MCP server needs to know the shell only when executing commands, to properly read its exit status.

Command prefix options:

| CLI | 环境变量 | 取值 | 说明 |
| --- | --- | --- | --- |
| `--via` | `TMUX_MCP_VIA` | `auto` / `native` / `wsl` | `auto`：Windows 用 wsl，其它平台用 native |
| `--tmux-bin` | `TMUX_MCP_TMUX_BIN` | 可执行文件路径 | 直接指定 tmux；优先于 `--via` |
| `--shell-type` | — | `bash` / `zsh` / `fish` | 决定结束标记用 `$?` 还是 `$status` |

优先级：CLI > 环境变量 > 平台自动判断。

```json
"mcpServers": {
  "tmux": {
    "command": "npx",
    "args": ["-y", "tmux-mcp", "--via=wsl"]
  }
}
```

### 从源码构建

```bash
npm install
npm run build      # tsc -> build/
npm test           # 构建 + node --test
npm run bundle     # esbuild -> runtime/tmux-mcp-server.cjs（提交进 git）
npm run smoke      # 真实 tmux 冒烟（只操作自己创建并清理的 session）
npm run probe      # 对打包产物跑 initialize + tools/list
```

## Available Resources

- `tmux://sessions` - List all tmux sessions
- `tmux://pane/{paneId}` - View content of a specific tmux pane
- `tmux://command/{commandId}/result` - Results from executed commands

## Available Tools

- `list-sessions` - List all active tmux sessions
- `find-session` - Find a tmux session by name
- `list-windows` - List windows in a tmux session
- `list-panes` - List panes in a tmux window
- `capture-pane` - Capture content from a tmux pane
- `create-session` - Create a new tmux session
- `create-window` - Create a new window in a tmux session
- `split-pane` - Split a tmux pane horizontally or vertically with optional size
- `kill-session` - Kill a tmux session by ID
- `kill-window` - Kill a tmux window by ID
- `kill-pane` - Kill a tmux pane by ID
- `execute-command` - Execute a command in a tmux pane
- `get-command-result` - Get the result of an executed command

### `execute-command` / `get-command-result` 使用注意

- 默认模式会把命令包成 `echo "TMUX_MCP_START_<命令ID>"; <命令>; echo "TMUX_MCP_DONE_$?"`。
  每条命令的开始标记唯一，避免把上一条命令留在 scrollback 里的标记误认成本次结果。
  **不要用 heredoc**（`cat << EOF`）或其它多行结构；写文件用 `printf` / `echo` 或临时文件。
- 结果来自最近 1000 行面板内容；命令输出超过这个量时，开始标记可能被挤出，
  返回 `Command output could not be captured properly`。长输出请重定向到文件再分段读取。
- `get-command-result` 可能返回 `Status: pending`，轮询到 `completed` / `error` 为止。
- 交互程序（vim、less、REPL）用 `rawMode: true`；TUI 按键用 `noEnter: true`，
  之后用 `capture-pane` 看结果。
- 同一 pane 里旧命令的标记会留在 scrollback，解析只认最后一条命令的标记。

## License

MIT，见 [LICENSE.md](LICENSE.md)。