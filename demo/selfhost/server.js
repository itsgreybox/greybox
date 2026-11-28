// greybox self-hosted web scanner.
//
// Runs the SAME analysis code as the hosted demo (../api/_lib/analyze.js) and
// serves the same pages, but inside your own network:
//   - no outside services are contacted by default (fonts, charts and the
//     ZIP library are served from this container, analytics is removed);
//   - the routes that fetch code from GitHub, GitLab or Bitbucket are OFF
//     unless you set GREYBOX_ALLOW_OUTBOUND=true;
//   - AI explanations are off unless you configure a model (see docs/SELF_HOSTING.md);
//   - there is NO built-in login. Put it behind your own reverse proxy or SSO.
//
// Not a hardened product yet: see docs/SELF_HOSTING.md "What is not done".

const http = require('http');
const fs = require('fs');
const path = require('path');

const SITE_DIR = process.env.GREYBOX_SITE_DIR || path.join(__dirname, '..', 'site');
const API_DIR = path.join(__dirname, '..', 'api');
const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const ALLOW_OUTBOUND = /^(1|true|yes)$/i.test(process.env.GREYBOX_ALLOW_OUTBOUND || '') &&
  !/^(1|true|yes)$/i.test(process.env.GREYBOX_OFFLINE || '');

const PAGES = {
  '/': 'index.html', '/index.html': 'index.html', '/live': 'live.html', '/live.html': 'live.html',
  '/sample': 'sample.html', '/sample.html': 'sample.html', '/why': 'why.html', '/why.html': 'why.html',
  '/pricing': 'pricing.html', '/pricing.html': 'pricing.html', '/contact': 'contact.html', '/contact.html': 'contact.html',
  '/case-studies': 'case-studies.html', '/case-studies.html': 'case-studies.html',
  '/self-host': 'self-host.html', '/self-host.html': 'self-host.html',
};
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

// Files that normally come from the internet are served from this container.
const VENDOR = {
  '/vendor/mermaid.min.js': () => require.resolve('mermaid/dist/mermaid.min.js'),
  '/vendor/jszip.min.js': () => require.resolve('jszip/dist/jszip.min.js'),
};

// Self-host pages must not call out. Rewrite the three outside references.
function localizeHtml(html) {
  return html
    .replace(/https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/mermaid\/[\d.]+\/mermaid\.min\.js/g, '/vendor/mermaid.min.js')
    .replace(/https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/jszip\/[\d.]+\/jszip\.min\.js/g, '/vendor/jszip.min.js')
    .replace(/<link[^>]+fonts\.(googleapis|gstatic)\.com[^>]*>\s*/g, '')
    .replace(/<script[^>]+_vercel\/insights[^>]*><\/script>\s*/g, '');
}

const OUTBOUND_ROUTES = new Set(['scan', 'scan-gitlab', 'scan-gitlab-org', 'scan-bitbucket', 'scan-org']);
const LOCAL_ROUTES = new Set(['scan-zip']);

function wrapRes(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); return res; };
  return res;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return raw ? JSON.parse(raw) : {}; } catch (e) { return {}; }
}

async function handleApi(req, res, name) {
  wrapRes(res);
  if (!LOCAL_ROUTES.has(name) && !OUTBOUND_ROUTES.has(name)) return res.status(404).json({ error: 'Unknown API route' });
  if (OUTBOUND_ROUTES.has(name) && !ALLOW_OUTBOUND) {
    return res.status(403).json({
      error: 'This route fetches code from the internet, so it is switched off in this self-hosted install. ' +
             'Upload a ZIP of your code instead, or set GREYBOX_ALLOW_OUTBOUND=true if your security team allows outbound access to the code host.',
    });
  }
  try {
    const handler = require(path.join(API_DIR, name + '.js'));
    if (!LOCAL_ROUTES.has(name)) req.body = await readJsonBody(req); // scan-zip reads the raw stream itself
    return await handler(req, res);
  }
  catch (e) { return res.status(500).json({ error: String(e && e.message || e) }); }
}

function serveFile(res, file, isHtml) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.statusCode = 404; return res.end('Not found'); }
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(isHtml ? localizeHtml(buf.toString('utf8')) : buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/healthz') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ ok: true, outbound_routes_enabled: ALLOW_OUTBOUND })); }
  if (url.startsWith('/api/')) return handleApi(req, res, url.slice(5).replace(/\.js$/, ''));
  if (VENDOR[url]) { try { return serveFile(res, VENDOR[url](), false); } catch (e) { res.statusCode = 500; return res.end('vendor file missing'); } }
  if (PAGES[url]) return serveFile(res, path.join(SITE_DIR, PAGES[url]), true);
  // static assets: only plain files inside the site folder, no path tricks
  const rel = path.normalize(url).replace(/^(\.\.[\/\\])+/, '');
  const full = path.join(SITE_DIR, rel);
  if (full.startsWith(SITE_DIR + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile() && !full.endsWith('.html')) return serveFile(res, full, false);
  res.statusCode = 404; res.end('Not found');
});

server.listen(PORT, HOST, () => {
  console.log(`greybox self-hosted scanner on http://${HOST}:${PORT}  (outbound code-host routes: ${ALLOW_OUTBOUND ? 'ON' : 'off'})`);
});
