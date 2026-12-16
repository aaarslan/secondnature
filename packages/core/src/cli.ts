#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createSecondnatureServer } from './server.js';

async function main(): Promise<void> {
  const dataRootArgIndex = process.argv.indexOf('--data-dir');
  const dataRoot =
    dataRootArgIndex >= 0 && process.argv[dataRootArgIndex + 1]
      ? process.argv[dataRootArgIndex + 1]
      : undefined;

  const server = createSecondnatureServer(dataRoot);
  const transport = new StdioServerTransport();

  const shutdown = async (): Promise<void> => {
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });

  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`secondnature-core fatal error: ${message}\n`);
  process.exit(1);
});
