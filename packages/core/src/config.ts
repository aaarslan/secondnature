import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CommentPolicy,
  DEFAULT_STRUCTURAL_LIMITS,
  HARD_SAFETY_CEILINGS,
  ProjectConfig,
  StructuralLimits,
  TestingTiming
} from './types.js';

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function parsePositiveInt(text: string): number | undefined {
  const match = text.match(/\b(\d+)\b/);
  if (!match || !match[1]) {
    return undefined;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseCommentPolicy(value: string): CommentPolicy | undefined {
  const lower = value.toLowerCase();
  if (lower.includes('none') || lower.includes('zero') || lower.includes('no comment')) {
    return 'none';
  }
  if (lower.includes('minimal') || lower.includes('sparse')) {
    return 'minimal';
  }
  if (lower.includes('allow') || lower.includes('yes') || lower.includes('standard')) {
    return 'allowed';
  }
  return undefined;
}

function parseTestingTiming(value: string): TestingTiming | undefined {
  const lower = value.toLowerCase();
  if (lower.includes('end of initial') || lower.includes('end_of_initial') || lower.includes('deferred')) {
    return 'end_of_initial_phase';
  }
  if (lower.includes('continuous') || lower.includes('per-ticket') || lower.includes('per ticket')) {
    return 'continuous';
  }
  return undefined;
}

export function defaultProjectConfig(): ProjectConfig {
  return {
    commentPolicy: 'none',
    testingTiming: 'end_of_initial_phase',
    requireIndependentPlans: true,
    requireVisualPreview: true,
    structuralLimits: { ...DEFAULT_STRUCTURAL_LIMITS },
    stackPreferences: [],
    rawNotes: []
  };
}

export function parseSecondnatureMarkdown(content: string, sourcePath?: string): ProjectConfig {
  const config = defaultProjectConfig();
  if (sourcePath) {
    config.sourcePath = sourcePath;
  }

  let currentSection = '';
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch && headingMatch[1]) {
      currentSection = headingMatch[1].trim().toLowerCase();
      continue;
    }

    const cleaned = trimmed.replace(/^[-*]\s+/, '').trim();
    const colonIdx = cleaned.indexOf(':');
    const key = colonIdx >= 0 ? cleaned.slice(0, colonIdx).trim().toLowerCase() : '';
    const value = colonIdx >= 0 ? cleaned.slice(colonIdx + 1).trim() : cleaned;

    if (key.includes('comment')) {
      const policy = parseCommentPolicy(value);
      if (policy) {
        config.commentPolicy = policy;
        continue;
      }
    }

    if (key.includes('testing timing') || key.includes('test timing')) {
      const timing = parseTestingTiming(value);
      if (timing) {
        config.testingTiming = timing;
        continue;
      }
    }

    if (key.includes('max concurrent worker') || key.includes('concurrent worker')) {
      const n = parsePositiveInt(value);
      if (n !== undefined) {
        config.structuralLimits.maxConcurrentWorkers = clampInt(
          n,
          1,
          HARD_SAFETY_CEILINGS.maxConcurrentWorkers
        );
        continue;
      }
    }

    if (key.includes('max delegation depth') || key.includes('delegation depth')) {
      const n = parsePositiveInt(value);
      if (n !== undefined) {
        config.structuralLimits.maxDelegationDepth = clampInt(
          n,
          1,
          HARD_SAFETY_CEILINGS.maxDelegationDepth
        );
        continue;
      }
    }

    if (key.includes('max correction') || key.includes('correction attempt') || key.includes('max retr')) {
      const n = parsePositiveInt(value);
      if (n !== undefined) {
        config.structuralLimits.maxCorrectionAttempts = clampInt(
          n,
          1,
          HARD_SAFETY_CEILINGS.maxCorrectionAttempts
        );
        continue;
      }
    }

    if (key.includes('max project reopen') || key.includes('project reopen')) {
      const n = parsePositiveInt(value);
      if (n !== undefined) {
        config.structuralLimits.maxProjectReopens = clampInt(
          n,
          1,
          HARD_SAFETY_CEILINGS.maxProjectReopens
        );
        continue;
      }
    }

    if (key.includes('max disk') || key.includes('disk growth')) {
      const n = parsePositiveInt(value);
      if (n !== undefined) {
        config.structuralLimits.maxDiskGrowthMb = clampInt(
          n,
          32,
          HARD_SAFETY_CEILINGS.maxDiskGrowthMb
        );
        continue;
      }
    }

    if (key.includes('max preview')) {
      const n = parsePositiveInt(value);
      if (n !== undefined) {
        config.structuralLimits.maxPreviewMb = clampInt(
          n,
          1,
          HARD_SAFETY_CEILINGS.maxPreviewMb
        );
        continue;
      }
    }

    if (key.includes('lease ttl') || key.includes('lease timeout')) {
      const n = parsePositiveInt(value);
      if (n !== undefined) {
        config.structuralLimits.leaseTtlSeconds = clampInt(
          n,
          60,
          HARD_SAFETY_CEILINGS.leaseTtlSeconds
        );
        continue;
      }
    }

    const lowerClean = cleaned.toLowerCase();
    if (lowerClean.includes('independent plan')) {
      if (lowerClean.includes('skip') || lowerClean.includes('disable') || lowerClean.includes('false')) {
        config.requireIndependentPlans = false;
        continue;
      }
      if (lowerClean.includes('require') || lowerClean.includes('always') || lowerClean.includes('true')) {
        config.requireIndependentPlans = true;
        continue;
      }
    }

    if (lowerClean.includes('visual preview') || lowerClean.includes('interactive preview')) {
      if (lowerClean.includes('skip') || lowerClean.includes('disable') || lowerClean.includes('false')) {
        config.requireVisualPreview = false;
        continue;
      }
      if (lowerClean.includes('require') || lowerClean.includes('always') || lowerClean.includes('true')) {
        config.requireVisualPreview = true;
        continue;
      }
    }

    if (currentSection.includes('stack') || currentSection.includes('tech') || currentSection.includes('code craft')) {
      config.stackPreferences.push(cleaned);
    } else {
      config.rawNotes.push(cleaned);
    }
  }

  return config;
}

