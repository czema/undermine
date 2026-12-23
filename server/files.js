// A bare file manager for public/assets/music (the game's music: main.js
// playMusic), at /FILES on the site: list, play, upload and delete. Anyone
// with the address may use it (it isn't linked from anywhere).
//   GET  FILES                  the page
//   GET  FILES/list             [{ name, size, time }]
//   POST FILES/upload?name=x    the request's body saved as x (over any x there)
//   POST FILES/delete?name=x
// (POST for both: IIS's WebDAV, where it's on, takes PUT and DELETE for itself.)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FILES = 'music-files-7kq2';
const DIR = fileURLToPath(new URL('../public/assets/music/', import.meta.url));
const MAX = 25 << 20; // bytes in a file (IIS takes 28.6 MB at most)
// A plain name: no folders, nothing hidden (a leading dot: uploads under way are .name.part).
const fine = name => /^\w[\w .()-]{0,99}$/.test(name);

export function files(req, res, url, reply) {
	const what = url.pathname.slice(FILES.length + 1), name = url.searchParams.get('name') ?? '';
	if (req.method === 'GET' && what === '') return reply(200, 'text/html', PAGE);
	if (req.method === 'GET' && what === '/list') {
		const list = fs.readdirSync(DIR, { withFileTypes: true }).filter(f => f.isFile() && fine(f.name)).map(f => {
			const st = fs.statSync(path.join(DIR, f.name));
			return { name: f.name, size: st.size, time: st.mtimeMs };
		});
		return reply(200, 'application/json', JSON.stringify(list));
	}
	if (req.method !== 'POST' || !fine(name)) return reply(400, 'text/plain', 'bad request');
	const file = path.join(DIR, name);
	if (what === '/delete') return fs.unlink(file, err => reply(err ? 404 : 200));
	if (what !== '/upload') return reply(404);
	if (Number(req.headers['content-length']) > MAX) return reply(413, 'text/plain', 'too big');
	// Into a hidden file first: a broken upload doesn't leave half a file under the name.
	const part = path.join(DIR, `.${name}.part`), out = fs.createWriteStream(part);
	let size = 0;
	const fail = code => { out.destroy(); fs.rm(part, () => {}); if (!res.headersSent) reply(code); };
	req.on('data', c => { if ((size += c.length) > MAX) { req.unpipe(out); fail(413); req.destroy(); } });
	req.on('aborted', () => fail(400));
	out.on('error', () => fail(500));
	out.on('finish', () => { if (size <= MAX) fs.rename(part, file, err => reply(err ? 500 : 200)); });
	req.pipe(out);
}

const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Music files</title>
<style>
	body { background: #111; color: #ddd; font: 14px system-ui, sans-serif; margin: 2em; }
	table { border-collapse: collapse; margin: 1em 0; }
	td, th { padding: 4px 14px 4px 0; text-align: left; }
	td.n { text-align: right; }
	a { color: #6cf; }
	button { cursor: pointer; }
	#drop { border: 2px dashed #555; padding: 1.5em; max-width: 40em; }
	#drop.over { border-color: #6cf; }
</style></head><body>
<h1>Music files</h1>
<p>The game plays <b>levelNN.ogg</b> on each level (NN: its number in the mission, 01, 02, ...; secret levels after the last), <b>exit.ogg</b> from the reactor's destruction, <b>intro.ogg</b> on the menus and an online game's waiting room before it starts, and <b>end.ogg</b> in the waiting room after that and at the end. Reload the game to hear a new upload.</p>
<div id="drop">Drop files here, or <input type="file" id="pick" multiple> <span id="status"></span></div>
<table><thead><tr><th>NAME</th><th>SIZE</th><th>CHANGED</th><th></th><th></th></tr></thead><tbody id="list"></tbody></table>
<script>
const base = '${FILES}/', music = 'assets/music/', status = document.getElementById('status');
const esc = s => s.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
async function list() {
	const files = await (await fetch(base + 'list')).json();
	files.sort((a, b) => a.name.localeCompare(b.name));
	document.getElementById('list').innerHTML = files.map(f => '<tr><td><a href="' + music + encodeURIComponent(f.name) + '?' + f.time + '" target="_blank">' + esc(f.name) + '</a></td>'
		+ '<td class="n">' + (f.size / 1048576).toFixed(2) + ' MB</td><td>' + new Date(f.time).toLocaleString() + '</td>'
		+ '<td>' + (/\\.(ogg|mp3|wav|opus|m4a|flac)$/i.test(f.name) ? '<audio controls preload="none" src="' + music + encodeURIComponent(f.name) + '?' + f.time + '"></audio>' : '') + '</td>'
		+ '<td><button data-name="' + esc(f.name) + '">DELETE</button></td></tr>').join('') || '<tr><td>No files yet.</td></tr>';
}
async function upload(files) {
	for (const f of files) {
		status.textContent = 'Uploading ' + f.name + '...';
		const res = await fetch(base + 'upload?name=' + encodeURIComponent(f.name), { method: 'POST', body: f });
		if (!res.ok) { status.textContent = f.name + ': ' + (res.status === 413 ? 'too big (25 MB at most)' : res.status === 400 ? 'not a plain file name' : 'failed (' + res.status + ')'); await list(); return; }
	}
	status.textContent = 'Done.';
	list();
}
document.getElementById('pick').onchange = e => { upload([...e.target.files]); e.target.value = ''; };
const drop = document.getElementById('drop');
drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); upload([...e.dataTransfer.files]); };
document.getElementById('list').onclick = async e => {
	const name = e.target.dataset.name;
	if (!name || !confirm('Delete ' + name + '?')) return;
	await fetch(base + 'delete?name=' + encodeURIComponent(name), { method: 'POST', body: '' }); // (IIS wants a length)
	list();
};
list();
</script></body></html>`;
