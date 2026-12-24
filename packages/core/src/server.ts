import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  deliveryReceipt,
  planFinalize,
  planSubmit,
  projectControl,
  projectInit,
  projectStatus,
  proposalApprove,
  proposalCreate,
  recordResearch,
  ticketClaim,
  ticketTransition,
  ticketUpsert,
  updateBrief,
  verifyDelivery
} from './engine.js';
import {
  DELIVERY_RECEIPT_APP_URI,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_META,
  PROPOSAL_REVIEW_APP_URI,
  loadMcpAppHtml,
  makeMcpAppToolMeta
} from './mcp-apps.js';
import { runWithGitContextCache } from './hygiene.js';
import type { DeliveryReceipt } from './receipt.js';
import { getProjectPaths, loadProjectState } from './storage.js';
import { HARD_SAFETY_CEILINGS, SecondnatureError } from './types.js';

export const SERVER_NAME = 'secondnature-core';
export const SERVER_VERSION = '1.1.0';
const MAX_STRUCTURED_CONTENT_BYTES = 512_000;
const PATH_SAMPLE_SIZE = 5;
const compactSchema = z.boolean().optional().describe('Summarize successful results. Omit for full detail.');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pathSummary(name: string, paths: unknown): Record<string, unknown> {
  if (!Array.isArray(paths)) return {};
  return {
    [`${name}Count`]: paths.length,
    [`${name}Sample`]: paths.slice(0, PATH_SAMPLE_SIZE)
  };
}

function compactManifest(manifest: Record<string, unknown>): Record<string, unknown> {
  const { snapshotDiffBase, artifactHashes, changedFiles, artifactPaths, ...identity } = manifest;
  return {
    ...identity,
    ...pathSummary('changedFiles', changedFiles),
    ...pathSummary('artifactPaths', artifactPaths)
  };
}

function previousVerification(record: unknown): Record<string, unknown> | null {
  if (!isRecord(record)) return null;
  const { revisionId, verifiedAt, supersededAt, supersededReason } = record;
  return {
    revisionId,
    verifiedAt,
    ...(supersededAt ? { supersededAt } : {}),
    ...(supersededReason ? { supersededReason } : {})
  };
}

function projectResponse(payload: Record<string, unknown>, compact?: boolean): Record<string, unknown> {
  if (!compact || !isRecord(payload.status)) return payload;
  const {
    originalRequest, deliveryManifestChangedFiles, deliveryManifestArtifactPaths,
    recordPaths, deliveryManifest, verification, leases, ...status
  } = payload.status;
  if (isRecord(leases)) {
    const { items, ...counts } = leases;
    status.leases = counts;
  }
  if (isRecord(verification)) {
    const { artifactPaths, lastVerifiedDelivery, ...live } = verification;
    status.verification = { ...live, lastVerifiedDelivery: previousVerification(lastVerifiedDelivery) };
  }
  const { standaloneReview } = status;
  if (isRecord(standaloneReview)) {
    const manifest = standaloneReview.deliveryManifest;
    status.standaloneReview = {
      ...standaloneReview,
      deliveryManifest: isRecord(manifest) ? compactManifest(manifest) : manifest
    };
  }
  status.deliveryManifest = isRecord(deliveryManifest) ? compactManifest(deliveryManifest) : deliveryManifest;
  if (!payload.recordPaths) status.recordPaths = recordPaths;
  return { ...payload, compact: true, status };
}

function verificationResponse(payload: Record<string, unknown>, compact?: boolean): Record<string, unknown> {
  if (!compact) return payload;
  if (payload.recorded === 'manifest') {
    return { ...compactManifest(payload), compact: true };
  }
  const { deliveryManifest, ...evaluation } = payload;
  if (evaluation.lastVerifiedDelivery) {
    evaluation.lastVerifiedDelivery = previousVerification(evaluation.lastVerifiedDelivery);
  }
  const { currentWorkspace } = evaluation;
  if (isRecord(currentWorkspace)) {
    const { dirtyPaths, ...live } = currentWorkspace;
    evaluation.currentWorkspace = { ...live, ...pathSummary('dirtyPaths', dirtyPaths) };
  }
  return {
    ...evaluation,
    compact: true,
    deliveryManifest: isRecord(deliveryManifest) ? compactManifest(deliveryManifest) : deliveryManifest,
    nextAction: payload.currentlyVerified
      ? 'Inspect sn_delivery_receipt.'
      : 'Check for holds and resolve unmet conditions before proceeding.'
  };
}

