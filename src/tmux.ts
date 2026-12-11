import { execFile as execFileCallback } from "child_process";
import { v4 as uuidv4 } from 'uuid';
import { parseCommandOutput } from './output.js';

// Basic interfaces for tmux objects
export interface TmuxSession {
  id: string;
  name: string;
  attached: boolean;
  windows: number;
}

export interface TmuxWindow {
  id: string;
  name: string;
  active: boolean;
  sessionId: string;
}

export interface TmuxPane {
  id: string;
  windowId: string;
  active: boolean;
  title: string;
}

interface CommandExecution {
  id: string;
  paneId: string;
  command: string;
  status: 'pending' | 'completed' | 'error';
  startTime: Date;
  result?: string;
  exitCode?: number;
  rawMode?: boolean;
  /** 本次命令专用的开始标记；rawMode 命令不使用。 */
  startMarker?: string;
}

export type ShellType = 'bash' | 'zsh' | 'fish';

export type TmuxVia = 'auto' | 'native' | 'wsl';

let shellConfig: { type: ShellType } = { type: 'bash' };

/**
 * 运行 tmux 命令的前缀。默认直接执行 `tmux`；Windows 可改成 `wsl tmux`。
 *
 * 所有调用都通过 execFile + 参数数组完成，不经过系统 shell，所以参数里的
 * `%`、引号、`$`、分号都按字面量传递，不存在拼接注入与 cmd/PowerShell 的
 * 解析差异。
 */
let tmuxPrefix: string[] = ['tmux'];

/** 单次 tmux 命令的输出上限，防止异常输出撑爆内存。 */
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * 设置 shell 类型：只影响结束标记取退出码的写法（fish 用 `$status`）。
 */
export function setShellConfig(config: { type: string }): void {
  // Validate shell type
  const validShells: ShellType[] = ['bash', 'zsh', 'fish'];

  if (validShells.includes(config.type as ShellType)) {
    shellConfig = { type: config.type as ShellType };
  } else {
    shellConfig = { type: 'bash' };
  }
}

/**
 * 设置 tmux 运行前缀（例如 `['tmux']` 或 `['wsl', 'tmux']`）。
 */
export function setTmuxPrefix(prefix: string[]): void {
  if (
    !Array.isArray(prefix) ||
    prefix.length === 0 ||
    prefix.some(part => typeof part !== 'string' || part === '')
  ) {
    throw new Error('tmux 运行前缀不能为空');
  }
  tmuxPrefix = [...prefix];
}

/**
 * 当前 tmux 运行前缀的副本（诊断与测试用）。
 */
export function getTmuxPrefix(): string[] {
  return [...tmuxPrefix];
}

export interface TmuxPrefixOptions {
  /** `--via` 或 `TMUX_MCP_VIA`：auto / native / wsl。 */
  via?: string;
  /** `--tmux-bin` 或 `TMUX_MCP_TMUX_BIN`：直接指定 tmux 可执行文件。 */
  tmuxBin?: string;
  /** 平台判断，默认 process.platform；测试可覆盖。 */
  platform?: NodeJS.Platform;
}

/**
 * 计算 tmux 运行前缀。
 *
 * 优先级：`tmuxBin`（最高）> `via` > 平台自动判断。
 * - native → `['tmux']`
 * - wsl    → `['wsl', 'tmux']`
 * - auto   → Windows 用 wsl，其它平台用 native
 *
 * `--tmux-bin` 与 `--via` 是二选一语义，同时给出时 `--tmux-bin` 胜出。
 */
export function resolveTmuxPrefix(options: TmuxPrefixOptions = {}): string[] {
  const platform = options.platform ?? process.platform;
  const tmuxBin = normalizeOption(options.tmuxBin);
  if (tmuxBin !== undefined) return [tmuxBin];

  const rawVia = normalizeOption(options.via);
  const via = (rawVia ?? 'auto').toLowerCase();
  if (via !== 'auto' && via !== 'native' && via !== 'wsl') {
    throw new Error(`不支持的 --via 取值：${rawVia ?? ''}（可选 auto / native / wsl）`);
  }

  const effective: Exclude<TmuxVia, 'auto'> = via === 'auto'
    ? (platform === 'win32' ? 'wsl' : 'native')
    : via;

  return effective === 'wsl' ? ['wsl', 'tmux'] : ['tmux'];
}

