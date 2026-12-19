import {
  App,
  McpUiOpenLinkResultSchema,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext
} from '@modelcontextprotocol/ext-apps';

export const BASE_APP_CSS = `:root {
  color-scheme: light;
  --sn-bg: var(--color-background-primary, #f7f9f7);
  --sn-surface: var(--color-background-secondary, #ffffff);
  --sn-subtle: var(--color-background-tertiary, #eef3ef);
  --sn-fg: var(--color-text-primary, #132018);
  --sn-fg-muted: var(--color-text-secondary, #415549);
  --sn-fg-soft: var(--color-text-tertiary, #586c60);
  --sn-border: var(--color-border-primary, #cdd8d1);
  --sn-border-soft: var(--color-border-secondary, #e0e8e3);
  --sn-accent: #15803d;
  --sn-accent-hover: #166534;
  --sn-accent-fg: #ffffff;
  --sn-success-bg: var(--color-background-success, #e6f4ea);
  --sn-success-fg: var(--color-text-success, #115d2c);
  --sn-success-bd: var(--color-border-success, #9fd3b0);
  --sn-warn-bg: var(--color-background-warning, #fef4df);
  --sn-warn-fg: var(--color-text-warning, #7c4a03);
  --sn-warn-bd: var(--color-border-warning, #ebd08c);
  --sn-danger-bg: var(--color-background-danger, #fdeceb);
  --sn-danger-fg: var(--color-text-danger, #8c1d18);
  --sn-danger-bd: var(--color-border-danger, #f2b8b5);
  --sn-info-bg: var(--color-background-info, #e8f1fb);
  --sn-info-fg: var(--color-text-info, #17497e);
  --sn-info-bd: var(--color-border-info, #b3ceee);
  --sn-ring: var(--color-ring-primary, #15803d);
  --sn-font: var(--font-sans, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  --sn-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

:root[data-theme="dark"] {
  color-scheme: dark;
  --sn-bg: var(--color-background-primary, #101613);
  --sn-surface: var(--color-background-secondary, #17201b);
  --sn-subtle: var(--color-background-tertiary, #202c25);
  --sn-fg: var(--color-text-primary, #edf3ef);
  --sn-fg-muted: var(--color-text-secondary, #b5c6bc);
  --sn-fg-soft: var(--color-text-tertiary, #93a79c);
  --sn-border: var(--color-border-primary, #304137);
  --sn-border-soft: var(--color-border-secondary, #25332b);
  --sn-accent: #22a355;
  --sn-accent-hover: #2bc067;
  --sn-accent-fg: #06140b;
  --sn-success-bg: var(--color-background-success, #123120);
  --sn-success-fg: var(--color-text-success, #83e2a5);
  --sn-success-bd: var(--color-border-success, #245c39);
  --sn-warn-bg: var(--color-background-warning, #35270b);
  --sn-warn-fg: var(--color-text-warning, #f7cf73);
  --sn-warn-bd: var(--color-border-warning, #684c14);
  --sn-danger-bg: var(--color-background-danger, #3a1716);
  --sn-danger-fg: var(--color-text-danger, #f7a29e);
  --sn-danger-bd: var(--color-border-danger, #6e2b29);
  --sn-info-bg: var(--color-background-info, #13283d);
  --sn-info-fg: var(--color-text-info, #a4d1ff);
  --sn-info-bd: var(--color-border-info, #275077);
  --sn-ring: var(--color-ring-primary, #4ade80);
}

*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  background: var(--sn-bg);
  color: var(--sn-fg);
  font-family: var(--sn-font);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

#app {
  max-width: 960px;
  margin: 0 auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.sn-card {
  background: var(--sn-surface);
  border: 1px solid var(--sn-border);
  border-radius: 10px;
  padding: 14px 16px;
  min-width: 0;
}

.sn-hero {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.sn-hero-verified {
  border-color: var(--sn-success-bd);
  background: linear-gradient(180deg, var(--sn-success-bg), var(--sn-surface) 88%);
}

.sn-hero-open {
  border-color: var(--sn-warn-bd);
  background: linear-gradient(180deg, var(--sn-warn-bg), var(--sn-surface) 88%);
}

.sn-hero-danger {
  border-color: var(--sn-danger-bd);
  background: linear-gradient(180deg, var(--sn-danger-bg), var(--sn-surface) 88%);
}

.sn-title-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 260px;
}

.sn-eyebrow {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--sn-fg-muted);
}

.sn-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.sn-subtitle {
  margin: 0;
  color: var(--sn-fg-muted);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.sn-section-title {
  margin: 0 0 10px 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--sn-fg);
}

.sn-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.sn-badge {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  width: fit-content;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--sn-border);
  background: var(--sn-subtle);
  color: var(--sn-fg);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sn-badge-success {
  background: var(--sn-success-bg);
  color: var(--sn-success-fg);
  border-color: var(--sn-success-bd);
}

.sn-badge-warn {
  background: var(--sn-warn-bg);
  color: var(--sn-warn-fg);
  border-color: var(--sn-warn-bd);
}

.sn-badge-danger {
  background: var(--sn-danger-bg);
  color: var(--sn-danger-fg);
  border-color: var(--sn-danger-bd);
}

.sn-badge-info {
  background: var(--sn-info-bg);
  color: var(--sn-info-fg);
  border-color: var(--sn-info-bd);
}

.sn-mono {
  font-family: var(--sn-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.sn-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.sn-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.sn-kpi {
  background: var(--sn-surface);
  border: 1px solid var(--sn-border);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.sn-kpi-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--sn-fg-muted);
}

.sn-kpi-value {
  font-size: 20px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--sn-fg);
  overflow-wrap: anywhere;
}

.sn-kpi-meta {
  font-size: 12px;
  color: var(--sn-fg-soft);
  overflow-wrap: anywhere;
}

.sn-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sn-list-item {
  border: 1px solid var(--sn-border-soft);
  background: var(--sn-subtle);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.sn-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.sn-btn {
  appearance: none;
  border: 1px solid var(--sn-border);
  background: var(--sn-surface);
  color: var(--sn-fg);
  border-radius: 7px;
  padding: 7px 12px;
  font-family: var(--sn-font);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1.2;
}

.sn-btn:hover:not(:disabled) {
  background: var(--sn-subtle);
}

.sn-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.sn-btn-primary {
  background: var(--sn-accent);
  border-color: var(--sn-accent);
  color: var(--sn-accent-fg);
}

.sn-btn-primary:hover:not(:disabled) {
  background: var(--sn-accent-hover);
  border-color: var(--sn-accent-hover);
}

.sn-btn-link {
  padding: 2px 6px;
  font-size: 12px;
  text-align: left;
  border-color: transparent;
  background: transparent;
  color: var(--sn-info-fg);
  text-decoration: underline;
  overflow-wrap: anywhere;
}

.sn-btn-link:hover:not(:disabled) {
  background: var(--sn-info-bg);
}

.sn-btn:focus-visible,
.sn-tab:focus-visible,
.sn-pill:focus-visible,
.sn-textarea:focus-visible {
  outline: 2px solid var(--sn-ring);
  outline-offset: 2px;
}

.sn-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.sn-textarea {
  width: 100%;
  min-height: 76px;
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid var(--sn-border);
  background: var(--sn-bg);
  color: var(--sn-fg);
  font-family: var(--sn-font);
  font-size: 13px;
  resize: vertical;
}

.sn-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-bottom: 1px solid var(--sn-border);
  padding-bottom: 8px;
}

.sn-tab {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--sn-fg-muted);
  border-radius: 7px;
  padding: 6px 11px;
  font-family: var(--sn-font);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.sn-tab:hover {
  background: var(--sn-subtle);
  color: var(--sn-fg);
}

.sn-tab[aria-selected="true"] {
  background: var(--sn-subtle);
  border-color: var(--sn-border);
  color: var(--sn-fg);
}

.sn-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.sn-pill {
  appearance: none;
  border: 1px solid var(--sn-border);
  background: var(--sn-surface);
  color: var(--sn-fg-muted);
  border-radius: 999px;
  padding: 4px 10px;
  font-family: var(--sn-font);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.sn-pill[aria-pressed="true"] {
  background: var(--sn-fg);
  border-color: var(--sn-fg);
  color: var(--sn-bg);
}

.sn-muted {
  color: var(--sn-fg-muted);
  font-size: 13px;
}

.sn-status {
  font-size: 12px;
  color: var(--sn-fg-muted);
  padding: 6px 10px;
  border-radius: 7px;
  background: var(--sn-subtle);
  border: 1px solid var(--sn-border-soft);
  overflow-wrap: anywhere;
}

.sn-status-error {
  background: var(--sn-danger-bg);
  color: var(--sn-danger-fg);
  border-color: var(--sn-danger-bd);
}

.sn-status-success {
  background: var(--sn-success-bg);
  color: var(--sn-success-fg);
  border-color: var(--sn-success-bd);
}

.sn-empty {
  color: var(--sn-fg-muted);
  font-size: 13px;
  margin: 0;
}

.sn-state-card {
  padding: 20px;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sn-kv {
  display: grid;
  grid-template-columns: minmax(120px, 180px) minmax(0, 1fr);
  gap: 6px 12px;
  margin: 0;
  font-size: 13px;
}

.sn-kv dt {
  color: var(--sn-fg-muted);
  font-weight: 600;
}

.sn-kv dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.sn-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.sn-checks {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.sn-check-item {
  border: 1px solid var(--sn-border-soft);
  background: var(--sn-subtle);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.sn-bullets {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
}

.sn-bullets li {
  overflow-wrap: anywhere;
}

.sn-code-block {
  font-family: var(--sn-mono);
  font-size: 12px;
  background: var(--sn-bg);
  border: 1px solid var(--sn-border-soft);
  border-radius: 6px;
  padding: 6px 8px;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.sn-hidden {
  display: none;
}

@media (max-width: 720px) {
  .sn-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  #app {
    padding: 12px;
  }

  .sn-grid-2,
  .sn-kpi-grid,
  .sn-checks,
  .sn-kv {
    grid-template-columns: minmax(0, 1fr);
  }

  .sn-hero {
    flex-direction: column;
  }

  .sn-title-group {
    flex: 0 0 auto;
  }
}
`;