function compactReceipt(receipt: DeliveryReceipt): Record<string, unknown> {
  return {
    scope: receipt.scope,
    runId: receipt.runId,
    workflowMode: receipt.workflowMode,
    reviewTopology: receipt.reviewTopology,
    ticketQaMode: receipt.ticketQaMode,
    phase: receipt.phase,
    holdState: receipt.holdState,
    summary: receipt.summary,
    integrity: compactManifest(receipt.integrity),
    checks: receipt.checks.map(({ id, status, evidenceLevel, summary }) => ({
      id, status, evidenceLevel,
      ...(status === 'fail' || status === 'open' ? { summary } : {})
    })),
    targetedReopen: receipt.targetedReopen,
    residualRisks: receipt.residualRisks,
    unmetConditions: receipt.unmetConditions
  };
}

function okResult(
  payload: Record<string, unknown>,
  structuredPayload?: Record<string, unknown>
): CallToolResult {
  const result: CallToolResult = {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: true, ...payload })
      }
    ]
  };
  if (structuredPayload) {
    try {
      const serialized = JSON.stringify(structuredPayload);
      if (Buffer.byteLength(serialized, 'utf8') < MAX_STRUCTURED_CONTENT_BYTES) {
        result.structuredContent = structuredPayload;
      }
    } catch {}
  }
  return result;
}

function errorResult(error: unknown): CallToolResult {
  const payload =
    error instanceof SecondnatureError
      ? {
          code: error.code,
          message: error.message,
          details: error.details ?? null
        }
      : {
          code: 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : String(error)
        };
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: false, error: payload })
      }
    ]
  };
}

function runSafely(
  fn: () => Record<string, unknown>,
  buildStructured?: (payload: Record<string, unknown>) => Record<string, unknown> | undefined
): CallToolResult {
  return runWithGitContextCache(() => {
    try {
      const payload = fn();
      const structured = buildStructured ? buildStructured(payload) : undefined;
      return okResult(payload, structured);
    } catch (error) {
      return errorResult(error);
    }
  });
}

function normalizeStringList(value: string[] | string): string[] {
  if (Array.isArray(value)) {
    return value;
  }
  const trimmed = value.trim();
  return trimmed ? [trimmed] : [];
}

const LOCAL_STATE_READONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};

const LOCAL_STATE_ADDITIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
};

const LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false
};

const LOCAL_STATE_DESTRUCTIVE_IDEMPOTENT_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false
};

const acceptanceCriterionSchema = z.string().regex(/\S/, 'An acceptance criterion cannot be blank.');

const ticketClaimItemSchema = z.object({
  ticketId: z.string().min(1),
  workerId: z.string().min(1),
  role: z.enum(['specialist', 'qa', 'integrator']),
  parentLeaseId: z.string().min(1).optional(),
  worktreePath: z.string().min(1).optional()
}).strict();

const structuralLimitsOverrideSchema = z
  .object({
    maxConcurrentWorkers: z.number().int().positive().optional(),
    maxDelegationDepth: z.number().int().positive().optional(),
    maxCorrectionAttempts: z.number().int().positive().optional(),
    maxProjectReopens: z.number().int().positive().optional(),
    maxDiskGrowthMb: z.number().int().positive().optional(),
    maxPreviewMb: z.number().int().positive().optional(),
    leaseTtlSeconds: z.number().int().positive().optional()
  })
  .optional();

const researchSourceSchema = z.object({
  url: z.string().min(1),
  title: z.string().optional(),
  retrievedAt: z.string().optional()
});

const decisionItemSchema = z.object({
  question: z.string().min(1),
  recommendation: z.string().min(1),
  chosen: z.string().min(1),
  alternatives: z.array(z.string()).optional(),
  consequences: z.string().min(1),
  decidedBy: z.enum(['user', 'engineering'])
});

const initialRequirementSchema = z.object({
  id: z.string().min(1).optional(),
  text: z.string().min(1),
  acceptanceCriteria: z.array(acceptanceCriterionSchema).optional()
});

const assignmentTypeSchema = z
  .enum(['full_build', 'research', 'design', 'review', 'optimize'])
  .optional()
  .describe('Use "full_build" for builds and fixes; never "fix".');

const rewardHackingCodeSchema = z.enum([
  'SKIPPED_OR_FOCUSED_TEST',
  'ADDED_SUPPRESSION_DIRECTIVE',
  'DELETED_TEST_FILE',
  'ADDED_TARGETED_SUPPRESSION',
  'REMOVED_TEST_ASSERTIONS'
]);

const browserHostSurfaceSchema = z.enum([
  'host_browser_subagent',
  'desktop_app_browser',
  'host_mcp_browser',
  'local_unsandboxed_browser',
  'native_app_window',
  'unverified_sandboxed_cli',
  'unverified_headless',
  'non_ui_product'
]);