/**
 * 执行一条 tmux 命令（参数数组，不经过 shell）并返回 stdout。
 */
export async function executeTmux(args: string[]): Promise<string> {
  const [file, ...prefixArgs] = tmuxPrefix;
  try {
    const { stdout } = await runProcess(file, [...prefixArgs, ...args]);
    return normalizeNewlines(stdout).trim();
  } catch (error) {
    throw new Error(`tmux 命令执行失败：${describeExecFailure(error, tmuxPrefix)}`);
  }
}

/**
 * Check if tmux server is running
 */
export async function isTmuxRunning(): Promise<boolean> {
  try {
    await executeTmux(['list-sessions', '-F', '#{session_name}']);
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * List all tmux sessions
 */
export async function listSessions(): Promise<TmuxSession[]> {
  const format = "#{session_id}:#{session_name}:#{?session_attached,1,0}:#{session_windows}";
  const output = await executeTmux(['list-sessions', '-F', format]);

  if (!output) return [];

  return output.split('\n').map(line => {
    const [id, name, attached, windows] = line.split(':');
    return {
      id,
      name,
      attached: attached === '1',
      windows: parseInt(windows, 10)
    };
  });
}

/**
 * Find a session by name
 */
export async function findSessionByName(name: string): Promise<TmuxSession | null> {
  try {
    const sessions = await listSessions();
    return sessions.find(session => session.name === name) || null;
  } catch (error) {
    return null;
  }
}

/**
 * List windows in a session
 */
export async function listWindows(sessionId: string): Promise<TmuxWindow[]> {
  const format = "#{window_id}:#{window_name}:#{?window_active,1,0}";
  const output = await executeTmux(['list-windows', '-t', sessionId, '-F', format]);

  if (!output) return [];

  return output.split('\n').map(line => {
    const [id, name, active] = line.split(':');
    return {
      id,
      name,
      active: active === '1',
      sessionId
    };
  });
}

/**
 * List panes in a window
 */
export async function listPanes(windowId: string): Promise<TmuxPane[]> {
  const format = "#{pane_id}:#{pane_title}:#{?pane_active,1,0}";
  const output = await executeTmux(['list-panes', '-t', windowId, '-F', format]);

  if (!output) return [];

  return output.split('\n').map(line => {
    const [id, title, active] = line.split(':');
    return {
      id,
      windowId,
      title: title,
      active: active === '1'
    };
  });
}

/**
 * Capture content from a specific pane, by default the latest 200 lines.
 */
export async function capturePaneContent(paneId: string, lines: number = 200, includeColors: boolean = false): Promise<string> {
  const args = ['capture-pane', '-p'];
  if (includeColors) args.push('-e');
  args.push('-t', paneId, '-S', `-${lines}`, '-E', '-');
  return executeTmux(args);
}

/**
 * Create a new tmux session
 */
export async function createSession(name: string): Promise<TmuxSession | null> {
  await executeTmux(['new-session', '-d', '-s', name]);
  return findSessionByName(name);
}

/**
 * Create a new window in a session
 */
export async function createWindow(sessionId: string, name: string): Promise<TmuxWindow | null> {
  await executeTmux(['new-window', '-t', sessionId, '-n', name]);
  const windows = await listWindows(sessionId);
  return windows.find(window => window.name === name) || null;
}

/**
 * Kill a tmux session by ID
 */
export async function killSession(sessionId: string): Promise<void> {
  await executeTmux(['kill-session', '-t', sessionId]);
}

/**
 * Kill a tmux window by ID
 */
export async function killWindow(windowId: string): Promise<void> {
  await executeTmux(['kill-window', '-t', windowId]);
}

/**
 * Kill a tmux pane by ID
 */
export async function killPane(paneId: string): Promise<void> {
  await executeTmux(['kill-pane', '-t', paneId]);
}

/**
 * Split a tmux pane horizontally or vertically
 */
export async function splitPane(
  targetPaneId: string,
  direction: 'horizontal' | 'vertical' = 'vertical',
  size?: number
): Promise<TmuxPane | null> {
  const args = ['split-window', direction === 'horizontal' ? '-h' : '-v', '-t', targetPaneId];
  if (size !== undefined && size > 0 && size < 100) {
    args.push('-p', String(size));
  }

  await executeTmux(args);

  // Get the window ID from the target pane to list all panes
  const windowInfo = await executeTmux(['display-message', '-p', '-t', targetPaneId, '#{window_id}']);

  // List all panes in the window to find the newly created one
  const panes = await listPanes(windowInfo);

  // The newest pane is typically the last one in the list
  return panes.length > 0 ? panes[panes.length - 1] : null;
}

// Map to track ongoing command executions
const activeCommands = new Map<string, CommandExecution>();

const startMarkerText = 'TMUX_MCP_START';
const endMarkerPrefix = "TMUX_MCP_DONE_";

/**
 * 每条命令用唯一的开始标记，避免把上一条命令留在 scrollback 里的标记
 * 误认成本次命令，导致 `get-command-result` 提前返回旧输出。
 * 结束标记保持 `TMUX_MCP_DONE_<n>` 不变。
 */
function createStartMarker(commandId: string): string {
  return `${startMarkerText}_${commandId.replace(/-/g, '').slice(0, 12)}`;
}

// Execute a command in a tmux pane and track its execution
export async function executeCommand(paneId: string, command: string, rawMode?: boolean, noEnter?: boolean): Promise<string> {
  // Generate unique ID for this command execution
  const commandId = uuidv4();

  let fullCommand: string;
  let startMarker: string | undefined;
  if (rawMode || noEnter) {
    fullCommand = command;
  } else {
    startMarker = createStartMarker(commandId);
    const endMarkerText = getEndMarkerText();
    fullCommand = `echo "${startMarker}"; ${command}; echo "${endMarkerText}"`;
  }

  // Store command in tracking map
  activeCommands.set(commandId, {
    id: commandId,
    paneId,
    command,
    status: 'pending',
    startTime: new Date(),
    rawMode: rawMode || noEnter,
    startMarker
  });

  // 发送命令到 tmux 面板。-- 终止选项解析，-l 表示按字面量发送，
  // 所以文本里的引号、$、% 都不需要也不允许手工转义。
  if (noEnter) {
    // Check if this is a special key (e.g., Up, Down, Left, Right, Escape, Tab, etc.)
    // Special keys in tmux are typically capitalized or have special names
    const specialKeys = ['Up', 'Down', 'Left', 'Right', 'Escape', 'Tab', 'Enter', 'Space',
      'BSpace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown',
      'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'];

    if (specialKeys.includes(fullCommand)) {
      // Send special key as-is
      await executeTmux(['send-keys', '-t', paneId, '--', fullCommand]);
    } else {
      // For regular text, send each character individually to ensure proper processing
      // This handles both single characters (like 'q', 'f') and strings (like 'beam')
      for (const char of fullCommand) {
        await executeTmux(['send-keys', '-t', paneId, '-l', '--', char]);
      }
    }
  } else {
    // 一次性文本走 -l 字面量发送，回车单独一次 send-keys，
    // 避免 tmux 把文本里的单词当成键名解析。
    await executeTmux(['send-keys', '-t', paneId, '-l', '--', fullCommand]);
    await executeTmux(['send-keys', '-t', paneId, 'Enter']);
  }

  return commandId;
}

export async function checkCommandStatus(commandId: string): Promise<CommandExecution | null> {
  const command = activeCommands.get(commandId);
  if (!command) return null;

  if (command.status !== 'pending') return command;

  const content = await capturePaneContent(command.paneId, 1000);

  if (command.rawMode) {
    command.result = 'Status tracking unavailable for rawMode commands. Use capture-pane to monitor interactive apps instead.';
    return command;
  }

  const parsed = parseCommandOutput(content, {
    startMarker: command.startMarker ?? startMarkerText,
    endMarkerPrefix
  });
  if (parsed === null) {
    command.result = "Command output could not be captured properly";
    return command;
  }

  command.status = parsed.exitCode === 0 ? 'completed' : 'error';
  command.exitCode = parsed.exitCode;
  command.result = parsed.output;

  // Update in map
  activeCommands.set(commandId, command);

  return command;
}

// Get command by ID
export function getCommand(commandId: string): CommandExecution | null {
  return activeCommands.get(commandId) || null;
}

// Get all active command IDs
export function getActiveCommandIds(): string[] {
  return Array.from(activeCommands.keys());
}

// Clean up completed commands older than a certain time
export function cleanupOldCommands(maxAgeMinutes: number = 60): void {
  const now = new Date();

  for (const [id, command] of activeCommands.entries()) {
    const ageMinutes = (now.getTime() - command.startTime.getTime()) / (1000 * 60);

    if (command.status !== 'pending' && ageMinutes > maxAgeMinutes) {
      activeCommands.delete(id);
    }
  }
}

function getEndMarkerText(): string {
  return shellConfig.type === 'fish'
    ? `${endMarkerPrefix}$status`
    : `${endMarkerPrefix}$?`;
}

/**
 * 用 execFile 跑一个进程；stdout/stderr 以字符串返回，失败时把 stderr 挂到 error 上。
 */
function runProcess(file: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFileCallback(
      file,
      args,
      { maxBuffer: MAX_BUFFER_BYTES, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error !== null && error !== undefined) {
          const failure = error as NodeJS.ErrnoException & { stderr?: string };
          failure.stderr = String(stderr);
          reject(failure);
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/**
 * 统一换行：Windows / WSL 的输出可能是 CRLF。
 */
function normalizeNewlines(value: string): string {
  return value.replace(/\r\n/g, '\n');
}

/**
 * 去掉首尾空白后的可选字符串。
 */
function normalizeOption(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * 把 tmux / wsl 的启动失败翻译成可操作的中文提示。
 */
function describeExecFailure(error: unknown, prefix: string[]): string {
  const failure = error as NodeJS.ErrnoException & { stderr?: string; message?: string };
  const stderr = typeof failure.stderr === 'string' ? failure.stderr.trim() : '';
  const message = typeof failure.message === 'string' ? failure.message : String(error);
  const combined = `${stderr}\n${message}`;
  const executable = prefix[0] ?? 'tmux';

  if (failure.code === 'ENOENT') {
    if (executable === 'wsl') {
      return '本机找不到 wsl。Windows 需要先安装 WSL，并在 WSL 内安装 tmux（sudo apt install tmux）；Linux/macOS 请直接用 --via=native。';
    }
    return `找不到 tmux 可执行文件（${executable}）。Linux/macOS 请先安装 tmux；Windows 请在 WSL 内安装 tmux 后用 --via=wsl。`;
  }

  if (executable === 'wsl' && /(tmux.*(not found|no such file)|command not found)/i.test(combined)) {
    return 'WSL 里没有安装 tmux。请在 WSL 终端执行：sudo apt install tmux';
  }

  if (/(tmux.*(not found|no such file)|command not found)/i.test(combined)) {
    return '找不到 tmux。Linux/macOS 请先安装 tmux；Windows 请在 WSL 内安装 tmux 后用 --via=wsl。';
  }

  if (stderr !== '') {
    const lines = stderr.split(/\r?\n/).filter(line => line.trim() !== '');
    if (lines.length > 0) return lines[lines.length - 1];
  }

  return message;
}