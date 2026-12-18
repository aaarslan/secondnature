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
import { SecondnatureError } from './types.js';

export const SERVER_NAME = 'secondnature-core';
export const SERVER_VERSION = '0.2.0';

function okResult(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: true, ...payload })
      }
    ]
  };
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

function runSafely(fn: () => Record<string, unknown>): CallToolResult {
  try {
    return okResult(fn());
  } catch (error) {
    return errorResult(error);
  }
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

  const withDefaultRoot = <T extends { dataRoot?: string }>(args: T): T => ({
    ...args,
    dataRoot: args.dataRoot ?? defaultDataRoot
  });

  server.registerTool(
    'sn_project_init',
    {
      title: 'Initialize or attach Secondnature project',
      description:
        'Initialize external private 4-record project state outside the workspace and containing Git worktree, preserve the verbatim user request (default sensitiveInputHandling="reject" blocks detected credentials before writing; explicit "redact" or "warn" overrides available), load SECONDNATURE.md, and snapshot git/disk baseline. Passing startNewRun=true archives the previous run; untouched identical retries or matching runRequestId are deduplicated, while calls after progress archive again.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        originalRequest: z.string().min(1),
        assignmentType: z.enum(['full_build', 'research', 'design', 'review', 'optimize']).optional(),
        workflowMode: z.enum(['full', 'focused']).optional(),
        hasUi: z.boolean().optional(),
        startNewRun: z.boolean().optional(),
        runRequestId: z.string().min(1).optional(),
        sensitiveInputHandling: z.enum(['warn', 'redact', 'reject']).optional(),
        initialRequirements: z
          .array(
            z.object({
              id: z.string().min(1).optional(),
              text: z.string().min(1),
              acceptanceCriteria: z.array(acceptanceCriterionSchema).optional()
            })
          )
          .optional(),
        limitOverrides: structuralLimitsOverrideSchema,
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => projectInit(withDefaultRoot(args)))
  );

  server.registerTool(
    'sn_project_status',
    {
      title: 'Inspect compact project status (read-only)',
      description:
        'Read-only inspection returning compact anti-drift summary, exact recordPaths (including receipt.md), live policy/verification/manifest inputs, targeted carryover audit, and hold state without modifying any file or lock.',
      annotations: LOCAL_STATE_READONLY_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => projectStatus(withDefaultRoot(args)))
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
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => projectControl(withDefaultRoot(args)))
  );

  server.registerTool(
    'sn_delivery_receipt',
    {
      title: 'Generate inspectable delivery receipt with evidence provenance (read-only)',
      description:
        'Read-only tool returning a structured JSON and Markdown delivery receipt distinguishing engine_verified digests/hygiene/carryover checks from agent_reported tests/reviews/visual inspection, plus requirement traceability, residual risks, and unmet conditions.',
      annotations: LOCAL_STATE_READONLY_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        scope: z.enum(['build', 'standalone']).optional(),
        format: z.enum(['both', 'json', 'markdown']).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => deliveryReceipt(withDefaultRoot(args)))
  );

  server.registerTool(
    'sn_record_research',
    {
      title: 'Record primary-source research finding',
      description:
        'Persist a concise research conclusion with dated primary-source URLs, alternatives, and constraints into decisions.md. Use scope="standalone" (or default while an active proposal exists) to keep an active or pending build untouched, or scope="build" (attachToBuild=true) to intentionally attach material research to the build brief.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        topic: z.string().min(1),
        conclusion: z.string().min(1),
        sources: z
          .array(
            z.object({
              url: z.string().min(1),
              title: z.string().optional(),
              retrievedAt: z.string().optional()
            })
          )
          .min(1),
        alternatives: z.array(z.string()).optional(),
        constraints: z.array(z.string()).optional(),
        scope: z.enum(['build', 'standalone']).optional(),
        attachToBuild: z.boolean().optional(),
        sensitiveInputHandling: z.enum(['warn', 'redact', 'reject']).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => recordResearch(withDefaultRoot(args)))
  );

  server.registerTool(
    'sn_update_brief',
    {
      title: 'Update brief with clarifications, duplicate-ID reconciliation, or amendments',
      description:
        'Record clarified requirements and user decisions, reconcile ambiguous legacy duplicate requirement IDs in place, or apply a formal amendment that invalidates affected downstream tickets and proposals into CHANGE_REVIEW.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        mode: z.enum(['clarify', 'amend']),
        requirements: z
          .array(
            z.object({
              id: z.string().min(1),
              text: z.string().min(1),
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
        decisions: z
          .array(
            z.object({
              question: z.string().min(1),
              recommendation: z.string().min(1),
              chosen: z.string().min(1),
              alternatives: z.array(z.string()).optional(),
              consequences: z.string().min(1),
              decidedBy: z.enum(['user', 'engineering'])
            })
          )
          .optional(),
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
      title: 'Submit sealed independent architecture plan',
      description:
        'Submit Planner A or Planner B into isolated sealed storage bound to the current briefHash without exposing sibling plan contents. Replacing a slot invalidates prior Critic review against the replaced plan.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        slot: z.enum(['A', 'B']),
        workerId: z.string().min(1),
        title: z.string().min(1),
        summary: z.string().min(1),
        architecture: z.string().min(1),
        tradeOffs: z.array(z.string()),
        risks: z.array(z.string()),
        dependencies: z.array(z.string()),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => planSubmit(withDefaultRoot(args)))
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
        'Validate fresh planning, requirement coverage, and isolated preview metadata, compute immutable proposalHash, supersede any prior proposal, and enter AWAITING_APPROVAL.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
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
          contentHash: z.string().optional()
        }),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => proposalCreate(withDefaultRoot(args)))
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
      title: 'Claim ticket lease with structural and ownership guards',
      description:
        'Atomically claim a specialist, independent QA, or integrator lease after validating hold state, proposal approval, DAG readiness, symmetric overlapping-path locks whenever either role may write, concurrency, depth, and disk bounds.',
      annotations: LOCAL_STATE_ADDITIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        ticketId: z.string().min(1),
        workerId: z.string().min(1),
        role: z.enum(['specialist', 'qa', 'integrator']),
        parentLeaseId: z.string().min(1).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => ticketClaim(withDefaultRoot(args)))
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
      title: 'Record verification evidence and evaluate final delivery gate',
      description:
        'Record delivery manifest (minting an immutable manifestToken bound to run, proposal, preview, workspaceDigest, and POSIX-mode-aware artifactDigest), end-of-phase tests, independent final reviews, and independent visual UX/UI results bound to that exact manifestToken, or evaluate the authoritative VERIFIED/OPEN gate. Pass scope="standalone" to run isolated standalone review without disturbing an active build.',
      annotations: LOCAL_STATE_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: {
        workspacePath: z.string().min(1),
        scope: z.enum(['build', 'standalone']).optional(),
        action: z.enum([
          'record_manifest',
          'record_tests',
          'record_review',
          'record_visual_qa',
          'evaluate'
        ]),
        manifest: z
          .object({
            revisionId: z.string().min(1),
            gitHead: z.string().optional(),
            changedFiles: z.array(z.string()),
            artifactPaths: z.array(z.string()).optional(),
            allowArtifactRemoval: z.boolean().optional(),
            artifactRemovalReason: z.string().min(1).optional(),
            environment: z.string().min(1)
          })
          .optional(),
        tests: z
          .object({
            testerWorkerId: z.string().min(1),
            manifestToken: z.string().min(1),
            revisionId: z.string().min(1),
            summary: z.string().min(1),
            suites: z.array(
              z.object({
                name: z.string().min(1),
                kind: z.enum(['e2e', 'integration', 'regression']),
                requirementIds: z.array(z.string().min(1)),
                criteria: z.array(z.object({
                  requirementId: z.string().min(1),
                  criterion: acceptanceCriterionSchema
                })).min(1).optional().describe('Map to exact approved acceptance criteria. Cover every criterion for each mapped requirement across suites.'),
                passed: z.boolean(),
                details: z.string().min(1)
              })
            ),
            evidenceFiles: z.array(z.string().min(1)).optional()
          })
          .optional(),
        review: z
          .object({
            reviewType: z.enum(['maintainer', 'edge_cases']),
            reviewerWorkerId: z.string().min(1),
            manifestToken: z.string().min(1),
            revisionId: z.string().min(1),
            verdict: z.enum(['approve', 'block']),
            productFidelityChecked: z.boolean(),
            engineeringEconomyChecked: z.boolean(),
            usabilityChecked: z.boolean(),
            findings: z.array(
              z.object({
                severity: z.enum(['blocking', 'non_blocking', 'theoretical']),
                summary: z.string().min(1),
                evidence: z.string().min(1),
                preconditions: z.string().optional(),
                executionPath: z.string().optional(),
                resolved: z.boolean()
              })
            ),
            evidenceFiles: z.array(z.string().min(1)).optional()
          })
          .optional(),
        visualQa: z
          .object({
            reviewerWorkerId: z.string().min(1),
            manifestToken: z.string().min(1),
            revisionId: z.string().min(1),
            surface: z.string().min(1),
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
            evidenceFiles: z.array(z.string().min(1)).optional()
          })
          .optional(),
        hygieneFiles: z.array(z.string()).optional(),
        dataRoot: z.string().optional()
      }
    },
    async (args) => runSafely(() => verifyDelivery(withDefaultRoot(args)))
  );

  return server;
}
