// Serves a fake claude.ai page that runs the real dist/content.js with a mocked chrome API.
// Usage: npm run build && npm run harness   then open http://127.0.0.1:8766/
// In DevTools or a browser tool, window.__db and window.__adapter are available for assertions.
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const PORT = 8766;

const result = await build({
  entryPoints: [path.join(here, 'mock.ts')],
  bundle: true,
  format: 'iife',
  write: false,
  nodePaths: [path.join(root, 'node_modules')],
});
const mockJs = result.outputFiles[0].contents;

const server = http.createServer(async (req, res) => {
  const url = (req.url ?? '/').split('?')[0];
  const send = (type, body) => {
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };
  try {
    if (url === '/mock.js') return send('text/javascript', mockJs);
    if (url === '/content.js') return send('text/javascript', await readFile(path.join(root, 'dist/content.js')));
    // Every other path serves the page, so /chat/<id> URLs work after a reload.
    return send('text/html', await readFile(path.join(here, 'index.html')));
  } catch (err) {
    res.writeHead(500);
    res.end(String(err));
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`Harness running at http://127.0.0.1:${PORT}/`));