const REFERENCE_RESOURCES = [
  {
    name: 'visual-ux-rubric',
    uri: 'secondnature://references/visual-ux-rubric',
    relPath: path.join('rubrics', 'visual-ux-rubric.md'),
    mimeType: 'text/markdown',
    title: 'Secondnature Visual UX/UI Rubric',
    description: 'Authoritative 7-dimension Visual UX/UI rubric, Shipped Product Test, and AI Slop Audit.'
  },
  {
    name: 'preview-shell',
    uri: 'secondnature://references/preview-shell',
    relPath: path.join('templates', 'preview-shell.html'),
    mimeType: 'text/html',
    title: 'Secondnature Preview Shell Template',
    description: 'Standalone interactive preview HTML shell template with pixel-nature favicon.'
  },
  {
    name: 'secondnature-config',
    uri: 'secondnature://references/secondnature-config',
    relPath: path.join('templates', 'SECONDNATURE.md'),
    mimeType: 'text/markdown',
    title: 'SECONDNATURE.md Configuration Template',
    description: 'Human-readable workspace preference and structural limit template.'
  }
] as const;

function resolvePluginRoot(overrideRoot?: string): string | undefined {
  const candidates = [
    overrideRoot,
    process.env.PLUGIN_ROOT,
    process.env.SECONDNATURE_PLUGIN_ROOT,
    process.env.CLAUDE_PLUGIN_ROOT
  ];
  for (const candidate of candidates) {
    if (candidate && candidate.trim().length > 0) {
      return path.resolve(candidate.trim());
    }
  }
  const bundleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const bundledReferences = path.join(bundleRoot, 'skills', 'secondnature', 'references');
  if (fs.existsSync(bundledReferences) && fs.statSync(bundledReferences).isDirectory()) {
    return bundleRoot;
  }
  return undefined;
}

