import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isPathInside, scanBundleTreeForUntrustedEntries } from './fs.js';

export interface BundledMcpCommandLike {
  command: string;
  args: string[];
  rawArgs: string[];
  rawCwd: string;
}

export interface McpProbeCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface ProbeBundledMcpOptions {
  pluginDir: string;
  mcpServerCommand: BundledMcpCommandLike;
  configFileName: string;
  expectedEntryArg: string;
  tempPrefix: string;
  clientName: string;
  formatSuccessDetail: (info: {
    serverName: string;
    serverVersion: string;
    protocolVersion: string;
    toolCount: number;
    resourceCount: number;
  }) => string;
}

export function probeBundledMcpServer(
  options: ProbeBundledMcpOptions
): { check: McpProbeCheck; destructiveTools?: string[] } {
  const failure = (detail: string) => ({ check: { name: 'mcp-server-startup', passed: false, detail } });
  const resolvedPluginDir = path.resolve(options.pluginDir);
  const expectedScriptArg = path.join(resolvedPluginDir, 'server', 'dist', 'cli.js');
  const hasStrictArgs =
    options.mcpServerCommand.rawArgs.length === 1 &&
    options.mcpServerCommand.args.length === 1 &&
    options.mcpServerCommand.rawArgs[0] === options.expectedEntryArg;

  if (
    options.mcpServerCommand.command.trim() !== 'node' ||
    !hasStrictArgs ||
    options.mcpServerCommand.rawCwd !== '${PLUGIN_ROOT}'
  ) {
    return failure(
      `Refused to execute MCP startup probe: ${options.configFileName} command/args/cwd do not match strict bundled server contract`
    );
  }

  const scriptArg = options.mcpServerCommand.args.at(-1);
  if (!scriptArg || path.resolve(scriptArg) !== expectedScriptArg || !isPathInside(resolvedPluginDir, scriptArg)) {
    return failure('Refused to execute MCP startup probe outside verified plugin directory');
  }

  const treeErrors = scanBundleTreeForUntrustedEntries(resolvedPluginDir);
  if (treeErrors.length > 0) {
    return failure(`Refused to execute MCP startup probe: ${treeErrors[0]}`);
  }

  try {
    const scriptLstat = fs.lstatSync(scriptArg);
    if (scriptLstat.isSymbolicLink() || !scriptLstat.isFile()) {
      return failure('Refused to execute MCP startup probe: server entrypoint is a symbolic link or not a regular file');
    }
    const realPluginDir = fs.realpathSync(resolvedPluginDir);
    const realScript = fs.realpathSync(scriptArg);
    if (!isPathInside(realPluginDir, realScript)) {
      return failure('Refused to execute MCP startup probe: resolved server entrypoint escapes verified plugin directory');
    }
  } catch (error) {
    return failure(`Refused to execute MCP startup probe: ${error instanceof Error ? error.message : String(error)}`);
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), options.tempPrefix));
  const tempData = path.join(tempRoot, 'data');
  fs.mkdirSync(tempData, { recursive: true });
  const rpcInput =
    [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: options.clientName, version: '1.0.0' }
        }
      }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} })
    ].join('\n') + '\n';

  try {
    const res = spawnSync(process.execPath, [scriptArg, '--data-dir', tempData], {
      cwd: resolvedPluginDir,
      input: rpcInput,
      encoding: 'utf8',
      timeout: 8000,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: tempRoot,
        USERPROFILE: tempRoot,
        PLUGIN_ROOT: resolvedPluginDir,
        PLUGIN_DATA: tempData,
        SECONDNATURE_DATA_DIR: tempData
      }
    });
    if (res.error) {
      return failure(`Isolated stdio MCP startup probe failed to launch: ${res.error.message}`);
    }

    const lines = (res.stdout ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const byId = new Map<number, Record<string, unknown>>();
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as { id?: number; result?: Record<string, unknown> };
        if (typeof parsed.id === 'number' && parsed.result) {
          byId.set(parsed.id, parsed.result);
        }
      } catch {}
    }

    const initRes = byId.get(1) as
      | { protocolVersion?: string; serverInfo?: { name?: string; version?: string } }
      | undefined;
    const toolsRes = byId.get(2) as
      | {
          tools?: Array<{
            name: string;
            inputSchema?: Record<string, unknown>;
            annotations?: { destructiveHint?: boolean };
            _meta?: { ui?: { resourceUri?: string } };
          }>;
        }
      | undefined;
    const resourcesRes = byId.get(3) as
      | {
          resources?: Array<{ uri?: string; mimeType?: string }>;
        }
      | undefined;

    const resources = Array.isArray(resourcesRes?.resources) ? resourcesRes.resources : [];
    const resourceCount = resources.length;
    const oversizedTools = Array.isArray(toolsRes?.tools)
      ? toolsRes.tools.filter((tool) => Buffer.byteLength(JSON.stringify(tool.inputSchema ?? {}), 'utf8') >= 4096)
      : [];
    const hasUiUri = (toolName: string, expectedUri: string): boolean =>
      Boolean(toolsRes?.tools?.some((tool) => tool.name === toolName && tool._meta?.ui?.resourceUri === expectedUri));
    const hasAppResource = (expectedUri: string): boolean =>
      resources.some((resource) => resource.uri === expectedUri && resource.mimeType === 'text/html;profile=mcp-app');
    const uiContractOk =
      hasUiUri('sn_proposal_create', 'ui://secondnature/proposal-review') &&
      hasUiUri('sn_delivery_receipt', 'ui://secondnature/delivery-receipt') &&
      hasAppResource('ui://secondnature/proposal-review') &&
      hasAppResource('ui://secondnature/delivery-receipt');

    if (
      res.status !== 0 ||
      initRes?.protocolVersion !== '2025-11-25' ||
      initRes?.serverInfo?.name !== 'secondnature-core' ||
      !Array.isArray(toolsRes?.tools) ||
      toolsRes.tools.length !== 18 ||
      oversizedTools.length > 0 ||
      resourceCount !== 5 ||
      !uiContractOk
    ) {
      const stderrSummary = (res.stderr ?? '').trim().split(/\r?\n/).slice(0, 3).join(' | ');
      return failure(
        `Isolated stdio MCP startup probe failed (exit=${String(res.status)}, proto=${initRes?.protocolVersion ?? 'unknown'}, tools=${toolsRes?.tools?.length ?? 0}, oversized=${oversizedTools.length}, resources=${resourceCount}, uiOk=${String(uiContractOk)}${stderrSummary ? `, stderr=${stderrSummary}` : ''})`
      );
    }

    const destructiveTools = toolsRes.tools.every((tool) => typeof tool?.name === 'string' && tool.name)
      ? toolsRes.tools.filter((tool) => tool.annotations?.destructiveHint !== false).map((tool) => tool.name)
      : undefined;

    return {
      destructiveTools,
      check: {
        name: 'mcp-server-startup',
        passed: true,
        detail: options.formatSuccessDetail({
          serverName: initRes.serverInfo.name,
          serverVersion: initRes.serverInfo.version ?? 'unknown',
          protocolVersion: initRes.protocolVersion,
          toolCount: toolsRes.tools.length,
          resourceCount
        })
      }
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
