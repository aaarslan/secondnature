import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CommentPolicy,
  DEFAULT_STRUCTURAL_LIMITS,
  EngineeringProfile,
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
  const lower = value.trim().toLowerCase();
  if (/^(?:none|zero|no comment)\b/.test(lower)) {
    return 'none';
  }
  if (/^(?:minimal|sparse)\b/.test(lower)) {
    return 'minimal';
  }
  if (/^(?:allow|allowed|yes|standard)\b/.test(lower)) {
    return 'allowed';
  }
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
  const lower = value.trim().toLowerCase();
  if (/^(?:end of initial|end_of_initial|deferred)\b/.test(lower)) {
    return 'end_of_initial_phase';
  }
  if (/^(?:continuous|per-ticket|per ticket)\b/.test(lower)) {
    return 'continuous';
  }
  if (lower.includes('end of initial') || lower.includes('end_of_initial') || lower.includes('deferred')) {
    return 'end_of_initial_phase';
  }
  if (lower.includes('continuous') || lower.includes('per-ticket') || lower.includes('per ticket')) {
    return 'continuous';
  }
  return undefined;
}

function parseEngineeringProfile(value: string): EngineeringProfile | undefined {
  const lower = value.trim().toLowerCase();
  if (/^strict\b/.test(lower)) {
    return 'strict';
  }
  if (/^adaptive\b/.test(lower)) {
    return 'adaptive';
  }
  if (/^custom\b/.test(lower)) {
    return 'custom';
  }
  if (lower.includes('adaptive') || lower.includes('convention') || lower.includes('repo')) {
    return 'adaptive';
  }
  if (lower.includes('strict') || lower.includes('zero-comment') || lower.includes('default')) {
    return 'strict';
  }
  if (lower.includes('custom')) {
    return 'custom';
  }
  return undefined;
}

function parseBooleanPolicy(key: string, value: string, fullLine: string): boolean | undefined {
  const lowerFull = fullLine.toLowerCase();
  const lowerKey = key.toLowerCase();
  const lowerVal = value.toLowerCase();
  const target = lowerKey ? lowerVal : lowerFull;

  if (
    /\b(?:do\s+not|don't|never|cannot|can't|must\s+not|mustn't|not|no)\s+(?:skip|disable|omit|bypass|skipping|disabling|omitting|bypassing)\b/.test(
      lowerFull
    )
  ) {
    return true;
  }

  if (
    /\b(?:do\s+not|don't|never|no\s+need\s+to|not)\s+(?:require|use|enable|run|enforce)\b/.test(
      lowerFull
    )
  ) {
    return false;
  }

  if (/\b(?:not\s+required|optional|unnecessary)\b/.test(target)) {
    return false;
  }

  if (lowerKey && /\b(?:skip|disable|omit|bypass)\b/.test(lowerKey)) {
    if (/^(?:false|no|never|off)\b/.test(lowerVal)) {
      return true;
    }
    if (/^(?:true|yes|always|on)\b/.test(lowerVal)) {
      return false;
    }
  }

  if (
    /\b(?:skip|disable|disabled|omit|bypass|false|off|none)\b/.test(target) ||
    /^no\b/.test(target)
  ) {
    return false;
  }

  if (
    /\b(?:require|required|always|enable|enabled|true|on|mandatory)\b/.test(target) ||
    /^yes\b/.test(target)
  ) {
    return true;
  }

  return undefined;
}

export function defaultProjectConfig(): ProjectConfig {
  return {
    profile: 'strict',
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
  config.sourceHash = crypto.createHash('sha256').update(content).digest('hex');

  let explicitProfile: EngineeringProfile | undefined;
  let explicitCommentPolicy: CommentPolicy | undefined;
  let explicitTestingTiming: TestingTiming | undefined;
  let currentSection = '';
  let inCodeFence = false;
  let fenceChar = '';
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    if (!inCodeFence) {
      const openFence = trimmed.match(/^(`{3,}|~{3,})/);
      if (openFence && openFence[1]) {
        inCodeFence = true;
        fenceChar = openFence[1][0] ?? '`';
        continue;
      }
    } else {
      const closeFence = fenceChar === '~' ? /^~{3,}\s*$/ : /^`{3,}\s*$/;
      if (closeFence.test(trimmed)) {
        inCodeFence = false;
        fenceChar = '';
      }
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch && headingMatch[1]) {
      currentSection = headingMatch[1].trim().toLowerCase();
      continue;
    }

    const cleaned = trimmed.replace(/^[-*]\s+/, '').trim();
    const isReferenceSection =
      currentSection.includes('reference') ||
      currentSection.includes('precedence') ||
      currentSection.includes('discovery');
    if (isReferenceSection || cleaned.startsWith('`')) {
      config.rawNotes.push(cleaned);
      continue;
    }

    const colonIdx = cleaned.indexOf(':');
    const key = colonIdx >= 0 ? cleaned.slice(0, colonIdx).trim().toLowerCase() : '';
    const value = colonIdx >= 0 ? cleaned.slice(colonIdx + 1).trim() : cleaned;

    if (key === 'profile' || key.includes('engineering profile') || key.includes('craft profile')) {
      const parsedProfile = parseEngineeringProfile(value);
      if (parsedProfile) {
        explicitProfile = parsedProfile;
        continue;
      }
    }

    if (key.includes('comment')) {
      const policy = parseCommentPolicy(value);
      if (policy) {
        explicitCommentPolicy = policy;
        continue;
      }
    }

    if (key.includes('testing timing') || key.includes('test timing')) {
      const timing = parseTestingTiming(value);
      if (timing) {
        explicitTestingTiming = timing;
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
    if (
      /\bindependent\s+(?:competing\s+|architecture\s+|dual\s+)?plans?\b/.test(lowerClean) ||
      /\bcompeting\s+plans?\b/.test(lowerClean) ||
      lowerClean.includes('requireindependentplans')
    ) {
      const parsed = parseBooleanPolicy(key, value, cleaned);
      if (parsed !== undefined) {
        config.requireIndependentPlans = parsed;
        continue;
      }
    }

    if (
      lowerClean.includes('visual preview') ||
      lowerClean.includes('interactive preview') ||
      lowerClean.includes('requirevisualpreview')
    ) {
      const parsed = parseBooleanPolicy(key, value, cleaned);
      if (parsed !== undefined) {
        config.requireVisualPreview = parsed;
        continue;
      }
    }

    if (currentSection.includes('stack') || currentSection.includes('tech') || currentSection.includes('code craft')) {
      config.stackPreferences.push(cleaned);
    } else {
      config.rawNotes.push(cleaned);
    }
  }

  if (explicitProfile === 'adaptive') {
    config.commentPolicy = 'allowed';
    config.testingTiming = 'continuous';
  } else if (explicitProfile === 'strict') {
    config.commentPolicy = 'none';
    config.testingTiming = 'end_of_initial_phase';
  }

  if (explicitCommentPolicy) {
    config.commentPolicy = explicitCommentPolicy;
  }
  if (explicitTestingTiming) {
    config.testingTiming = explicitTestingTiming;
  }

  if (explicitProfile === 'custom') {
    config.profile = 'custom';
  } else if (config.commentPolicy === 'none' && config.testingTiming === 'end_of_initial_phase') {
    config.profile = 'strict';
  } else if (config.commentPolicy === 'allowed' && config.testingTiming === 'continuous') {
    config.profile = 'adaptive';
  } else {
    config.profile = 'custom';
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
