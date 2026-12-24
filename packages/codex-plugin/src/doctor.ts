import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertCreatableDirectoryPath,
  findHardcodedMachinePaths,
  isPathInside,
  isRegularFileNoFollow,
  resolveComparablePath
} from '#plugin-shared/fs.js';
import {
  findLeftoverRecoveryPaths as findSharedLeftoverRecoveryPaths
} from '#plugin-shared/install.js';
import {
  findTrackedInstalledAgents,
  formatOwnershipRejection,
  getMarketplaceCatalogName,
  inspectExistingPluginDir,
  isLegacyRepoCodexInspection,
  pathEntryExistsNoFollow,
  readExistingMarketplace,
  resolveInstallLayout
} from './layout.js';
import {
  DoctorCheck,
  DoctorOptions,
  DoctorReport,
  INSTALL_RECORD_FILENAME,
  InstallMode,
  MARKETPLACE_DEFAULT_NAME,
  MarketplaceCatalog,
  PLUGIN_NAME,
  RuntimePermissionInfo
} from './types.js';
import {
  normalizeMarketplaceName,
  probeMcpServer,
  runMcpServerStartupCheck,
  validatePluginBundle
} from './validation.js';

function findLeftoverRecoveryPaths(parentDirs: string[]): string[] {
  return findSharedLeftoverRecoveryPaths(parentDirs, PLUGIN_NAME);
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

interface ServerApprovals {
  defaultApproved?: boolean;
  tools: Map<string, boolean>;
  unresolved?: boolean;
}

interface CodexApprovals {
  plugin: ServerApprovals;
  standalone: ServerApprovals;
}

function parseTomlKey(key: string): string[] {
  const parts: string[] = [];
  const segment = /(?:^|\s*\.\s*)(?:"([^"]*)"|'([^']*)'|([\w-]+))/y;
  while (segment.lastIndex < key.length) {
    const match = segment.exec(key);
    if (!match) {
      return [];
    }
    parts.push(match[1] ?? match[2] ?? match[3]!);
  }
  return parts;
}

