#!/usr/bin/env node
/**
 * deslop-mcp 进程入口：只做装配，不写业务逻辑。
 * 默认通过 stdio 与 MCP 客户端通信。stdio 模式下严禁往 stdout 写任何非协议内容。
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ensureSegmenterReady } from './text/segment.js';
import { createDeslopMcpServer } from './mcp/server.js';

const HELP_TEXT = `deslop-mcp v0.1.0 — 去 AI 味 MCP 服务

用法：
  deslop-mcp                 以 stdio 模式启动 MCP 服务（供 Claude Desktop / Cursor / DSH 等拉起）
  deslop-mcp --version       打印版本号
  deslop-mcp --help          打印本说明

可选环境变量（用于 engine="llm" 或 auto 直连 OpenAI 兼容 API；stdio 宿主需在 MCP 配置 env 里显式传入）：
  DESLOP_LLM_BASE_URL        OpenAI 兼容接口地址，如 https://api.openai.com/v1 或 http://127.0.0.1:3425/v1
  DESLOP_LLM_MODEL           模型 id
  DESLOP_LLM_API_KEY         API 密钥（本机免鉴权网关可省略）
  DESLOP_LLM_TIMEOUT_MS      单次请求超时毫秒（默认 60000）
`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--version') || argv.includes('-v')) {
    process.stdout.write('0.1.0\n');
    return;
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  await ensureSegmenterReady();
  const server = createDeslopMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write('deslop-mcp v0.1.0 started on stdio\n');
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`deslop-mcp fatal error: ${msg}\n`);
  process.exit(1);
});
