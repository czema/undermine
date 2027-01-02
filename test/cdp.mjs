// Live game test: drive headless Chromium over CDP. It loads a page, runs a
// steps file, and prints the page's console output; steps can take screenshots.
//
//   node test/cdp.mjs https://undermine.win/ test/steps-example.mjs
//
// A steps file exports `async function ({ evaluate, shot, sleep, send })`:
// evaluate(expr) runs JS in the page and returns its value, shot(name) saves a
// screenshot, sleep(ms) waits, and send(method, params) is CDP's own (real
// key presses and clicks: Input.dispatchKeyEvent...). The game is on window.game; game.start()
// starts the level picked (game.settings) without pointer lock. Headless game time runs about 3x slower
// than real time, and sound can't be heard.
// If it fails with "webSocketDebuggerUrl", the browser didn't start: run it again.
// Environment overrides: CDP_CHROME (the browser), CDP_OUT (screenshots and
// browser profiles; default the system temp folder), CDP_PORT (default 9333:
// another for each run at the same time).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.CDP_CHROME || 'C:/Users/Chet/AppData/Local/ms-playwright/chromium-1234/chrome-win64/chrome.exe';
const OUT = process.env.CDP_OUT || path.join(os.tmpdir(), 'undermine-cdp');
fs.mkdirSync(OUT, { recursive: true });
const url = process.argv[2];
const stepsFile = process.argv[3];
const PORT = Number(process.env.CDP_PORT) || 9333;

const proc = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${OUT}/chrome-prof-${Date.now()}`,
	'--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1024,640', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ver;
for (let i = 0; i < 50; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); break; } catch { await sleep(200); } }
const page = ver.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', ev => {
	const m = JSON.parse(ev.data);
	if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
	if (m.method === 'Runtime.consoleAPICalled') console.log(`[console.${m.params.type}]`, m.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 400));
	if (m.method === 'Runtime.exceptionThrown') console.log('[exception]', m.params.exceptionDetails.exception?.description?.slice(0, 600) || m.params.exceptionDetails.text);
	if (m.method === 'Log.entryAdded') console.log(`[log.${m.params.entry.level}]`, m.params.entry.text.slice(0, 300), m.params.entry.url || '');
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async expr => {
	const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
	if (r.result?.exceptionDetails) return 'ERR ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
	return r.result?.result?.value;
};
const shot = async name => {
	const r = await send('Page.captureScreenshot', { format: 'png' });
	fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'));
	console.log('screenshot', path.join(OUT, name));
};
await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Page.navigate', { url });
const steps = (await import(pathToFileURL(path.resolve(stepsFile)).href)).default;
try { await steps({ evaluate, shot, sleep, send }); } catch (e) { console.log('steps failed', e); }
ws.close(); proc.kill();
process.exit(0);
