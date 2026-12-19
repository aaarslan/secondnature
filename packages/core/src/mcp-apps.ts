import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const PROPOSAL_REVIEW_APP_URI = 'ui://secondnature/proposal-review';
export const DELIVERY_RECEIPT_APP_URI = 'ui://secondnature/delivery-receipt';

export type McpAppId = 'proposal-review' | 'delivery-receipt';

export const MCP_APP_RESOURCE_META: Record<string, unknown> = {
  ui: {
    prefersBorder: true
  },
  'com.google.antigravity/ui': {
    scrollable: false
  }
};

export function makeMcpAppToolMeta(resourceUri: string): Record<string, unknown> {
  return {
    ui: {
      resourceUri
    },
    'ui/resourceUri': resourceUri
  };
}

interface McpAppAssetsModule {
  PROPOSAL_REVIEW_APP_HTML: string;
  DELIVERY_RECEIPT_APP_HTML: string;
}

let cachedAssets: McpAppAssetsModule | undefined;

async function loadBundledAssets(): Promise<McpAppAssetsModule> {
  if (cachedAssets) {
    return cachedAssets;
  }
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(currentDir, 'mcp-apps-assets.js'),
    path.resolve(currentDir, '..', '..', 'dist', 'mcp-apps-assets.js')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const mod = (await import(pathToFileURL(candidate).href)) as McpAppAssetsModule;
      cachedAssets = mod;
      return mod;
    }
  }
  throw new Error('Compiled MCP Apps assets (mcp-apps-assets.js) not found. Run @secondnature/core build first.');
}

export async function loadMcpAppHtml(appId: McpAppId): Promise<string> {
  const overrideDir = process.env.SECONDNATURE_APP_HTML_DIR?.trim();
  if (overrideDir) {
    const overridePath = path.resolve(overrideDir, `${appId}.html`);
    const resolvedDir = path.resolve(overrideDir);
    if (
      overridePath.startsWith(`${resolvedDir}${path.sep}`) &&
      fs.existsSync(overridePath) &&
      fs.statSync(overridePath).isFile()
    ) {
      return fs.readFileSync(overridePath, 'utf8');
    }
  }
  const assets = await loadBundledAssets();
  return appId === 'proposal-review'
    ? assets.PROPOSAL_REVIEW_APP_HTML
    : assets.DELIVERY_RECEIPT_APP_HTML;
}
