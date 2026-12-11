---
name: tmux-remote-ops
description: "用 tmux 在远端主机或本机承载长任务：SSH 会话、后台构建、日志跟踪、服务启停、并行验证。Use when a task needs tmux, long-running remote work over SSH, background sessions that outlive one command, or a Windows WSL-hosted tmux; also use with Termius when the user wants to watch the agent work in a real terminal tab."
---

# 用 tmux 承载远端与本机任务

这份技能解决一个具体问题：**命令要跑很久，但 Termius tab 只有一个，而正在看的界面不能一直被占住。**
答案是把任务放进 tmux：Termius tab 保持一个交互入口，tmux session 在后台承载多个任务，
每个任务一个 window，随时 `capture-pane` 看进度、`send-keys` 补输入。

## 适用环境

本技能同时供 **DeepSeek Harness（DSH）** 与 **Claude Code** 使用。正文只在三处依赖环境：

| | DSH | Claude Code |
| --- | --- | --- |
| 文件读写 | `ops_*` / `write` / `edit` | `Read` / `Write` / `Edit` / `Grep` / `Glob` |
| shell 工具 | `bash` / `pwsh` | `Bash` |
| tmux 工具前缀 | `mcp__tmux__*` | `mcp__tmux__*` |
| 主机 tab 前缀 | `dsh-` | `cc-` |

其余内容完全一致。两个客户端装的都是同一个 MCP server（`tmux-mcp@0.2.2`），
Windows 上插件会自动加 `--via=wsl`，不需要你手工改配置。

## 与 `termius-remote-ops` 的关系

两份技能叠加使用，职责不重叠：

| 技能 | 管什么 |
| --- | --- |
| `termius-remote-ops` | **连接与 tab 规范**：本机命令也走 Termius、`session_tag`、一主机一个主 tab、`run_on_host` / `claim_terminal` |
| 本技能 | **tab 里的任务怎么活**：tmux session/window 的创建、下发、取结果、清理 |

发生冲突时，tmux 规则是补充而不是替代：仍然要传 `session_tag`，仍然复用同一个 Termius tab，
只是在这个 tab 里用 tmux 把多个任务分到不同 window，而不是每件事新开一个 tab。

## 第一条命令：探测 tmux

连上任何一台主机（或本机 WSL）后，先探测再决定走哪条路：

```bash
command -v tmux || echo NO_TMUX
```

- 输出路径 → 走下面的 tmux 工作流。
- 输出 `NO_TMUX` → **不要**继续执行 tmux 命令；退回 Termius 的 `run_on_host` / `run_command`
  直接执行，并告诉用户安装方法：
  - Debian / Ubuntu：`sudo apt install tmux`
  - RHEL / Fedora：`sudo dnf install tmux`
  - macOS：`brew install tmux`
- Windows 本机的 tmux 在 WSL 里，探测要写成 `wsl -e bash -lc 'command -v tmux || echo NO_TMUX'`。

探测本身也走 Termius：

```
run_on_host(hosts="#142", command="command -v tmux || echo NO_TMUX")
```

## 一主机一个 Termius tab

用户明确要求：**同一个会话尽量只用一个 agent tab**。tmux 不能成为每任务新开 tab 的借口。

- 同一台主机永远先复用已有 tab：`claim_terminal` 接管已连接的 tab，`run_on_host` 复用同
  `session_tag` 的 tab。
- **不要**为了并行任务 `new_tab` 或反复 `open_local_tab`。并行由 tmux 的 window 承担。
- 只有两种情况值得开新 tab：老 tab 里正在跑前台程序且不能打断；用户明确要求隔离。
- 收尾时关掉本会话的额外 tab（`close_extra_tabs`），主 tab 保留，下个任务继续用。

一句话：**Termius tab 是「去那台机器的入口」，tmux 是「入口后面的一排工作台」。**

## 一主机一个 tmux session

session 名固定用 `agent`，幂等创建：

```bash
tmux new-session -A -d -s agent
```

