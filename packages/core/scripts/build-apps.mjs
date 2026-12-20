import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const coreRoot = path.resolve(scriptDir, '..');
const appsDir = path.join(coreRoot, 'apps');
const distDir = path.join(coreRoot, 'dist');
const corePkg = JSON.parse(fs.readFileSync(path.join(coreRoot, 'package.json'), 'utf8'));
if (typeof corePkg.version !== 'string' || !corePkg.version.trim()) {
  throw new Error('Missing core package version');
}
const MAX_APP_HTML_BYTES = 512 * 1024;

function extractBaseCss() {
  const sharedPath = path.join(appsDir, 'shared.ts');
  const source = fs.readFileSync(sharedPath, 'utf8');
  const match = source.match(/export const BASE_APP_CSS = `([\s\S]*?)`;/);
  if (!match || !match[1]) {
    throw new Error('Failed to extract BASE_APP_CSS from packages/core/apps/shared.ts');
  }
  return match[1];
}

function escapeInlineScript(code) {
  return code.replace(/<\/script/gi, '<\\/script');
}

function wrapHtml(title, css, js) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${css}</style></head><body><main id="app"></main><script>${escapeInlineScript(js)}</script></body></html>\n`;
  const bytes = Buffer.byteLength(html, 'utf8');
  if (bytes >= MAX_APP_HTML_BYTES) {
    throw new Error(`MCP App "${title}" HTML is ${bytes} bytes, exceeding ${MAX_APP_HTML_BYTES}-byte limit.`);
  }
  if (/<script[^>]+src=["']https?:/i.test(html) || /<link[^>]+href=["']https?:/i.test(html)) {
    throw new Error(`MCP App "${title}" HTML must not reference external http(s) scripts or stylesheets.`);
  }
  return html;
}

async function bundleEntry(entryFile) {
  const result = await esbuild.build({
    entryPoints: [path.join(appsDir, entryFile)],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    treeShaking: true,
    define: {
      __SECONDNATURE_APP_VERSION__: JSON.stringify(corePkg.version)
    }
  });
  const output = result.outputFiles?.[0]?.text;
  if (!output) {
    throw new Error(`esbuild produced no output for ${entryFile}`);
  }
  return output;
}

const css = extractBaseCss();
const proposalJs = await bundleEntry('proposal-review.ts');
const receiptJs = await bundleEntry('delivery-receipt.ts');

const proposalHtml = wrapHtml('Secondnature Proposal Review', css, proposalJs);
const receiptHtml = wrapHtml('Secondnature Delivery Receipt', css, receiptJs);

fs.mkdirSync(distDir, { recursive: true });
const outModule = [
  `export const PROPOSAL_REVIEW_APP_HTML = ${JSON.stringify(proposalHtml)};`,
  `export const DELIVERY_RECEIPT_APP_HTML = ${JSON.stringify(receiptHtml)};`,
  ''
].join('\n');

fs.writeFileSync(path.join(distDir, 'mcp-apps-assets.js'), outModule, 'utf8');
fs.writeFileSync(
  path.join(distDir, 'mcp-apps-assets.d.ts'),
  'export declare const PROPOSAL_REVIEW_APP_HTML: string;\nexport declare const DELIVERY_RECEIPT_APP_HTML: string;\n',
  'utf8'
);
console.log(
  `Built MCP Apps HTML assets: proposal-review=${Buffer.byteLength(proposalHtml, 'utf8')}B, delivery-receipt=${Buffer.byteLength(receiptHtml, 'utf8')}B`
);
