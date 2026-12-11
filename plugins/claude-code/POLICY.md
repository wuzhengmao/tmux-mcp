# tmux 任务承载（常驻约定）

- **本机/远程命令优先走 Termius**：本机用 `open_local_tab` + `run_command` / `run_script`，远程用 `run_on_host`；所有 tab 工具都传 `session_tag`（取当前工作区目录名）。
- **连上主机先探测 tmux**：`command -v tmux || echo NO_TMUX`。有 tmux 就把长任务放进 tmux；没有就退回 Termius 直接执行，并提示安装方法。
- **一主机一个 Termius tab、一个 tmux session**：session 固定名 `agent`（`tmux new-session -A -d -s agent`），复用而不是新开；不要 `tmux attach`。
- **多任务用 window，不用新 session/tab**：一个任务一个 window（`tmux new-window -t agent -n <任务名>`），用 `capture-pane` / `send-keys` 非交互操作。
- **Windows 本机用 WSL + tmux**：命令写 `wsl -e tmux ...`；插件已自动加 `--via=wsl`；PowerShell tab 里不要直接敲 tmux。
- **kill、重启服务、删文件、改配置前先问用户**；禁止 `tmux kill-server`，不要动用户自己的 session。