export type BadgeTone = 'neutral' | 'success' | 'warn' | 'danger' | 'info';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  textContent?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (textContent !== undefined) {
    node.textContent = textContent;
  }
  return node;
}

export function clear(node: HTMLElement): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function badge(label: string, tone: BadgeTone = 'neutral'): HTMLSpanElement {
  const cls = tone === 'neutral' ? 'sn-badge' : `sn-badge sn-badge-${tone}`;
  return el('span', cls, label);
}

export function applyHostContext(ctx: McpUiHostContext | undefined): void {
  if (!ctx) {
    return;
  }
  if (ctx.theme === 'light' || ctx.theme === 'dark') {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

export function initHostStyling(app: App): void {
  app.onhostcontextchanged = (ctx) => {
    applyHostContext(ctx);
  };
}

export function finishHostStyling(app: App): void {
  const ctx = app.getHostContext();
  if (ctx) {
    applyHostContext(ctx);
  } else if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    applyDocumentTheme('dark');
  } else {
    applyDocumentTheme('light');
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function shortHash(hash: string): string {
  return hash.length > 12 ? hash.slice(0, 12) : hash;
}

export function toFileUri(filePath: string): string | undefined {
  if (!filePath.trim()) {
    return undefined;
  }
  if (filePath.startsWith('file://')) {
    return filePath;
  }
  if (filePath.startsWith('/')) {
    return `file://${filePath.split('/').map(encodeURIComponent).join('/')}`;
  }
  if (/^[A-Za-z]:[\\/]/.test(filePath)) {
    const normalized = filePath.replace(/\\/g, '/');
    return `file:///${normalized.split('/').map(encodeURIComponent).join('/')}`;
  }
  return undefined;
}

export function extractStructuredPayload(result: Record<string, unknown>): Record<string, unknown> | undefined {
  if (isRecord(result.structuredContent)) {
    return result.structuredContent;
  }
  const content = result.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (isRecord(item) && item.type === 'text' && typeof item.text === 'string') {
        try {
          const parsed = JSON.parse(item.text) as unknown;
          if (isRecord(parsed)) {
            return parsed;
          }
        } catch {}
      }
    }
  }
  return undefined;
}

export function extractErrorMessage(result: Record<string, unknown>): string {
  const structured = extractStructuredPayload(result);
  if (structured && isRecord(structured.error) && typeof structured.error.message === 'string') {
    return structured.error.message;
  }
  const content = result.content;
  if (Array.isArray(content)) {
    const textItem = content.find((item) => isRecord(item) && item.type === 'text' && typeof item.text === 'string');
    if (textItem && isRecord(textItem) && typeof textItem.text === 'string') {
      return textItem.text;
    }
  }
  return 'The tool call returned an error.';
}

async function callToggleAuxPane(
  app: App,
  tabType: 'fileView' | 'browserView',
  uri: string
): Promise<{ isError?: boolean }> {
  const req = {
    method: 'com.google.antigravity/toggle-aux-pane',
    params: { tabType, uri }
  } as unknown as Parameters<App['request']>[0];
  return (await app.request(req, McpUiOpenLinkResultSchema)) as { isError?: boolean };
}

export async function tryOpenInAuxPane(
  app: App,
  tabType: 'fileView' | 'browserView',
  uri: string,
  setStatus: (msg: string, tone?: 'neutral' | 'error' | 'success') => void
): Promise<void> {
  if (tabType === 'browserView' && /^https?:\/\//i.test(uri)) {
    try {
      const res = await callToggleAuxPane(app, tabType, uri);
      if (res && res.isError) {
        if (app.getHostCapabilities()?.openLinks) {
          const opened = await app.openLink({ url: uri });
          if (!opened.isError) {
            setStatus(`Opened ${uri} in external browser.`, 'success');
            return;
          }
        }
        setStatus(`Preview could not be opened automatically: ${uri}`, 'error');
        return;
      }
      setStatus(`Opened preview in side pane: ${uri}`, 'success');
      return;
    } catch {
      if (app.getHostCapabilities()?.openLinks) {
        try {
          const opened = await app.openLink({ url: uri });
          if (!opened.isError) {
            setStatus(`Opened ${uri} in external browser.`, 'success');
            return;
          }
        } catch {}
      }
      setStatus(`Open this URL manually: ${uri}`, 'neutral');
      return;
    }
  }

  try {
    const res = await callToggleAuxPane(app, tabType, uri);
    if (res && res.isError) {
      setStatus(`Host could not open ${uri} in side pane.`, 'error');
      return;
    }
    setStatus(`Opened ${uri} in side pane.`, 'success');
  } catch {
    setStatus(`Side pane preview is unavailable in this host. File: ${uri}`, 'neutral');
  }
}

export function renderStateCard(
  root: HTMLElement,
  eyebrow: string,
  title: string,
  message: string,
  tone: 'neutral' | 'danger' | 'warn' = 'neutral'
): void {
  clear(root);
  const card = el(
    'section',
    tone === 'danger'
      ? 'sn-card sn-hero-danger sn-state-card'
      : tone === 'warn'
        ? 'sn-card sn-hero-open sn-state-card'
        : 'sn-card sn-state-card'
  );
  card.append(el('div', 'sn-eyebrow', eyebrow), el('h1', 'sn-title', title), el('p', 'sn-subtitle', message));
  root.appendChild(card);
}