- `-A`：已存在就复用，不报错。
- `-d`：创建后不 attach，把 Termius tab 留给用户。
- **一个任务一个 window**，不要一个任务一个 session，也不要动用户自己的 session。
- window 名用短横线小写，能看出任务：`build`、`test`、`log`、`svc`、`verify`。

创建任务 window：

```bash
tmux new-window -t agent -n build
```

或者直接让 window 跑一条命令（适合日志跟踪）：

```bash
tmux new-window -t agent -n log 'tail -f /var/log/app.log'
```

**不要在自己的 session 里执行 `tmux attach`。** 它会把 Termius tab 变成一个全屏 tmux 客户端，
占住唯一入口，后续 `run_command` 全都会打在 tmux 界面里。始终用非交互方式：

```bash
tmux capture-pane -p -t agent:build -S -200
tmux send-keys -t agent:build 'make -j4' Enter
```

## 本机 tmux：优先用 MCP 工具

Linux / macOS（以及 WSL 里的 tmux）优先使用 `mcp__tmux__*`，它们把 tmux 的参数解析、
ID 提取和输出裁剪都封装好了，不需要手工拼 `tmux` 命令。

### 完整调用顺序

**1. 找 session**

```
mcp__tmux__list-sessions()
```

返回形如：

```json
[{ "id": "$0", "name": "agent", "attached": false, "windows": 2 }]
```

也可以按名字找：

```
mcp__tmux__find-session({ "name": "agent" })
```

**2. 没有就创建（detached）**

```
mcp__tmux__create-session({ "name": "agent" })
```

**3. 找 window**

```
mcp__tmux__list-windows({ "sessionId": "$0" })
```

参数是 **session id**（`$0`），不是 session 名。返回里拿 window id（`@1`）。

**4. 找 pane**

```
mcp__tmux__list-panes({ "windowId": "@1" })
```

参数是 **window id**（`@1`），返回里拿 pane id（`%1`）。

**5. 下发命令**

```
mcp__tmux__execute-command({
  "paneId": "%1",
  "command": "make -j4"
})
```

返回文本里有：

```
tmux://command/<commandId>/result
```

**6. 轮询结果**

```
mcp__tmux__get-command-result({ "commandId": "<commandId>" })
```

- `Status: pending`：命令还在跑，等 1~3 秒再查，不要立刻判定失败。
- `Status: completed`：`--- Output ---` 后面是完整输出。
- `Status: error`：看 `Exit code` 与输出。
- 返回 `Command output could not be captured properly`：标记被挤出捕获窗口，或命令还在启动，
  用 `capture-pane` 直接看面板。

**7. 随时看面板（长任务、交互程序）**

```
mcp__tmux__capture-pane({ "paneId": "%1", "lines": "200" })
```

`lines` 是字符串；需要颜色时加 `"colors": true`。

### `execute-command` 的限制

- **输出上限**：结果来自最近 1000 行面板内容。超过这个量，开始标记可能被挤出，
  于是拿不到「完整输出」。长输出请重定向到文件，再分段 `tail` / `grep`。
- **不支持 heredoc**：默认模式会把命令包成
  `echo "TMUX_MCP_START_<命令ID>"; <命令>; echo "TMUX_MCP_DONE_$?"`。
  `cat << EOF` 这类多行结构会和包装冲突。写文件用：
  - `printf 'line1\nline2\n' > file`
  - `echo 'line' >> file`
  - 先写临时文件再执行
- **不要运行等待 stdin 的命令**（`read`、`passwd`、未加 `-y` 的安装器）。它们会一直 pending。
- 交互程序用 `rawMode: true` 或 `noEnter: true`。这两种模式不做状态跟踪，
  执行后用 `capture-pane` 看结果。
- `noEnter` 适合 TUI：方向键用 `Up` / `Down`，退出用 `Escape`，普通字符逐字发送。

### 本机没有 MCP 时的备用路径

如果 `mcp__tmux__*` 不可用（插件未装、工具未加载），退回 Termius 本机 tab 执行等价命令：

```
open_local_tab() → run_command("tmux new-session -A -d -s agent")
                 → run_command("tmux send-keys -t agent 'make' Enter")
                 → run_command("tmux capture-pane -p -t agent -S -200")
```

