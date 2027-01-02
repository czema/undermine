// The editor's file store (src/edit/editor.js), at /LEVELS on the site: the
// new game's levels, public/assets/missions/undermine/NAME.level.json.
//   GET  LEVELS/list            [{ name, size, time }]
//   POST LEVELS/save?name=x     the request's body is x.level.json from now on
//                               (the file it replaces is kept beside it, as .bak)
//   POST LEVELS/campaign        the same for the mission's campaign.json
// Both want the key: the X-Editor-Key header must be what server/editor.key
// holds (made up the first time the server starts; it's not in the repository).
// (POST: IIS's WebDAV, where it's on, takes PUT for itself.)
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const LEVELS = 'levels';
const DIR = fileURLToPath(new URL('../public/assets/missions/undermine/', import.meta.url));
const KEY_FILE = fileURLToPath(new URL('./editor.key', import.meta.url));
const MAX = 8 << 20; // bytes in a level
const END = '.level.json';
const fine = name => /^[a-z0-9][a-z0-9_-]{0,39}$/.test(name);

if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, randomBytes(18).toString('base64url') + '\n');
const key = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim());

export function levels(req, res, url, reply) {
	const given = Buffer.from(String(req.headers['x-editor-key'] ?? ''));
	if (!key.length || given.length !== key.length || !timingSafeEqual(given, key)) return reply(403, 'text/plain', 'wrong key');
	const what = url.pathname.slice(LEVELS.length + 1), name = url.searchParams.get('name') ?? '';
	if (req.method === 'GET' && what === '/list') {
		const list = fs.readdirSync(DIR).filter(f => f.endsWith(END) && fine(f.slice(0, -END.length))).map(f => {
			const st = fs.statSync(path.join(DIR, f));
			return { name: f.slice(0, -END.length), size: st.size, time: st.mtimeMs };
		});
		return reply(200, 'application/json', JSON.stringify(list));
	}
	const campaign = what === '/campaign';
	if (req.method !== 'POST' || !campaign && (what !== '/save' || !fine(name))) return reply(400, 'text/plain', 'bad request');
	if (Number(req.headers['content-length']) > MAX) return reply(413, 'text/plain', 'too big');
	const chunks = [];
	let size = 0;
	req.on('data', c => { if ((size += c.length) > MAX) { reply(413, 'text/plain', 'too big'); req.destroy(); } else chunks.push(c); });
	req.on('end', () => {
		const body = Buffer.concat(chunks);
		try {
			if (JSON.parse(body).format !== (campaign ? 'undermine-campaign' : 'undermine-level')) throw 0;
		} catch { return reply(400, 'text/plain', `not a ${campaign ? 'campaign' : 'level'} file`); }
		// Into a hidden file first: a failed write doesn't leave half a level under the name.
		const file = path.join(DIR, campaign ? 'campaign.json' : name + END), part = path.join(DIR, `.${name || 'campaign'}.part`);
		try {
			fs.writeFileSync(part, body);
			if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
			fs.renameSync(part, file);
		} catch (err) {
			fs.rm(part, () => {});
			return reply(500, 'text/plain', err.message);
		}
		reply(200, 'application/json', JSON.stringify({ name, size: body.length }));
	});
}
