// Local static server for dist honoring BASE_PATH (for manual search checks).
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.mjs';

const config = loadConfig();
const port = Number(process.env.PORT ?? 8080);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };

http
  .createServer(async (req, res) => {
    let p;
    try {
      p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      return res.writeHead(400).end('bad request');
    }
    if (!p.startsWith(config.basePath)) p = config.basePath.slice(0, -1) + p; // convenience: /x -> base/x
    p = p.slice(config.basePath.length);
    let file = path.join(config.outDir, p);
    if (file !== config.outDir && !file.startsWith(config.outDir + path.sep)) return res.writeHead(403).end();
    try {
      if ((await fs.stat(file)).isDirectory()) file = path.join(file, 'index.html');
      const data = await fs.readFile(file);
      res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' }).end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }).end(await fs.readFile(path.join(config.outDir, '404.html')).catch(() => 'not found'));
    }
  })
  .listen(port, () => console.log(`http://localhost:${port}${config.basePath}`));