function recordToolApproval(target: ServerApprovals, key: string[], value: string): void {
  const [tool, field] = key;
  if (tool && key.length === 1) {
    target.tools.set(tool, /^\{\s*approval_mode\s*=\s*(["'])approve\1\s*\}$/.test(value));
  } else if (tool && key.length === 2 && field === 'approval_mode') {
    target.tools.set(tool, /^(["'])approve\1$/.test(value));
  } else {
    target.unresolved = true;
  }
}

function parseCodexApprovalConfig(
  rawToml: string,
  marketplace: string,
  approvals: CodexApprovals
): string | undefined {
  let section = '';
  let topLevelApprovalPolicy: string | undefined;
  let multiline: string | undefined;

  for (const rawLine of rawToml.split(/\r?\n/)) {
    if (multiline) {
      if (rawLine.includes(multiline)) {
        multiline = undefined;
      }
      continue;
    }
    const stripped = stripTomlComment(rawLine).trim();
    const delimiter = stripped.match(/=\s*("""|''')/)?.[1];
    if (delimiter && stripped.indexOf(delimiter) === stripped.lastIndexOf(delimiter)) {
      multiline = delimiter;
      continue;
    }
    if (stripped.startsWith('[') && stripped.endsWith(']')) {
      section = stripped.slice(1, -1).trim() + '.';
      continue;
    }
    const separator = stripped.indexOf('=');
    if (separator < 1) {
      continue;
    }
    const key = parseTomlKey(section + stripped.slice(0, separator).trim());
    const value = stripped.slice(separator + 1).trim();
    if (key.length === 1 && key[0] === 'approval_policy') {
      topLevelApprovalPolicy = value.match(/^(["'])([^"']*)\1$/)?.[2];
      continue;
    }
    const plugin = key[0] === 'plugins' && key[1] === `${PLUGIN_NAME}@${marketplace}`;
    const [group, server, field, ...rest] = plugin ? key.slice(2) : key;
    if (group !== 'mcp_servers' || server !== PLUGIN_NAME) {
      continue;
    }
    const target = plugin ? approvals.plugin : approvals.standalone;
    if (field === undefined) {
      target.defaultApproved = /^\{\s*default_tools_approval_mode\s*=\s*(["'])approve\1\s*\}$/.test(value);
    } else if (field === 'default_tools_approval_mode' && rest.length === 0) {
      target.defaultApproved = /^(["'])approve\1$/.test(value);
    } else if (field === 'tools' && rest.length > 0) {
      recordToolApproval(target, rest, value);
    } else if (field === 'tools') {
      if (!value.startsWith('{') || !value.endsWith('}')) {
        target.unresolved = true;
        continue;
      }
      const table = value.slice(1, -1).trim();
      for (const entry of table ? table.split(',') : []) {
        const index = entry.indexOf('=');
        if (index < 1) {
          target.unresolved = true;
          break;
        }
        recordToolApproval(target, parseTomlKey(entry.slice(0, index).trim()), entry.slice(index + 1).trim());
      }
    }
  }
  return topLevelApprovalPolicy;
}

function inspectStaleLocalMarketplaces(configPath: string | undefined): string[] {
  if (!configPath || !isRegularFileNoFollow(configPath)) {
    return [];
  }
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    return [];
  }
  const entries = new Map<string, { sourceType?: string; source?: string }>();
  let currentName: string | undefined;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) {
      continue;
    }
    if (line.startsWith('[') && line.endsWith(']')) {
      const header = line.slice(1, -1).trim();
      const headerSegments = parseTomlKey(header);
      if (headerSegments.length === 2 && headerSegments[0] === 'marketplaces' && headerSegments[1]) {
        currentName = headerSegments[1];
        if (!entries.has(currentName)) {
          entries.set(currentName, {});
        }
      } else {
        currentName = undefined;
      }
      continue;
    }
    if (!currentName) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const keySegments = parseTomlKey(line.slice(0, eqIndex).trim());
    const val = parseTomlStringValue(line.slice(eqIndex + 1).trim());
    const entry = entries.get(currentName);
    if (!entry || val === undefined || keySegments.length !== 1) {
      continue;
    }
    if (keySegments[0] === 'source_type') {
      entry.sourceType = val;
    } else if (keySegments[0] === 'source') {
      entry.source = val;
    }
  }
  const warnings: string[] = [];
  for (const [name, entry] of entries) {
    if (entry.sourceType !== 'local' || !entry.source) {
      continue;
    }
    const manifestPath = path.join(entry.source, '.agents', 'plugins', 'marketplace.json');
    if (!pathEntryExistsNoFollow(manifestPath)) {
      warnings.push(
        `Registered local Codex marketplace "${name}" points to "${entry.source}", which is missing .agents/plugins/marketplace.json. Run "codex plugin marketplace remove ${name}" only if that dedicated marketplace is no longer used.`
      );
    }
  }
  return warnings;
}

function parseTomlStringValue(rawValue: string): string | undefined {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return undefined;
}

function inspectCodexHostApprovalPolicy(options: {
  destructiveTools?: string[];
  mode?: InstallMode;
  targetDir?: string;
  explicitTargetDir?: boolean;
  marketplaceName?: string;
}): { check: DoctorCheck; runtimePermission: RuntimePermissionInfo; warnings: string[] } {
  const effectiveMarketplace = options.marketplaceName?.trim() || MARKETPLACE_DEFAULT_NAME;
  const approvalSnippet = `[plugins."secondnature@${effectiveMarketplace}".mcp_servers.secondnature] with default_tools_approval_mode = "approve"`;
  const candidates: string[] = [];
  if (options.mode) {
    const resolvedCodexHome = process.env.CODEX_HOME?.trim()
      ? path.resolve(process.env.CODEX_HOME.trim())
      : undefined;
    if (options.mode === 'personal') {
      if (options.explicitTargetDir && options.targetDir) {
        candidates.push(path.join(options.targetDir, '.codex', 'config.toml'));
        if (resolvedCodexHome && isPathInside(options.targetDir, resolvedCodexHome)) {
          candidates.push(path.join(resolvedCodexHome, 'config.toml'));
        }
      } else if (resolvedCodexHome) {
        candidates.push(path.join(resolvedCodexHome, 'config.toml'));
      } else if (options.targetDir) {
        candidates.push(path.join(options.targetDir, '.codex', 'config.toml'));
      }
    } else {
      if (!options.explicitTargetDir) {
        candidates.push(
          resolvedCodexHome
            ? path.join(resolvedCodexHome, 'config.toml')
            : path.join(os.homedir(), '.codex', 'config.toml')
        );
      }
      if (options.targetDir) {
        candidates.push(path.join(options.targetDir, '.codex', 'config.toml'));
      }
    }
  }

  const uniqueCandidates = [...new Set(candidates.map((p) => path.resolve(p)))];
  let topLevelApprovalPolicy: string | undefined;
  const approvals: CodexApprovals = {
    plugin: { tools: new Map() },
    standalone: { tools: new Map() }
  };
  let observedConfigPath: string | undefined;
  let policySourcePath: string | undefined;

  for (const configPath of uniqueCandidates) {
    try {
      const stat = fs.lstatSync(configPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        continue;
      }
      const raw = fs.readFileSync(configPath, 'utf8');
      observedConfigPath = configPath;
      const policy = parseCodexApprovalConfig(raw, effectiveMarketplace, approvals);
      if (policy !== undefined) {
        topLevelApprovalPolicy = policy;
        policySourcePath = configPath;
      }
    } catch {}
  }

  const { plugin, standalone } = approvals;
  const server = plugin.unresolved || plugin.defaultApproved !== undefined || plugin.tools.size > 0 ? plugin : standalone;
  const allApproved = !server.unresolved && options.destructiveTools?.length &&
    options.destructiveTools.every((tool) => server.tools.get(tool) ?? server.defaultApproved);
  if (topLevelApprovalPolicy === 'never' && !allApproved) {
    const sourcePath = policySourcePath ?? observedConfigPath;
    const detail = `Inspected ${sourcePath} (read-only): top-level approval_policy="never" is set and doctor could not confirm approval for all destructive Secondnature MCP tools. Codex may reject mutating sn_* calls. Run interactively with approvals, pass --approve-for-me, or configure ${approvalSnippet} in Codex config.toml and check for per-tool overrides.`;
    return {
      check: { name: 'host-approval-policy', passed: true, detail },
      runtimePermission: {
        verifiedByDoctor: false,
        state: 'blocked_by_config_never',
        configPath: sourcePath,
        detail
      },
      warnings: [detail]
    };
  }

  if (topLevelApprovalPolicy === 'never') {
    const sourcePath = policySourcePath ?? observedConfigPath;
    const detail = `Inspected ${sourcePath} (read-only): top-level approval_policy="never" appears alongside approvals covering all destructive Secondnature MCP tools. Verify live execution in Codex because doctor does not run Codex runtime policy enforcement.`;
    return {
      check: { name: 'host-approval-policy', passed: true, detail },
      runtimePermission: {
        verifiedByDoctor: false,
        state: 'configured_in_toml',
        configPath: sourcePath,
        detail
      },
      warnings: []
    };
  }

  const destructiveCount = options.destructiveTools?.length ?? 9;
  const detail = observedConfigPath
    ? `Inspected ${observedConfigPath} (read-only): no blocking top-level approval_policy="never" detected. Local install checks do not verify Codex runtime MCP approvals: ${destructiveCount} mutating sn_* tools declare destructiveHint=true (2 read-only and 7 strictly additive tools declare destructiveHint=false and auto-approve under mode="auto"; interactive Codex prompts on destructive tools; non-interactive codex exec requires --approve-for-me or ${approvalSnippet} in Codex config.toml).`
    : `Local install and stdio server checks do not verify Codex runtime MCP approvals. ${destructiveCount} mutating sn_* tools declare destructiveHint=true (2 read-only and 7 strictly additive tools declare destructiveHint=false and auto-approve under mode="auto"): interactive Codex prompts on destructive tools; non-interactive codex exec requires --approve-for-me or ${approvalSnippet} in Codex config.toml (approval_policy="never" without tool approval rejects destructive sn_* calls).`;

  return {
    check: { name: 'host-approval-policy', passed: true, detail },
    runtimePermission: {
      verifiedByDoctor: false,
      state: 'unverified_host_runtime',
      ...(observedConfigPath ? { configPath: observedConfigPath } : {}),
      detail
    },
    warnings: []
  };
}

export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  const requestedMarketplaceName = normalizeMarketplaceName(options.marketplaceName);

  if (options.pluginDir) {
    const resolvedPluginDir = path.resolve(options.pluginDir);
    const recoveryPaths = findLeftoverRecoveryPaths([path.dirname(resolvedPluginDir)]);
    let lstat: fs.Stats | undefined;
    try {
      lstat = fs.lstatSync(resolvedPluginDir);
    } catch {}
    if (!lstat) {
      const checks: DoctorCheck[] = [
        {
          name: 'plugin-directory',
          passed: false,
          detail: `Plugin directory not found at ${resolvedPluginDir}`
        }
      ];
      const issues: string[] = [`Plugin directory not found at ${resolvedPluginDir}`];
      if (recoveryPaths.length > 0) {
        const recDetail = `Found interrupted-install recovery artifact(s) near missing target: ${recoveryPaths.join(', ')}. Inspect and manually restore or delete these directories; doctor will not auto-delete or execute unverified files.`;
        checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
        issues.push(recDetail);
      }
      return {
        status: recoveryPaths.length > 0 ? 'issues' : 'unavailable',
        pluginDir: resolvedPluginDir,
        marketplaceName: requestedMarketplaceName,
        skills: [],
        agentTemplates: [],
        installedAgents: [],
        ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
        checks,
        issues
      };
    }
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
      const detail = `${resolvedPluginDir} is not a regular directory`;
      return {
        status: 'issues',
        pluginDir: resolvedPluginDir,
        marketplaceName: requestedMarketplaceName,
        skills: [],
        agentTemplates: [],
        installedAgents: [],
        ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
        checks: [{ name: 'plugin-directory', passed: false, detail }],
        issues: [detail]
      };
    }

    const validation = validatePluginBundle(resolvedPluginDir);
    const checks = [...validation.checks];
    const issues = [...validation.issues];
    if (recoveryPaths.length > 0) {
      const detail = `Found leftover interrupted-install directories: ${recoveryPaths.join(', ')}. Inspect and manually remove or restore them.`;
      checks.push({ name: 'staging-hygiene', passed: false, detail });
      issues.push(detail);
    }
    if (validation.valid && validation.mcpServerCommand) {
      const startup = runMcpServerStartupCheck(resolvedPluginDir, validation.mcpServerCommand);
      checks.push(startup);
      if (!startup.passed) {
        issues.push(startup.detail);
      }
    }

    const adjacentMarketplacePath = path.join(
      path.dirname(resolvedPluginDir),
      '.agents',
      'plugins',
      'marketplace.json'
    );
    const hasAdjacentMarketplace = pathEntryExistsNoFollow(adjacentMarketplacePath);
    let detectedMarketplaceName: string | undefined;

    if (hasAdjacentMarketplace) {
      try {
        const adjacentCatalog = readExistingMarketplace(adjacentMarketplacePath);
        detectedMarketplaceName = getMarketplaceCatalogName(adjacentCatalog);
        if (requestedMarketplaceName) {
          if (detectedMarketplaceName !== requestedMarketplaceName) {
            const detail = `marketplace.json name "${detectedMarketplaceName ?? '(missing)'}" does not match expected --marketplace-name "${requestedMarketplaceName}"`;
            checks.push({ name: 'marketplace-catalog', passed: false, detail });
            issues.push(detail);
          } else {
            checks.push({
              name: 'marketplace-catalog',
              passed: true,
              detail: `marketplace.json (${detectedMarketplaceName}) matches --marketplace-name`
            });
          }
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        checks.push({ name: 'marketplace-catalog', passed: false, detail });
        issues.push(detail);
      }
    } else if (requestedMarketplaceName) {
      const detail = `Missing marketplace.json at ${adjacentMarketplacePath} for expected --marketplace-name "${requestedMarketplaceName}"`;
      checks.push({ name: 'marketplace-catalog', passed: false, detail });
      issues.push(detail);
    }

    const hostApproval = inspectCodexHostApprovalPolicy({
      marketplaceName: detectedMarketplaceName ?? requestedMarketplaceName
    });
    checks.push(hostApproval.check);

    return {
      status: issues.length === 0 ? 'available' : 'issues',
      pluginDir: resolvedPluginDir,
      marketplacePath: hasAdjacentMarketplace ? adjacentMarketplacePath : undefined,
      marketplaceName: detectedMarketplaceName ?? requestedMarketplaceName,
      version: validation.version,
      skills: validation.skills,
      agentTemplates: validation.agentTemplates,
      installedAgents: [],
      mcpServerCommand: validation.mcpServerCommand,
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      runtimePermission: hostApproval.runtimePermission,
      ...(hostApproval.warnings.length > 0 ? { warnings: hostApproval.warnings } : {}),
      checks,
      issues
    };
  }

  const mode: InstallMode = options.mode ?? 'personal';
  const layout = resolveInstallLayout(mode, options.targetDir);
  const pathSafetyErrors: string[] = [];
  for (const [checkDir, label] of [
    [path.dirname(layout.pluginDir), 'plugin parent'],
    [layout.agentsPluginsDir, 'marketplace parent']
  ] as const) {
    try {
      assertCreatableDirectoryPath(checkDir, layout.targetDir, label);
    } catch (error) {
      pathSafetyErrors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (pathSafetyErrors.length > 0) {
    const detail = [...new Set(pathSafetyErrors)].join('; ');
    return {
      status: 'issues',
      mode,
      targetDir: layout.targetDir,
      pluginDir: layout.pluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: requestedMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      checks: [{ name: 'path-safety', passed: false, detail }],
      issues: [detail]
    };
  }
  const recoveryPaths = findLeftoverRecoveryPaths([
    path.dirname(layout.pluginDir),
    layout.agentsPluginsDir
  ]);
  const primaryInspection = inspectExistingPluginDir(layout.pluginDir);
  const legacyInspection =
    layout.legacyPluginDir && primaryInspection.kind === 'absent'
      ? inspectExistingPluginDir(layout.legacyPluginDir)
      : undefined;

  let marketplaceHasSecondnature = false;
  let marketplaceError: string | undefined;
  let marketplaceCatalog: MarketplaceCatalog | undefined;

  if (pathEntryExistsNoFollow(layout.marketplacePath)) {
    try {
      marketplaceCatalog = readExistingMarketplace(layout.marketplacePath);
      marketplaceHasSecondnature = (marketplaceCatalog?.plugins ?? []).some(
        (plugin) => plugin && plugin.name === PLUGIN_NAME
      );
    } catch (error) {
      marketplaceError = error instanceof Error ? error.message : String(error);
    }
  }

  const actualMarketplaceName = getMarketplaceCatalogName(marketplaceCatalog);
  const usingLegacyCodex =
    primaryInspection.kind === 'absent' &&
    isLegacyRepoCodexInspection(legacyInspection, layout.targetDir, marketplaceCatalog);
  const activeInspection = usingLegacyCodex ? legacyInspection! : primaryInspection;
  const activePluginDir = activeInspection.path;

  if (
    activeInspection.kind === 'absent' &&
    !marketplaceHasSecondnature &&
    !marketplaceError
  ) {
    const legacyAntigravityNote =
      legacyInspection?.kind === 'secondnature_antigravity'
        ? ` (Secondnature for Antigravity is present at ${legacyInspection.path} and does not conflict with the current Codex repo install)`
        : '';
    const checks: DoctorCheck[] = [
      {
        name: 'installation-presence',
        passed: false,
        detail: `Secondnature is not installed for ${mode} marketplace at ${layout.targetDir}${legacyAntigravityNote}`
      }
    ];
    const issues: string[] = [];
    if (recoveryPaths.length > 0) {
      const recDetail = `Found interrupted-install recovery artifact(s) even though target plugin directory is absent: ${recoveryPaths.join(', ')}. Inspect the backup/staging directory and manually restore or delete it; doctor does not auto-delete or execute unverified recovery files.`;
      checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
      issues.push(recDetail);
    }
    return {
      status: recoveryPaths.length > 0 ? 'issues' : 'unavailable',
      mode,
      targetDir: layout.targetDir,
      pluginDir: layout.pluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: requestedMarketplaceName ?? actualMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      checks,
      issues
    };
  }

  const checks: DoctorCheck[] = [];
  const issues: string[] = [];

  if (activeInspection.kind === 'absent') {
    const detail = `Marketplace references "${PLUGIN_NAME}" (or marketplace.json is corrupt), but plugin directory is missing at ${layout.pluginDir}`;
    checks.push({ name: 'installation-presence', passed: false, detail });
    issues.push(detail);
    if (marketplaceError) {
      checks.push({ name: 'marketplace-catalog', passed: false, detail: marketplaceError });
      issues.push(marketplaceError);
    }
    if (recoveryPaths.length > 0) {
      const recDetail = `Found interrupted-install recovery artifact(s): ${recoveryPaths.join(', ')}. Inspect and manually restore or remove them.`;
      checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
      issues.push(recDetail);
    }
    return {
      status: 'issues',
      mode,
      targetDir: layout.targetDir,
      pluginDir: layout.pluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: actualMarketplaceName ?? requestedMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      checks,
      issues
    };
  }

  if (activeInspection.kind !== 'secondnature_codex') {
    const detail = formatOwnershipRejection('install', activeInspection, mode);
    checks.push({ name: 'installation-ownership', passed: false, detail });
    issues.push(detail);
    if (recoveryPaths.length > 0) {
      const recDetail = `Found leftover interrupted-install directories: ${recoveryPaths.join(', ')}`;
      checks.push({ name: 'recovery-artifacts', passed: false, detail: recDetail });
      issues.push(recDetail);
    }
    return {
      status: 'issues',
      mode,
      targetDir: layout.targetDir,
      pluginDir: activePluginDir,
      marketplacePath: layout.marketplacePath,
      marketplaceName: actualMarketplaceName ?? requestedMarketplaceName,
      skills: [],
      agentTemplates: [],
      installedAgents: [],
      ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
      checks,
      issues
    };
  }

  checks.push({
    name: 'installation-ownership',
    passed: true,
    detail: usingLegacyCodex
      ? `Verified legacy v0.1.1 Secondnature for Codex repo install at ${activePluginDir}; run "upgrade --mode repo" to migrate to ${layout.pluginDir}`
      : `Verified Secondnature for Codex ownership at ${activePluginDir}`
  });

  if (recoveryPaths.length > 0) {
    const detail = `Found leftover interrupted-install directories: ${recoveryPaths.join(', ')}`;
    checks.push({ name: 'staging-hygiene', passed: false, detail });
    issues.push(detail);
  }

  const validation = validatePluginBundle(activePluginDir);
  checks.push(...validation.checks);
  issues.push(...validation.issues);

  const startup = validation.valid && validation.mcpServerCommand
    ? probeMcpServer(activePluginDir, validation.mcpServerCommand)
    : undefined;
  if (startup) {
    checks.push(startup.check);
    if (!startup.check.passed) {
      issues.push(startup.check.detail);
    }
  }

  const existingRecord = activeInspection.record;
  if (existingRecord) {
    if (validation.version && existingRecord.version !== validation.version) {
      const detail = `${INSTALL_RECORD_FILENAME} version "${existingRecord.version}" does not match plugin.json "${validation.version}"`;
      checks.push({ name: 'install-record', passed: false, detail });
      issues.push(detail);
    } else {
      checks.push({
        name: 'install-record',
        passed: true,
        detail: `${INSTALL_RECORD_FILENAME} verified (host=${existingRecord.host ?? 'codex'}, mode=${existingRecord.mode}, version=${existingRecord.version})`
      });
    }
  }

  if (marketplaceError) {
    checks.push({ name: 'marketplace-catalog', passed: false, detail: marketplaceError });
    issues.push(marketplaceError);
  } else if (!marketplaceCatalog) {
    const detail = `Missing marketplace.json at ${layout.marketplacePath}`;
    checks.push({ name: 'marketplace-catalog', passed: false, detail });
    issues.push(detail);
  } else {
    const matchingEntries = (marketplaceCatalog.plugins ?? []).filter(
      (plugin) => plugin && plugin.name === PLUGIN_NAME
    );
    const catalogErrors: string[] = [];
    if (!actualMarketplaceName) {
      catalogErrors.push('marketplace.json is missing a non-empty "name" field');
    } else if (requestedMarketplaceName && actualMarketplaceName !== requestedMarketplaceName) {
      catalogErrors.push(
        `marketplace.json name "${actualMarketplaceName}" does not match expected --marketplace-name "${requestedMarketplaceName}"`
      );
    } else if (
      !requestedMarketplaceName &&
      existingRecord?.marketplaceName &&
      actualMarketplaceName !== existingRecord.marketplaceName
    ) {
      catalogErrors.push(
        `marketplace.json name "${actualMarketplaceName}" does not match install record marketplaceName "${existingRecord.marketplaceName}"`
      );
    }
    if (matchingEntries.length === 0) {
      catalogErrors.push(`marketplace.json does not register "${PLUGIN_NAME}"`);
    } else {
      if (matchingEntries.length > 1) {
        catalogErrors.push(
          `marketplace.json contains ${matchingEntries.length} duplicate "${PLUGIN_NAME}" entries`
        );
      }
      for (const entry of matchingEntries) {
        if (entry.source?.source !== 'local') {
          catalogErrors.push(`marketplace entry source.source must be "local"`);
        }
        if (typeof entry.source?.path !== 'string' || !entry.source.path.startsWith('./')) {
          catalogErrors.push(`marketplace entry source.path must be a relative path starting with "./"`);
        } else {
          const resolvedSource = resolveComparablePath(path.resolve(layout.targetDir, entry.source.path));
          if (resolvedSource !== resolveComparablePath(activePluginDir)) {
            catalogErrors.push(
              `marketplace entry source.path "${entry.source.path}" resolves to ${resolvedSource}, expected ${activePluginDir}`
            );
          }
        }
      }
    }
    const rawMarketplace = fs.readFileSync(layout.marketplacePath, 'utf8');
    const hardcoded = findHardcodedMachinePaths(rawMarketplace);
    if (hardcoded.length > 0) {
      catalogErrors.push(`marketplace.json contains hardcoded machine paths: ${hardcoded.join(', ')}`);
    }
    if (catalogErrors.length === 0) {
      checks.push({
        name: 'marketplace-catalog',
        passed: true,
        detail: `marketplace.json (${actualMarketplaceName}) registers "${PLUGIN_NAME}" -> ${matchingEntries[0]!.source.path}`
      });
    } else {
      const detail = catalogErrors.join('; ');
      checks.push({ name: 'marketplace-catalog', passed: false, detail });
      issues.push(detail);
    }
  }

  const installedAgents = findTrackedInstalledAgents(
    layout.codexAgentsDir,
    existingRecord?.installedAgents ?? []
  );
  const trackedAgentCount = existingRecord?.installedAgents.length ?? 0;
  if (trackedAgentCount > 0) {
    const missingAgents = (existingRecord?.installedAgents ?? [])
      .map((rec) => rec.filename)
      .filter((filename) => !installedAgents.includes(filename));
    checks.push({
      name: 'agent-roles-dir',
      passed: missingAgents.length === 0,
      detail:
        missingAgents.length === 0
          ? `${installedAgents.length} role definition(s) verified in ${layout.codexAgentsDir}`
          : `Missing ${missingAgents.length} tracked role definition(s) in ${layout.codexAgentsDir}: ${missingAgents.join(', ')}`
    });
    if (missingAgents.length > 0) {
      issues.push(`Missing tracked role definition(s) in ${layout.codexAgentsDir}: ${missingAgents.join(', ')}`);
    }
  }

  const hostApproval = inspectCodexHostApprovalPolicy({
    destructiveTools: startup?.destructiveTools,
    mode,
    targetDir: layout.targetDir,
    explicitTargetDir: options.targetDir !== undefined,
    marketplaceName: actualMarketplaceName ?? requestedMarketplaceName ?? existingRecord?.marketplaceName
  });
  checks.push(hostApproval.check);

  const staleMarketplaceWarnings = inspectStaleLocalMarketplaces(
    hostApproval.runtimePermission.configPath ??
      (layout.effectiveCodexHome ? path.join(layout.effectiveCodexHome, 'config.toml') : undefined)
  );
  const combinedWarnings = [...hostApproval.warnings, ...staleMarketplaceWarnings];

  return {
    status: issues.length === 0 ? 'available' : 'issues',
    mode,
    targetDir: layout.targetDir,
    pluginDir: activePluginDir,
    marketplacePath: layout.marketplacePath,
    marketplaceName: actualMarketplaceName ?? requestedMarketplaceName ?? existingRecord?.marketplaceName,
    version: validation.version,
    ...(layout.effectiveCodexHome ? { effectiveCodexHome: layout.effectiveCodexHome } : {}),
    agentsDir: layout.codexAgentsDir,
    skills: validation.skills,
    agentTemplates: validation.agentTemplates,
    installedAgents,
    mcpServerCommand: validation.mcpServerCommand,
    ...(recoveryPaths.length > 0 ? { recoveryPaths } : {}),
    runtimePermission: hostApproval.runtimePermission,
    ...(combinedWarnings.length > 0 ? { warnings: combinedWarnings } : {}),
    checks,
    issues
  };
}