`run_command` 拒绝多行；多行的 tmux 编排用 `run_script`。

## Windows 本机：tmux 在 WSL 里

Windows 上没有原生 tmux。所有 tmux 命令都必须经过 WSL：

```powershell
wsl -e bash -lc "command -v tmux || echo NO_TMUX"
wsl -e tmux new-session -A -d -s agent
wsl -e tmux new-window -t agent -n build
wsl -e tmux send-keys -t agent:build 'make -j4' Enter
wsl -e tmux capture-pane -p -t agent:build -S -200
```

规则：

- **PowerShell / cmd tab 里不要直接敲 `tmux`**，会得到 `not recognized`。
- 插件提供的 MCP server 在 `win32` 上已经自动加 `--via=wsl`，即内部执行
  `wsl tmux ...`；用户不需要手工配。
- WSL 里没装 tmux 时，MCP 返回的错误会提示 `WSL 里没有安装 tmux`。
  在 WSL 终端执行 `sudo apt install tmux`，然后重试。
- tmux 可执行文件不在 PATH（例如自编译）时，用 `--tmux-bin` 指定绝对路径，
  或设环境变量 `TMUX_MCP_TMUX_BIN`；它与 `--via` 同时给出时 `--tmux-bin` 优先。
- 路径要写 WSL 视角的路径（`/home/you/...`），不是 `C:\...`。在 `C:\` 盘上操作时用 `/mnt/c/...`。

## 多任务共享一个 tab 的典型编排

### 长构建 + 继续排查

主 window 继续看代码/日志，构建放后台 window：

```bash
tmux new-window -t agent -n build
tmux send-keys -t agent:build 'npm run build' Enter
```

之后随时：

```bash
tmux capture-pane -p -t agent:build -S -100
```

构建期间在同一个 Termius tab 里继续 `run_command` 做别的检查——两边互不打断。

### 日志跟踪

```bash
tmux new-window -t agent -n log 'tail -f /var/log/app.log'
```

需要时抓一段，而不是一直占着屏幕：

```bash
tmux capture-pane -p -t agent:log -S -200 | grep -i error
```

日志量大时先在远端裁剪再带回，避免撑爆上下文。

### 服务启停

```bash
tmux send-keys -t agent:svc 'npm start' Enter
tmux capture-pane -p -t agent:svc -S -50
```

停服务：

```bash
tmux send-keys -t agent:svc C-c
```

**发 `C-c` 或 kill 进程前先问用户**——这可能正在处理线上请求。确认后再发。

### 并行验证

一个 session、多个 window，各自跑一条验证：

```bash
tmux new-window -t agent -n verify-api  'curl -fsS http://127.0.0.1:8080/health'
tmux new-window -t agent -n verify-db   'pg_isready'
tmux new-window -t agent -n verify-logs 'grep -c ERROR /var/log/app.log'
```

然后分别 `capture-pane` 取结果。不要让每条验证各占一个 Termius tab。

## 禁止与安全

- **不要执行 `tmux kill-server`**。它会杀掉这台机器上所有人的所有 session。
- **不要动用户自己的 session**：本机通常有 `0`、`work` 之类用户命名；远端可能有别人的。
  只操作你创建的 `agent`，或用户明确交给你的 session。
- **kill 前先说明**：杀自己创建的 window / session 是收尾，也要在回复里说清楚杀了哪个。
- 远端 `rm -rf`、重启服务、改配置、`kill` 进程、跑安装：**先问用户**。
  能在 tmux 里跑通，不代表现在该跑。
- tmux 里跑的命令是真实操作，和直接在 tab 里敲完全等价，没有额外的隔离层。
- 不要在用户正 attach 的 session 里抢键盘。用户在看时，只用 `capture-pane` 读，
  发按键前先确认。
- 只读诊断（`df`、`free`、`ps`、`uptime`、`tail`、`grep`）可以直接做。

## 失败路径

| 现象 | 处理 |
| --- | --- |
| `NO_TMUX` | 退回 Termius 直接执行；给安装命令；不要伪造 tmux |
| `no server running` | tmux 没启动。`tmux new-session -A -d -s agent` 会拉起 server |
| `can't find session: agent` | 用 `list-sessions` 核对名字；名字错了就按实际名字操作，不要 kill 重建 |
| session 被用户 attach | 只读 `capture-pane`；要发键先问；不要 `attach` 抢走 |
| `capture-pane` 没有输出 | 命令可能还没打印任何东西；等 1~2 秒；或在交互程序里，改用 `send-keys` + `rawMode` |
| `get-command-result` 一直 pending | 命令在等输入或卡住。先 `capture-pane` 看画面，不要盲目重发 |
| `Command output could not be captured properly` | 输出超过 1000 行或标记被挤出；重定向到文件后分段读取 |
| Windows 报 `wsl` 不存在 | 安装 WSL；或改用远程 Linux 主机 |
| WSL 报 `tmux: command not found` | 在 WSL 里 `sudo apt install tmux` |
| `--via` 取值报错 | 只接受 `auto` / `native` / `wsl`；Windows 用 `wsl`，Linux/macOS 用 `native` |

