// Serves spike/fixtures on 127.0.0.1 (and localhost, for the cross-origin frame), plus a
// generated one-page PDF. Run standalone for the manual checks: node spike/serve-fixtures.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const TYPES = { '.html': 'text/html; charset=utf-8', '.pdf': 'application/pdf' };

/** Minimal valid PDF with two lines of selectable text. */
export function samplePdf() {
  const content =
    'BT /F1 18 Tf 72 720 Td (PDF line one: sea levels rose 3.7 mm per year.) Tj ' +
    '0 -28 Td (PDF line two: thermal expansion and glacier melt.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

/** Loopback only: 127.0.0.1, plus ::1 on the same port so "localhost" works either way. */
export async function startFixtureServer(port = 0) {
  const handler = createHandler();
  const v4 = await listen(http.createServer(handler), port, '127.0.0.1');
  const v6 = await listen(http.createServer(handler), v4.address().port, '::1').catch(() => null);
  return {
    port: v4.address().port,
    close: () => Promise.all([v4, v6].filter(Boolean).map((s) => new Promise((r) => s.close(r)))),
  };
}

function createHandler() {
  return async (req, res) => {
    const { pathname } = new URL(req.url, 'http://fixture');
    if (pathname === '/sample.pdf') {
      res.writeHead(200, { 'content-type': TYPES['.pdf'] });
      res.end(samplePdf());
      return;
    }
    const file = path.join(FIXTURES, path.normalize(pathname === '/' ? '/page.html' : pathname));
    if (!file.startsWith(FIXTURES + path.sep)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const data = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404).end('not found');
    }
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { port } = await startFixtureServer(Number(process.env.PORT ?? 8787));
  console.log(`Fixture page:  http://127.0.0.1:${port}/page.html`);
  console.log(`Sample PDF:    http://127.0.0.1:${port}/sample.pdf`);
  console.log('Ctrl+C to stop.');
}
