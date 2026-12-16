#!/usr/bin/env node
import { runStdioMcpShim } from './server.js';

function parseHarnessArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--harness' && argv[i + 1]) {
      return argv[i + 1];
    }
    if (arg.startsWith('--harness=')) {
      return arg.slice('--harness='.length);
    }
  }
  return process.env.BRAID_HARNESS;
}

const defaultHarness = parseHarnessArg(process.argv.slice(2));

runStdioMcpShim({ defaultHarness }).catch((err) => {
  console.error('[braid-mcp] fatal error:', err);
  process.exit(1);
});