## 工具速查表

### Termius（连接与下发）

| 要做的事 | 怎么调 |
| --- | --- |
| 连主机并跑一条命令 | `run_on_host(hosts, command, session_tag)`（首选） |
| 接管已连接的 tab | `claim_terminal` → `run_command` / `run_script` |
| 本机开/复用 tab | `open_local_tab(session_tag)` |
| 看当前画面 | `read_terminal(session, session_tag)` |
| 发按键 | `send_key(session, key, session_tag)` |
| 多行脚本 | `run_script(script, interpreter?, session_tag)` |
| 收尾 | `close_extra_tabs(session_tag)` / `close_tab` |

### tmux（任务承载）

| 要做的事 | MCP 工具 | 等价命令 |
| --- | --- | --- |
| 列 session | `list-sessions` | `tmux list-sessions` |
| 找 session | `find-session` | `tmux has-session -t agent` |
| 建 session（detached） | `create-session` | `tmux new-session -A -d -s agent` |
| 列 window | `list-windows` | `tmux list-windows -t agent` |
| 建 window | `create-window` | `tmux new-window -t agent -n build` |
| 列 pane | `list-panes` | `tmux list-panes -t agent:build` |
| 下发命令并跟踪 | `execute-command` | `tmux send-keys -t ... Enter` |
| 取命令结果 | `get-command-result` | —（包装标记解析） |
| 看面板 | `capture-pane` | `tmux capture-pane -p -t ... -S -200` |
| 分屏 | `split-pane` | `tmux split-window -h/-v` |
| 清理 | `kill-window` / `kill-pane` / `kill-session` | `tmux kill-window` 等 |

### 参数速记

| 工具 | 需要的 ID | 长什么样 |
| --- | --- | --- |
| `list-windows` / `create-window` | session id | `$0` |
| `list-panes` / `split-pane` | window id / pane id | `@1` / `%1` |
| `capture-pane` / `execute-command` | pane id | `%1` |
| `kill-session` | session id | `$0` |
| `kill-window` | window id | `@1` |
| `kill-pane` | pane id | `%1` |

**不要凭记忆猜 ID。** 每次都从上一层的返回里取，`list-sessions → list-windows → list-panes`
是一条链；跨 session 混用 ID 会报 `can't find`。

## 推荐节奏

1. 连主机：`run_on_host` 探测 `command -v tmux`。
2. 有 tmux：`tmux new-session -A -d -s agent`。
3. 按任务建 window，窗口名能看出用途。
4. 本机用 `mcp__tmux__*`；远端用 `run_on_host` 执行 `tmux send-keys` / `capture-pane`。
5. 长任务轮询 `get-command-result` 或 `capture-pane`，不要阻塞等待。
6. 收尾：只 kill 自己创建的 window；确认没有遗留进程；Termius tab 按需 `close_extra_tabs`。

把「连接」和「任务」分开：Termius tab 永远是同一个入口，tmux 负责让多个任务在里面并行活着。