export function createSecondnatureServer(defaultDataRoot?: string, defaultPluginRoot?: string): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION
  });

  const pluginRoot = resolvePluginRoot(defaultPluginRoot);
  if (pluginRoot) {
    const referencesRoot = path.join(pluginRoot, 'skills', 'secondnature', 'references');
    for (const spec of REFERENCE_RESOURCES) {
      const filePath = path.join(referencesRoot, spec.relPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        server.registerResource(
          spec.name,
          spec.uri,
          {
            title: spec.title,
            description: spec.description,
            mimeType: spec.mimeType
          },
          async (uri) => ({
            contents: [
              {
                uri: uri.href,
                mimeType: spec.mimeType,
                text: fs.readFileSync(filePath, 'utf8')
              }
            ]
          })
        );
      }
    }
  }

  const appResources = [
    {
      name: 'proposal-review-app',
      uri: PROPOSAL_REVIEW_APP_URI,
      appId: 'proposal-review' as const,
      title: 'Secondnature Proposal Review App',
      description: 'Interactive SEP-1865 proposal review UI showing scope, requirements, tickets, preview, and approval actions.'
    },
    {
      name: 'delivery-receipt-app',
      uri: DELIVERY_RECEIPT_APP_URI,
      appId: 'delivery-receipt' as const,
      title: 'Secondnature Delivery Receipt App',
      description: 'Interactive SEP-1865 delivery receipt UI with verdict hero, KPI strip, requirements, findings, and audit tabs.'
    }
  ];
  for (const appSpec of appResources) {
    server.registerResource(
      appSpec.name,
      appSpec.uri,
      {
        title: appSpec.title,
        description: appSpec.description,
        mimeType: MCP_APP_MIME_TYPE,
        _meta: MCP_APP_RESOURCE_META
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: MCP_APP_MIME_TYPE,
            text: await loadMcpAppHtml(appSpec.appId),
            _meta: MCP_APP_RESOURCE_META
          }
        ]
      })
    );
  }

  const withDefaultRoot = <T extends { dataRoot?: string }>(args: T): T => ({
    ...args,
    dataRoot: args.dataRoot ?? defaultDataRoot
  });

  server.registerTool(
    'sn_project_init',
    {
      title: 'Initialize or attach Secondnature project (additive)',
      description:
        'Initialize external private 4-record project state outside the workspace and containing Git worktree, preserve the verbatim user request (default sensitiveInputHandling="reject"), optionally record initialResearch/initialDecisions atomically, load SECONDNATURE.md, and snapshot git/disk baseline. Refuses run archiving or proposal-invalidating upgrades; use sn_project_reset for those.',
      annotations: LOCAL_STATE_ADDITIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        originalRequest: z.string().min(1),
        assignmentType: assignmentTypeSchema,
        workflowMode: z.enum(['full', 'focused']).optional(),
        hasUi: z.boolean().optional(),
        runRequestId: z.string().min(1).optional(),
        strictCriterionCoverage: z.boolean().optional(),
        sensitiveInputHandling: z.enum(['warn', 'redact', 'reject']).optional(),
        initialRequirements: z.array(initialRequirementSchema).optional(),
        initialResearch: z
          .object({
            topic: z.string().min(1),
            conclusion: z.string().min(1),
            sources: z.array(researchSourceSchema).optional(),
            localEvidence: z.array(z.string().min(1)).optional(),
            alternatives: z.array(z.string()).optional(),
            constraints: z.array(z.string()).optional()
          })
          .optional(),
        initialDecisions: z.array(decisionItemSchema).optional(),
        limitOverrides: structuralLimitsOverrideSchema,
        compact: compactSchema,
        dataRoot: z.string().optional()
      }
    },
    async ({ compact, ...args }) =>
      runSafely(() => projectResponse(
        projectInit(withDefaultRoot({ ...args, startNewRun: false, allowDestructiveMutation: false })),
        compact
      ))
  );

  server.registerTool(
    'sn_project_reset',
    {
      title: 'Archive run or apply proposal-invalidating project upgrade',
      description:
        'Destructive lifecycle tool that archives a previous run (startNewRun=true with optional expectedCurrentRunId and runRequestId deduplication) or upgrades workflowMode, hasUi, or structural limits on an existing run with an active proposal.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        originalRequest: z.string().min(1),
        assignmentType: assignmentTypeSchema,
        workflowMode: z.enum(['full', 'focused']).optional(),
        hasUi: z.boolean().optional(),
        startNewRun: z.boolean().optional(),
        runRequestId: z.string().min(1).optional(),
        expectedCurrentRunId: z.string().min(1).optional(),
        strictCriterionCoverage: z.boolean().optional(),
        sensitiveInputHandling: z.enum(['warn', 'redact', 'reject']).optional(),
        initialRequirements: z.array(initialRequirementSchema).optional(),
        limitOverrides: structuralLimitsOverrideSchema,
        compact: compactSchema,
        dataRoot: z.string().optional()
      }
    },
    async ({ compact, ...args }) =>
      runSafely(() => projectResponse(
        projectInit(withDefaultRoot({ ...args, startNewRun: args.startNewRun ?? true, allowDestructiveMutation: true })),
        compact
      ))
  );

  server.registerTool(
    'sn_project_status',
    {
      title: 'Inspect compact project status (read-only)',
      description:
        'Read-only inspection returning compact anti-drift summary, exact recordPaths (including receipt.md and visualQaDir), active reviewTopology/ticketQaMode, live verification/manifest inputs, targeted carryover audit, activeWorkerLeases, and hold state without modifying any file or lock.',
      annotations: LOCAL_STATE_READONLY_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        compact: compactSchema,
        dataRoot: z.string().optional()
      }
    },
    async ({ compact, ...args }) =>
      runSafely(
        () => projectResponse(projectStatus(withDefaultRoot(args)), compact),
        (payload) => ({ ok: true, ...payload })
      )
  );

  server.registerTool(
    'sn_project_control',
    {
      title: 'Manage project holds, leases, and escalated ticket recovery',
      description:
        'Mutating control-plane tool to reconcile expired worker leases, release a specific lease, set or clear explicit hold states (PAUSED_USER, STOPPED_LIMIT, BLOCKED_PERMISSION), or unblock escalated tickets with explicit humanApprovalNote.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        reconcileExpiredLeases: z.boolean().optional(),
        releaseLeaseId: z.string().min(1).optional(),
        pausePhase: z.enum(['PAUSED_USER', 'STOPPED_LIMIT', 'BLOCKED_PERMISSION']).optional(),
        resume: z.boolean().optional(),
        unblockTicketId: z.string().min(1).optional(),
        humanApprovalNote: z.string().optional(),
        compact: compactSchema,
        dataRoot: z.string().optional()
      }
    },
    async ({ compact, ...args }) => runSafely(() => projectResponse(projectControl(withDefaultRoot(args)), compact))
  );

  server.registerTool(
    'sn_delivery_receipt',
    {
      title: 'Generate inspectable delivery receipt with evidence provenance (read-only)',
      description:
        'Read-only tool returning a structured JSON and Markdown delivery receipt distinguishing engine_verified digests/hygiene/audit checks, receipt_parsed test outputs, and agent_reported reviews/visual inspection, plus requirement traceability, residual risks, and unmet conditions.',
      annotations: LOCAL_STATE_READONLY_ANNOTATIONS,
      _meta: makeMcpAppToolMeta(DELIVERY_RECEIPT_APP_URI),
      inputSchema: {
        workspacePath: z.string().min(1),
        scope: z.enum(['build', 'standalone']).optional(),
        format: z.enum(['both', 'json', 'markdown']).optional(),
        compact: z.boolean().optional().describe('Summarize text, default to JSON and keep full structured app data.'),
        dataRoot: z.string().optional()
      }
    },
    async ({ compact, ...args }) =>
      runWithGitContextCache(() => {
        try {
          const format = args.format ?? (compact ? 'json' : 'both');
          const full = deliveryReceipt(
            withDefaultRoot({
              ...args,
              format: format === 'json' ? 'json' : 'both'
            })
          );
          const { markdown: _unusedMarkdown, ...withoutMarkdown } = full;
          const { receipt, ...withoutReceipt } = full;
          const textPayload = format === 'markdown'
            ? withoutReceipt
            : compact
              ? { ...withoutReceipt, compact: true, receipt: compactReceipt(receipt as DeliveryReceipt) }
              : full;
          return okResult(textPayload, {
            ok: true,
            ...withoutMarkdown,
            workspacePath: args.workspacePath
          });
        } catch (error) {
          return errorResult(error);
        }
      })
  );

  server.registerTool(
    'sn_record_research',
    {
      title: 'Record primary-source or local research finding (additive)',
      description:
        'Append a concise research conclusion with dated primary-source URLs and/or localEvidence entries into decisions.md. Strictly additive: refuses invalidating an active proposal; pass scope="standalone" for isolated research or use sn_update_brief(mode="amend") to amend an approved build.',
      annotations: LOCAL_STATE_ADDITIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        topic: z.string().min(1),
        conclusion: z.string().min(1),
        sources: z.array(researchSourceSchema).optional(),
        localEvidence: z.array(z.string().min(1)).optional(),
        alternatives: z.array(z.string()).optional(),
        constraints: z.array(z.string()).optional(),
        scope: z.enum(['build', 'standalone']).optional(),
        attachToBuild: z.boolean().optional(),
        sensitiveInputHandling: z.enum(['warn', 'redact', 'reject']).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) =>
      runSafely(() =>
        recordResearch(
          withDefaultRoot({
            ...args,
            allowProposalInvalidation: false
          })
        )
      )
  );

  server.registerTool(
    'sn_update_brief',
    {
      title: 'Update brief with clarifications, duplicate-ID reconciliation, or amendments',
      description:
        'Record clarified requirements (text may be omitted when updating an existing ID) and user decisions, reconcile ambiguous legacy duplicate requirement IDs in place, or apply a formal amendment that invalidates affected downstream tickets and proposals into CHANGE_REVIEW.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        mode: z.enum(['clarify', 'amend']),
        requirements: z
          .array(
            z.object({
              id: z.string().min(1),
              text: z.string().min(1).optional(),
              status: z.enum(['active', 'amended', 'removed']).optional(),
              acceptanceCriteria: z.array(acceptanceCriterionSchema).optional()
            })
          )
          .optional(),
        reconcileDuplicateRequirementIds: z
          .array(
            z.object({
              index: z.number().int().nonnegative(),
              newId: z.string().min(1)
            })
          )
          .optional(),
        decisions: z.array(decisionItemSchema).optional(),
        openQuestions: z.array(z.string()).optional(),
        amendment: z
          .object({
            summary: z.string().min(1),
            verbatimText: z.string().min(1),
            affectedRequirementIds: z.array(z.string().min(1))
          })
          .optional(),
        sensitiveInputHandling: z.enum(['warn', 'redact', 'reject']).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => updateBrief(withDefaultRoot(args)))
  );

  server.registerTool(
    'sn_plan_submit',
    {
      title: 'Submit sealed independent architecture plan (additive)',
      description:
        'Submit Planner A or Planner B into isolated sealed storage bound to the current briefHash without exposing sibling plan contents. Strictly additive: identical retries deduplicate, while overwriting an occupied slot for the same briefHash is rejected until sn_plan_finalize(decision="reject_both").',
      annotations: LOCAL_STATE_ADDITIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        slot: z.enum(['A', 'B']),
        workerId: z.string().min(1),
        title: z.string().min(1),
        summary: z.string().min(1),
        architecture: z.string().min(1),
        tradeOffs: z.union([z.array(z.string()), z.string()]),
        risks: z.union([z.array(z.string()), z.string()]),
        dependencies: z.union([z.array(z.string()), z.string()]),
        dataRoot: z.string().optional()
      }
    },
    async (args) =>
      runSafely(() =>
        planSubmit(
          withDefaultRoot({
            ...args,
            tradeOffs: normalizeStringList(args.tradeOffs),
            risks: normalizeStringList(args.risks),
            dependencies: normalizeStringList(args.dependencies),
            allowOverwrite: false
          })
        )
      )
  );

  server.registerTool(
    'sn_plan_finalize',
    {
      title: 'Unlock sealed plans, reaffirm unchanged architecture, or record Critic verdict',
      description:
        'Allow an independent Critic worker to unlock sealed plans against the current briefHash, record the final plan selection (or single_plan when independent planning is disabled), or explicitly reaffirm an unchanged plan after non-amendment clarifications.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        action: z.enum(['unlock', 'record_review', 'reaffirm']),
        reviewerWorkerId: z.string().min(1),
        decision: z.enum(['select_A', 'select_B', 'combine', 'reject_both', 'single_plan']).optional(),
        selectedTitle: z.string().min(1).optional(),
        selectedArchitecture: z.string().min(1).optional(),
        rationale: z.string().min(1).optional(),
        expectedBriefHash: z.string().min(1).optional(),
        criteriaAssessment: z.record(z.string()).optional(),
        tradeOffs: z.array(z.string()).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => planFinalize(withDefaultRoot(args)))
  );

  server.registerTool(
    'sn_ticket_upsert',
    {
      title: 'Create or update dependency-ordered tickets',
      description:
        'Upsert project tickets with requirement traceability, disjoint ownedPaths, interface contracts, and DAG cycle validation. Materially changing an accepted/integrated ticket reopens it and downstream dependents and invalidates the proposal; repeating an identical payload is a no-op.',
      annotations: LOCAL_STATE_DESTRUCTIVE_IDEMPOTENT_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        tickets: z
          .array(
            z.object({
              id: z.string().min(1),
              title: z.string().min(1),
              description: z.string().min(1),
              discipline: z.string().min(1),
              requirementIds: z.array(z.string()),
              isTechnicalDependency: z.boolean().optional(),
              technicalJustification: z.string().optional(),
              dependencies: z.array(z.string()).optional(),
              ownedPaths: z.array(z.string().min(1)),
              interfaces: z.array(z.string()).optional(),
              acceptanceCriteria: z.array(z.string()),
              withdraw: z.boolean().optional()
            })
          )
          .min(1),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => ticketUpsert(withDefaultRoot(args)))
  );

  server.registerTool(
    'sn_proposal_create',
    {
      title: 'Create revision-locked build proposal with preview',
      description:
        'Validate fresh planning, requirement coverage, and isolated preview metadata, lock workflowMode/reviewTopology/ticketQaMode into immutable proposalHash, supersede any prior proposal, and enter AWAITING_APPROVAL.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      _meta: makeMcpAppToolMeta(PROPOSAL_REVIEW_APP_URI),
      inputSchema: {
        workspacePath: z.string().min(1),
        scopeSummary: z.string().min(1),
        exclusions: z.array(z.string()),
        risks: z.array(z.string()),
        preview: z.object({
          kind: z.enum(['interactive_ui', 'nonvisual_demo']),
          location: z.string().min(1),
          summary: z.string().min(1),
          journeys: z.array(z.string()),
          simulationsLabeled: z.boolean(),
          isolatedFromProduction: z.boolean(),
          contentHash: z
            .string()
            .optional()
            .describe('Optional. Omit to let Secondnature compute the preview digest automatically.')
        }),
        dataRoot: z.string().optional()
      }
    },
    async (args) =>
      runSafely(
        () => proposalCreate(withDefaultRoot(args)),
        (payload) => {
          let requirements: Array<{ id: string; text: string; criteriaCount: number }> = [];
          let tickets: Array<{
            id: string;
            title: string;
            discipline: string;
            ownedPaths: string[];
            requirementIds: string[];
            status: string;
          }> = [];
          try {
            const state = loadProjectState(getProjectPaths(args.workspacePath, args.dataRoot ?? defaultDataRoot));
            if (state) {
              requirements = state.requirements
                .filter((r) => r.status !== 'removed')
                .map((r) => ({
                  id: r.id,
                  text: r.text,
                  criteriaCount: r.acceptanceCriteria.length
                }));
              tickets = state.tickets
                .filter((t) => t.status !== 'WITHDRAWN')
                .map((t) => ({
                  id: t.id,
                  title: t.title,
                  discipline: t.discipline,
                  ownedPaths: t.ownedPaths,
                  requirementIds: t.requirementIds,
                  status: t.status
                }));
            }
          } catch {}
          return {
            ok: true,
            ...payload,
            workspacePath: args.workspacePath,
            scopeSummary: args.scopeSummary,
            exclusions: args.exclusions,
            risks: args.risks,
            preview: args.preview,
            requirements,
            tickets
          };
        }
      )
  );

  server.registerTool(
    'sn_proposal_approve',
    {
      title: 'Record user approval bound to exact proposalHash',
      description:
        'Approve, decline, or withdraw approval for the current proposal revision using its exact proposalHash; re-verifies brief, plan, ticket scope, policy, and live preview contents before unlocking ticket claiming, and revokes active leases and clears delivery evidence on withdrawal.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        proposalHash: z.string().min(1),
        approved: z.boolean(),
        approvalNote: z.string().optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => proposalApprove(withDefaultRoot(args)))
  );

  server.registerTool(
    'sn_ticket_claim',
    {
      title: 'Claim one ticket or an atomic batch of ticket leases',
      description:
        'Supply ticketId, workerId and role for one lease, or claims[] for an all-or-nothing batch in one workspace. Batch results are returned in claims[] in input order. Each claim checks approval, readiness, independent QA, ownership against existing and requested leases, concurrency, depth and disk limits.',
      annotations: LOCAL_STATE_ADDITIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        ...ticketClaimItemSchema.partial().shape,
        claims: z.array(ticketClaimItemSchema).min(1).max(HARD_SAFETY_CEILINGS.maxConcurrentWorkers).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => {
      const { claims, ticketId, workerId, role } = args;
      if (claims !== undefined) {
        return ticketClaim(withDefaultRoot({ ...args, claims }));
      }
      if (!ticketId || !workerId || !role) {
        throw new SecondnatureError('INVALID_TICKET_CLAIM', 'Supply ticketId, workerId and role, or a claims array.');
      }
      return ticketClaim(withDefaultRoot({ ...args, ticketId, workerId, role }));
    })
  );

  server.registerTool(
    'sn_ticket_transition',
    {
      title: 'Transition ticket status with independent QA and retry bounds',
      description:
        'Advance a ticket through IN_QA, ACCEPTED, REJECTED, INTEGRATED, or REOPENED while enforcing hold guards, author/integrator independence, zero-comment hygiene, per-issue retry bounds, identical-failure escalation, project-wide reopen cap, and optional single-use targeted re-verification.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        ticketId: z.string().min(1),
        leaseId: z.string().min(1).optional(),
        workerId: z.string().min(1),
        targetStatus: z.enum(['IN_QA', 'ACCEPTED', 'REJECTED', 'INTEGRATED', 'REOPENED']),
        summary: z.string().optional(),
        evidence: z.union([z.string(), z.array(z.string())]).optional(),
        issueId: z.string().min(1).optional(),
        failureSignature: z.string().optional(),
        reopenScope: z.enum(['full', 'targeted']).optional(),
        invalidateGates: z.array(z.enum(['maintainer', 'edge_cases', 'visual_qa'])).optional(),
        worktreePath: z.string().min(1).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) =>
      runSafely(() =>
        ticketTransition(
          withDefaultRoot({
            ...args,
            evidence: Array.isArray(args.evidence) ? args.evidence.join('\n') : args.evidence
          })
        )
      )
  );

  server.registerTool(
    'sn_verify_delivery',
    {
      title: 'Record delivery manifest or evaluate final delivery gate',
      description:
        'Record delivery manifest (minting an immutable manifestToken bound to run, proposal, preview, workspaceDigest, artifactDigest, and optional auditWaivers) or evaluate the authoritative VERIFIED/OPEN gate including diff-only hygiene and anti-reward-hacking checks. Use sn_record_tests, sn_record_review, and sn_record_visual_qa to record evidence.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        scope: z.enum(['build', 'standalone']).optional(),
        action: z.enum(['record_manifest', 'evaluate']),
        manifest: z
          .object({
            revisionId: z.string().min(1),
            baseRef: z.string().min(1).optional(),
            gitHead: z.string().optional(),
            changedFiles: z.array(z.string()),
            artifactPaths: z.array(z.string()).optional(),
            allowArtifactRemoval: z.boolean().optional(),
            artifactRemovalReason: z.string().min(1).optional(),
            auditWaivers: z
              .array(
                z.object({
                  code: rewardHackingCodeSchema,
                  path: z.string().min(1),
                  reason: z.string().min(1)
                })
              )
              .optional(),
            environment: z.string().min(1)
          })
          .optional(),
        hygieneFiles: z.array(z.string()).optional(),
        compact: compactSchema,
        dataRoot: z.string().optional()
      }
    },
    async ({ compact, ...args }) =>
      runSafely(
        () => verificationResponse(verifyDelivery(withDefaultRoot(args)), compact),
        (payload) => (args.action === 'evaluate' ? { ok: true, ...payload } : undefined)
      )
  );

  server.registerTool(
    'sn_record_tests',
    {
      title: 'Record end-of-phase tests with optional parsed receipt (additive)',
      description:
        'Record end-of-phase test evidence bound to the active manifestToken and live workspace digest. Optionally supply testReceipt (TAP/JUnit/Vitest/Jest JSON) so the engine cross-checks exit code and counts before promoting evidenceLevel to receipt_parsed. Rejects overwriting tests already recorded on the same manifestToken.',
      annotations: LOCAL_STATE_ADDITIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        testerWorkerId: z.string().min(1),
        manifestToken: z.string().min(1),
        revisionId: z.string().min(1),
        summary: z.string().min(1),
        suites: z.array(
          z.object({
            name: z.string().min(1),
            kind: z.enum(['e2e', 'integration', 'regression']),
            requirementIds: z.array(z.string().min(1)),
            criteria: z
              .array(
                z.object({
                  requirementId: z.string().min(1),
                  criterion: acceptanceCriterionSchema
                })
              )
              .min(1)
              .optional(),
            passed: z.boolean(),
            details: z.string().min(1)
          })
        ),
        testReceipt: z
          .object({
            format: z.enum(['auto', 'tap', 'junit', 'vitest_json', 'jest_json', 'node_test_tap']).optional(),
            command: z.string().min(1),
            exitCode: z.number().int(),
            rawOutput: z.string().optional(),
            outputFile: z.string().min(1).optional()
          })
          .optional(),
        evidenceFiles: z.array(z.string().min(1)).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => {
      const { workspacePath, dataRoot, ...tests } = args;
      return runSafely(() =>
        verifyDelivery(
          withDefaultRoot({
            workspacePath,
            scope: 'build',
            action: 'record_tests',
            allowOverwrite: false,
            tests,
            dataRoot
          })
        )
      );
    }
  );

  server.registerTool(
    'sn_record_review',
    {
      title: 'Record independent final review (additive)',
      description:
        'Record Maintainer, Edge-Case, or Focused-mode combined dual-lens review bound to the active manifestToken. Full builds and standalone reviews require two distinct reviewers (maintainer and edge_cases); Focused builds allow reviewType="combined" by one fresh non-author reviewer. Rejects overwriting an already-recorded review slot on the same manifestToken.',
      annotations: LOCAL_STATE_ADDITIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        scope: z.enum(['build', 'standalone']).optional(),
        reviewType: z.enum(['maintainer', 'edge_cases', 'combined']),
        reviewerWorkerId: z.string().min(1),
        manifestToken: z.string().min(1),
        revisionId: z.string().min(1),
        verdict: z.enum(['approve', 'block']),
        maintainerVerdict: z.enum(['approve', 'block']).optional(),
        edgeCasesVerdict: z.enum(['approve', 'block']).optional(),
        productFidelityChecked: z.boolean(),
        engineeringEconomyChecked: z.boolean(),
        usabilityChecked: z.boolean(),
        findings: z.array(
          z.object({
            severity: z.enum(['blocking', 'non_blocking', 'theoretical']),
            lens: z.enum(['maintainer', 'edge_cases']).optional(),
            summary: z.string().min(1),
            evidence: z.string().min(1),
            preconditions: z.string().optional(),
            executionPath: z.string().optional(),
            refutationAttempted: z.boolean().optional(),
            empiricalCheck: z.string().optional(),
            resolved: z.boolean()
          })
        ),
        evidenceFiles: z.array(z.string().min(1)).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => {
      const { workspacePath, scope, dataRoot, ...review } = args;
      return runSafely(() =>
        verifyDelivery(
          withDefaultRoot({
            workspacePath,
            scope,
            action: 'record_review',
            allowOverwrite: false,
            review,
            dataRoot
          })
        )
      );
    }
  );

  server.registerTool(
    'sn_record_visual_qa',
    {
      title: 'Record visual UX/UI inspection with hostSurface and browserFacts (additive)',
      description:
        'Record independent visual UX/UI inspection bound to the active manifestToken. Store captures and browser-facts.json in recordPaths.visualQaDir (outside previewsDir). Unverified sandbox/headless surfaces or browserFacts errors deterministically force passed=false. Rejects overwriting visual QA already recorded on the same manifestToken.',
      annotations: LOCAL_STATE_ADDITIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        scope: z.enum(['build', 'standalone']).optional(),
        reviewerWorkerId: z.string().min(1),
        manifestToken: z.string().min(1),
        revisionId: z.string().min(1),
        surface: z.string().min(1),
        hostSurface: browserHostSurfaceSchema.optional(),
        browserFacts: z
          .object({
            hostSurface: browserHostSurfaceSchema,
            inspectedUrls: z.array(z.string()),
            viewports: z.array(
              z.object({
                label: z.string().min(1),
                width: z.number().positive(),
                height: z.number().positive(),
                theme: z.enum(['light', 'dark', 'system']).optional(),
                horizontalOverflow: z.boolean().optional()
              })
            ),
            consoleErrors: z.number().int().nonnegative(),
            pageErrors: z.number().int().nonnegative(),
            failedNetworkRequests: z.number().int().nonnegative(),
            screenshots: z.array(z.string().min(1)),
            sandboxBlockedReason: z.string().optional(),
            capturedAt: z.string().optional()
          })
          .optional(),
        browserFactsFile: z.string().min(1).optional(),
        applicable: z.boolean(),
        rubric: z.object({
          previewFidelity: z.boolean(),
          visualHierarchyLayout: z.boolean(),
          typographyContrast: z.boolean(),
          realisticContentEdgeLengths: z.boolean(),
          completeUiStates: z.boolean(),
          responsiveKeyboardAccess: z.boolean(),
          responsivenessPlatformFit: z.boolean()
        }),
        findings: z.array(z.string()),
        evidenceFiles: z.array(z.string().min(1)).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => {
      const { workspacePath, scope, dataRoot, ...visualQa } = args;
      return runSafely(() =>
        verifyDelivery(
          withDefaultRoot({
            workspacePath,
            scope,
            action: 'record_visual_qa',
            allowOverwrite: false,
            visualQa,
            dataRoot
          })
        )
      );
    }
  );

  return server;
}
