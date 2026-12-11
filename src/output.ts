/**
 * 命令输出解析：把 tmux 面板里带标记的内容还原成「纯输出 + 退出码」。
 *
 * 这里刻意做成不依赖 tmux / 子进程的纯函数，方便单测直接喂字符串。
 * 标记可能出现在两个地方，解析时必须区分：
 *   1. shell 回显的整条命令（例如 `echo "TMUX_MCP_START"; ...`），这一行不是标记行；
 *   2. `echo` 真正打印出来的标记行，这一行才是边界。
 * 因此边界只认「整行恰好等于标记」的文本，不用 indexOf 子串匹配。
 *
 * @module tmux-mcp/output
 */

export interface ParseCommandOutputOptions {
  /** 命令开始标记，例如 `TMUX_MCP_START`。 */
  startMarker: string;
  /** 结束标记前缀，完整标记形如 `TMUX_MCP_DONE_0`。 */
  endMarkerPrefix: string;
}

export interface ParsedCommandOutput {
  /** 两个标记之间的真实输出；没有输出时为空字符串。 */
  output: string;
  /** 从结束标记里提取的退出码。 */
  exitCode: number;
}

/**
 * 解析命令输出。
 *
 * 边界规则：
 * - 开始标记取**最后整行**匹配；它是本命令唯一的 `TMUX_MCP_START_<id>`，
 *   旧命令的标记都在它之前。
 * - 从开始行**向下找第一个**结束标记行，用它提取退出码并截断输出；
 *   后续命令的结束标记在更后面，不会被吞进来。
 * - 如果向下扫描时先遇到另一条命令的开始标记（同前缀、不同 id），说明本命令
 *   还没有自己的结束标记（仍 pending），返回 null，绝不能把后续命令的退出码
 *   和输出算到自己头上。
 * - 找不到开始/结束标记，返回 null。
 * - 回显的命令行不是整行匹配，不会被当成标记；正文里「类似标记」的文本
 *   （如 `TMUX_MCP_STARTING`、行内提及）也不会。正文若出现与标记完全相同的
 *   整行，仍会被当成边界——这是固定标记格式的固有限制。
 *
 * 裁剪规则：
 * - 只去掉标记行本身；
 * - 统一 CRLF 为 LF；
 * - 去掉正文末尾的空行（终端在结束标记前通常有提示符换行）；
 * - 不丢正文里的任何非空行，包括第一行。
 *
 * @param content tmux capture-pane 的原始内容
 * @param options 标记配置
 * @returns 输出与退出码；无法解析时返回 null
 */
export function parseCommandOutput(
  content: string,
  options: ParseCommandOutputOptions,
): ParsedCommandOutput | null {
  const { startMarker, endMarkerPrefix } = options;
  if (startMarker === '' || endMarkerPrefix === '') return null;

  const lines = content.split('\n').map(stripCarriageReturn);

  // 前缀里可能有正则元字符（`_` 没有，但不要假设调用方只传固定值）。
  const endPattern = new RegExp(`^${escapeRegExp(endMarkerPrefix)}(-?\\d+)$`);
  // 同一 pane 里其它命令的开始标记（`TMUX_MCP_START_<id>`）是本次扫描的右边界。
  const siblingStartPattern = buildSiblingStartPattern(startMarker);

  // 本命令的唯一开始标记：从后往前取最后一个整行匹配。
  let startLine = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index] === startMarker) {
      startLine = index;
      break;
    }
  }
  if (startLine === -1) return null;

  // 从开始行向下找第一个结束标记；先遇到下一条命令的开始标记则本命令仍 pending。
  let endLine = -1;
  let exitCode: number | undefined;
  for (let index = startLine + 1; index < lines.length; index += 1) {
    const match = endPattern.exec(lines[index]);
    if (match !== null) {
      endLine = index;
      exitCode = Number.parseInt(match[1], 10);
      break;
    }
    if (siblingStartPattern !== null && siblingStartPattern.test(lines[index])) {
      return null;
    }
  }

  if (endLine === -1 || exitCode === undefined || Number.isNaN(exitCode)) return null;

  const outputLines = lines.slice(startLine + 1, endLine);
  while (outputLines.length > 0 && outputLines[outputLines.length - 1] === '') {
    outputLines.pop();
  }

  return { output: outputLines.join('\n'), exitCode };
}

/**
 * 由本命令的开始标记推导「同一 pane 里其它命令的开始标记」。
 *
 * 运行时使用 `TMUX_MCP_START_<id>`（id 为 uuid 片段）；固定旧标记
 * `TMUX_MCP_START` 没有 id，无法区分前后命令，直接不做兄弟边界判断。
 *
 * 只匹配 `<前缀>_<字母数字 id>` 整行，所以正文里的 `TMUX_MCP_STARTING`、
 * `TMUX_MCP_START_bbb_extra` 这类「类似标记」不会被误判。
 *
 * @param startMarker 本命令的开始标记
 * @returns 兄弟开始标记的正则；不是 `前缀_id` 形式时返回 null
 */
function buildSiblingStartPattern(startMarker: string): RegExp | null {
  if (startMarker === 'TMUX_MCP_START') return null;

  const separator = startMarker.lastIndexOf('_');
  if (separator <= 0 || separator === startMarker.length - 1) return null;

  const prefix = startMarker.slice(0, separator + 1);
  return new RegExp(`^${escapeRegExp(prefix)}[A-Za-z0-9]+$`);
}

/**
 * 去掉行尾的 `\r`（兼容 CRLF 与单独 CR 的结束）。
 *
 * @param line 原始行
 * @returns 去掉行尾 CR 的行
 */
function stripCarriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * 转义正则元字符。
 *
 * @param value 原始文本
 * @returns 可安全嵌进正则的文本
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}