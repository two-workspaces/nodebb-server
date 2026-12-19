'use strict';
// Railway wrapper: a plain page on $PORT saying why NodeBB isn't running, so a bad variable or
// an unreachable database shows a reason instead of a crash loop.
//   node notice.js STATUS
// STATUS 200 keeps the deployment green while somebody has to change something; 503 tells
// browsers and crawlers that the forum is back in a moment.
const fs = require('fs');
const http = require('http');
const path = require('path');

const status = parseInt(process.argv[2], 10) || 200;
const file = path.join(process.env.NODEBB_RUN || '/tmp/railway', 'notice.txt');
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function read() {
	let text = 'NodeBB is starting\nThis takes a moment.';
	try {
		text = fs.readFileSync(file, 'utf8');
	} catch (err) { /* not written yet */ }
	const [title, ...rest] = text.split('\n');
	return { title, paragraphs: rest.join('\n').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean) };
}

http.createServer((req, res) => {
	const { title, paragraphs } = read();
	const json = req.url.startsWith('/api/');
	const body = json ? JSON.stringify({ status: { code: 'unavailable', message: title }, notice: paragraphs }) : `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${status === 200 ? 30 : 5}"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>
body{font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:44rem;margin:4rem auto;padding:0 1.25rem;color:#1f2933;background:#fff}
h1{font-size:1.45rem;color:#0b5ed7}code{background:#eef2f7;padding:.1rem .3rem;border-radius:4px;font-size:.92em;overflow-wrap:anywhere}
small{color:#5b6b7b}</style></head><body><h1>${esc(title)}</h1>
${paragraphs.map(p => `<p>${esc(p).replace(/`([^`]+)`/g, '<code>$1</code>')}</p>`).join('\n')}
<p><small>Shown by the Railway template's start script. This page reloads by itself.</small></p></body></html>`;
	res.writeHead(status, {
		'content-type': json ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
		'cache-control': 'no-store',
		'content-length': Buffer.byteLength(body),
		connection: 'close',
		...(status === 503 ? { 'retry-after': '10' } : {}),
	});
	res.end(req.method === 'HEAD' ? undefined : body);
	req.resume();
}).listen(parseInt(process.env.PORT, 10) || 4567, '0.0.0.0');
process.on('SIGTERM', () => process.exit(0));
