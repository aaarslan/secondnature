import { SecondnatureError, SensitiveInputHandling } from './types.js';

export const DEFAULT_SENSITIVE_INPUT_HANDLING: SensitiveInputHandling = 'reject';

const SENSITIVE_TEXT_RULES: Array<{
  kind: string;
  pattern: RegExp;
  replace: (match: string, ...groups: string[]) => string;
}> = [
  {
    kind: 'private_key_block',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED_PRIVATE_KEY]'
  },
  {
    kind: 'api_key_assignment',
    pattern:
      /(?<![A-Za-z0-9_])(['"]?)([A-Za-z0-9_]*?(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|CLIENT_SECRET|PRIVATE_KEY|ACCESS_KEY|PASSWORD|PASSWD))\1(\s*[:=]\s*)(['"]?)([^\s'",;{}()[\]]{4,})\4/gi,
    replace: (_m, keyQuote, key, sep, valQuote) =>
      `${keyQuote}${key}${keyQuote}${sep}${valQuote}[REDACTED]${valQuote}`
  },
  {
    kind: 'credentialed_uri',
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]*):([^\s@/?#[\]]+)@/gi,
    replace: (_m, scheme, user) => `${scheme}${user}:[REDACTED]@`
  },
  {
    kind: 'bearer_token',
    pattern: /\b(Bearer)\s+([A-Za-z0-9._~+/=-]{8,})/gi,
    replace: (_m, scheme) => `${scheme} [REDACTED]`
  },
  {
    kind: 'provider_token',
    pattern:
      /\b(?:ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|cfat_[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16})\b/g,
    replace: () => '[REDACTED_TOKEN]'
  }
];

export function applySensitiveTextPolicy(
  text: string,
  handling: SensitiveInputHandling
): { text: string; detectedKinds: string[]; redactedCount: number } {
  const detectedKinds = new Set<string>();
  let redactedCount = 0;
  let result = text;

  for (const rule of SENSITIVE_TEXT_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(result)) {
      detectedKinds.add(rule.kind);
      if (handling === 'redact') {
        rule.pattern.lastIndex = 0;
        result = result.replace(rule.pattern, (...args) => {
          redactedCount += 1;
          return rule.replace(args[0] as string, ...(args.slice(1) as string[]));
        });
      }
    }
  }

  return {
    text: result,
    detectedKinds: [...detectedKinds].sort(),
    redactedCount
  };
}

export function buildPrivacyWarning(detectedKinds: string[]): Record<string, unknown> {
  return {
    detectedKinds,
    message:
      'Input appears to contain credential-shaped text and was persisted because sensitiveInputHandling="warn" was explicitly selected. Remove sensitive values, pass sensitiveInputHandling: "redact" to mask detected values, or omit the flag to enforce default sensitiveInputHandling: "reject". To delete only this project\'s records later, delete the confirmed path in status.storage.recordsDir rather than the shared root.'
  };
}

function collectSensitiveKindsFromValue(value: unknown, kinds: Set<string>): void {
  if (typeof value === 'string') {
    const res = applySensitiveTextPolicy(value, 'reject');
    for (const kind of res.detectedKinds) {
      kinds.add(kind);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectSensitiveKindsFromValue(item, kinds);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const keyRes = applySensitiveTextPolicy(key, 'reject');
      for (const kind of keyRes.detectedKinds) {
        kinds.add(kind);
      }
      collectSensitiveKindsFromValue(entry, kinds);
    }
  }
}

export function assertNoSensitiveDataInPayload(payload: unknown, contextLabel: string): void {
  const detectedKinds = new Set<string>();
  collectSensitiveKindsFromValue(payload, detectedKinds);
  if (detectedKinds.size > 0) {
    const sorted = [...detectedKinds].sort();
    throw new SecondnatureError(
      'SENSITIVE_INPUT_DETECTED',
      `Refused to persist ${contextLabel} containing credential-shaped text (${sorted.join(', ')}). Remove credentials or replace them with non-secret placeholders before recording.`,
      { detectedKinds: sorted, context: contextLabel }
    );
  }
}

const NON_PERSISTED_TOOL_KEYS = new Set<string>(['workspacePath', 'dataRoot']);

export function assertNoSensitiveDataInToolInput(
  input: object,
  contextLabel: string,
  additionalSkipKeys: Iterable<string> = []
): void {
  const skip = new Set<string>(NON_PERSISTED_TOOL_KEYS);
  for (const key of additionalSkipKeys) {
    skip.add(key);
  }
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!skip.has(key)) {
      filtered[key] = value;
    }
  }
  assertNoSensitiveDataInPayload(filtered, contextLabel);
}
