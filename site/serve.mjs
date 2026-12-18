import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'public');
const host = '127.0.0.1';
const port = Number.parseInt(process.env.PORT ?? '4173', 10);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.vtt': 'text/vtt; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function parseHeadersFile() {
  const headersPath = path.join(publicDir, '_headers');
  if (!fs.existsSync(headersPath)) {
    return [];
  }
  const rules = [];
  let currentRule = null;
  for (const rawLine of fs.readFileSync(headersPath, 'utf8').split(/\r?\n/)) {
    if (!rawLine.trim()) {
      continue;
    }
    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      currentRule = { pattern: rawLine.trim(), headers: {} };
      rules.push(currentRule);
      continue;
    }
    if (!currentRule) {
      continue;
    }
    const colonIdx = rawLine.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }
    const name = rawLine.slice(0, colonIdx).trim();
    const value = rawLine.slice(colonIdx + 1).trim();
    if (name && value) {
      currentRule.headers[name] = value;
    }
  }
  return rules;
}

const HEADER_RULES = parseHeadersFile();

function matchHeaderPattern(pattern, reqPath) {
  if (pattern === '/*') {
    return true;
  }
  if (pattern.endsWith('/*')) {
    const prefix = pattern.slice(0, -1);
    return reqPath.startsWith(prefix);
  }
  return reqPath === pattern;
}

function collectConfiguredHeaders(reqPath) {
  const out = {};
  for (const rule of HEADER_RULES) {
    if (matchHeaderPattern(rule.pattern, reqPath)) {
      Object.assign(out, rule.headers);
    }
  }
  return out;
}

function resolvePublicFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  } catch {
    return null;
  }
  const normalized = decoded === '/' ? '/index.html' : decoded.endsWith('/') ? `${decoded}index.html` : decoded;
  const candidate = path.resolve(publicDir, `.${normalized}`);
  if (candidate !== publicDir && !candidate.startsWith(`${publicDir}${path.sep}`)) {
    return null;
  }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate;
  }
  const htmlFallback = `${candidate}.html`;
  if (htmlFallback.startsWith(`${publicDir}${path.sep}`) && fs.existsSync(htmlFallback) && fs.statSync(htmlFallback).isFile()) {
    return htmlFallback;
  }
  return undefined;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }
  const reqPath = (req.url ?? '/').split('?')[0] || '/';
  const configuredHeaders = collectConfiguredHeaders(reqPath);
  const resolved = resolvePublicFile(req.url ?? '/');
  if (resolved === null) {
    res.writeHead(400, { ...configuredHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (resolved === undefined) {
    const notFoundPath = path.join(publicDir, '404.html');
    const body = fs.existsSync(notFoundPath) ? fs.readFileSync(notFoundPath) : Buffer.from('Not Found');
    res.writeHead(404, {
      ...configuredHeaders,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache'
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const body = fs.readFileSync(resolved);
  const totalLength = body.length;
  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const [rawStart, rawEnd] = rangeHeader.slice(6).split('-');
    const start = rawStart === '' ? Math.max(0, totalLength - Number.parseInt(rawEnd, 10)) : Number.parseInt(rawStart, 10);
    const end = rawEnd === '' || rawStart === '' ? totalLength - 1 : Math.min(totalLength - 1, Number.parseInt(rawEnd, 10));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalLength) {
      res.writeHead(416, {
        ...configuredHeaders,
        'Content-Range': `bytes */${totalLength}`
      });
      res.end();
      return;
    }
    const slice = body.subarray(start, end + 1);
    res.writeHead(206, {
      'Cache-Control': 'no-cache',
      ...configuredHeaders,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${totalLength}`,
      'Content-Length': String(slice.length)
    });
    res.end(req.method === 'HEAD' ? undefined : slice);
    return;
  }
  res.writeHead(200, {
    'Cache-Control': 'no-cache',
    ...configuredHeaders,
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(totalLength)
  });
  res.end(req.method === 'HEAD' ? undefined : body);
});

server.listen(port, host, () => {
  process.stdout.write(`Secondnature site preview running at http://${host}:${server.address().port}/\n`);
});