export function loadProjectConfig(workspacePath: string): ProjectConfig {
  const candidates = [
    path.join(workspacePath, 'SECONDNATURE.md'),
    path.join(workspacePath, '.secondnature.md'),
    path.join(os.homedir(), '.config', 'secondnature', 'SECONDNATURE.md')
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const content = fs.readFileSync(candidate, 'utf8');
      return parseSecondnatureMarkdown(content, candidate);
    }
  }

  return defaultProjectConfig();
}

export function mergeStructuralLimits(
  base: StructuralLimits,
  overrides?: Partial<StructuralLimits>
): StructuralLimits {
  if (!overrides) {
    return {
      ...base,
      maxProjectReopens: base.maxProjectReopens ?? DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens
    };
  }
  return {
    maxConcurrentWorkers:
      overrides.maxConcurrentWorkers !== undefined
        ? clampInt(overrides.maxConcurrentWorkers, 1, HARD_SAFETY_CEILINGS.maxConcurrentWorkers)
        : base.maxConcurrentWorkers,
    maxDelegationDepth:
      overrides.maxDelegationDepth !== undefined
        ? clampInt(overrides.maxDelegationDepth, 1, HARD_SAFETY_CEILINGS.maxDelegationDepth)
        : base.maxDelegationDepth,
    maxCorrectionAttempts:
      overrides.maxCorrectionAttempts !== undefined
        ? clampInt(overrides.maxCorrectionAttempts, 1, HARD_SAFETY_CEILINGS.maxCorrectionAttempts)
        : base.maxCorrectionAttempts,
    maxProjectReopens:
      overrides.maxProjectReopens !== undefined
        ? clampInt(overrides.maxProjectReopens, 1, HARD_SAFETY_CEILINGS.maxProjectReopens)
        : (base.maxProjectReopens ?? DEFAULT_STRUCTURAL_LIMITS.maxProjectReopens),
    maxDiskGrowthMb:
      overrides.maxDiskGrowthMb !== undefined
        ? clampInt(overrides.maxDiskGrowthMb, 32, HARD_SAFETY_CEILINGS.maxDiskGrowthMb)
        : base.maxDiskGrowthMb,
    maxPreviewMb:
      overrides.maxPreviewMb !== undefined
        ? clampInt(overrides.maxPreviewMb, 1, HARD_SAFETY_CEILINGS.maxPreviewMb)
        : base.maxPreviewMb,
    leaseTtlSeconds:
      overrides.leaseTtlSeconds !== undefined
        ? clampInt(overrides.leaseTtlSeconds, 60, HARD_SAFETY_CEILINGS.leaseTtlSeconds)
        : base.leaseTtlSeconds
  };
}
