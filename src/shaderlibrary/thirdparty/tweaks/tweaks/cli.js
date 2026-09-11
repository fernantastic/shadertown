#!/usr/bin/env node
import { createServer } from 'http';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { extname, join, dirname } from 'path';
import { exec } from 'child_process';

const args = process.argv.slice(2);
const noOpen = args.includes('--no-open');
const filteredArgs = args.filter(a => !a.startsWith('--'));
const firstArg = filteredArgs[0]; // First arg: if it's a number, it's the port. Otherwise it's the tweaks path.
const isPort = firstArg && /^\d+$/.test(firstArg);
const PORT = isPort ? Number(firstArg) : 47471;
const TWEAKS_PATH = isPort ? (filteredArgs[1] || './tweaks.js') : (firstArg || './tweaks.js');
const WEB_PATH = '/' + TWEAKS_PATH.replace(/^\.\//, '');
const DIR = dirname(TWEAKS_PATH).replace(/^\.$|^\.\//, '');
const URL = `http://localhost:${PORT}/${DIR ? DIR + '/' : ''}`;
const TWEAKS_TEMPLATE = `/** @type {{ __path__: string, data: Object }} */\nexport const tweaks = `;
/** @type {Record<string, string>} */
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };

function openBrowser() {
  if (noOpen) return;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  exec(`${cmd} ${URL}`);
}

if (!existsSync(TWEAKS_PATH)) {
  writeFileSync(TWEAKS_PATH, `${TWEAKS_TEMPLATE}{\n  __path__: '${WEB_PATH}',\n  data: {},\n};\n`);
  console.log(`Created ${TWEAKS_PATH}`);
}

createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (req.url === '/__tweaks__/ping') return res.writeHead(200).end('ok');
  if (req.url === '/__tweaks__/save' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        const filePath = '.' + data.__path__;
        writeFileSync(filePath, `${TWEAKS_TEMPLATE}${JSON.stringify(data, null, 2)};\n`);
        console.log(`\x1b[32mSaved ${filePath}\x1b[0m`);
        res.writeHead(200).end('ok');
      } catch (e) {
        console.error('Save failed:', /** @type {Error} */(e).message);
        res.writeHead(400).end('Invalid JSON');
      }
    });
    return;
  }
  let path = req.url || '/';
  if (path.endsWith('/')) path += 'index.html';
  if (!extname(path)) path += '/index.html';
  try {
    const content = readFileSync(join('.', path));
    res.writeHead(200, { 'Content-Type': MIME[extname(path)] || 'text/plain' }).end(content);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).on('error', (/** @type {NodeJS.ErrnoException} */err) => {
  if (err.code !== 'EADDRINUSE') {
    console.error('Server error:', err.message);
    process.exit(1);
  }
  const kill = process.platform === 'win32' ? `npx kill-port ${PORT}` : `lsof -ti :${PORT} | xargs kill`;
  console.error(`\x1b[31mPort ${PORT} is already in use\x1b[0m`);
  // Include the tweaks path in the suggested command unless it's the default
  const tweaksArg = TWEAKS_PATH !== './tweaks.js' ? ' ' + TWEAKS_PATH : '';
  console.log(`Use a different port: \x1b[36mnpx tweaks ${PORT + 1}${tweaksArg}\x1b[0m`);
  console.log(`Or kill it: \x1b[36m${kill}\x1b[0m`);
  process.exit(1);
}).listen(PORT, () => {
  console.log(`Tweaks server running at \x1b[34m${URL}\x1b[0m`);
  openBrowser();
});
