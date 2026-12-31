// Makes the game's levels (public/src/level.js: NAME.level.json) from .rdl
// files, each beside its .rdl:
//
//   node utils/rdl2level.mjs [--force] MISSION | FILE.rdl ...
//
// MISSION: a folder of public/assets/missions (every .rdl in it, but copies
// kept as NAME.SOMETHING.rdl). A level that's there already is left alone
// (it may have been worked on in the editor since) unless --force. An old fog
// file beside the .rdl (NAME.json) goes into the level's settings.
// Needs the server's packages (npm install --prefix server).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../server/env.js';
const { textureTable } = await import('../public/src/data.js');
const { parseRdl, rdlToLevel } = await import('../public/src/edit/rdl.js');
const { stringify } = await import('../public/src/level.js');
const { ROCK } = await import('../public/src/rock.js');

const MISSIONS = fileURLToPath(new URL('../public/assets/missions/', import.meta.url));
const args = process.argv.slice(2), force = args.includes('--force'), { byId } = await textureTable();
const files = args.filter(a => a !== '--force').flatMap(a => /\.rdl$/i.test(a) ? [a]
	: fs.readdirSync(path.join(MISSIONS, a)).filter(f => /^[^.]+\.rdl$/i.test(f)).sort().map(f => path.join(MISSIONS, a, f)));
if (!files.length) console.log('usage: node utils/rdl2level.mjs [--force] MISSION | FILE.rdl ...');
for (const file of files) {
	const out = file.replace(/\.rdl$/i, '.level.json'), fog = file.replace(/\.rdl$/i, '.json'), name = path.relative(MISSIONS, out);
	if (fs.existsSync(out) && !force) { console.log(`${name}: there already; left alone`); continue; }
	const { level, warnings } = rdlToLevel(parseRdl(fs.readFileSync(file)), { nameFor: id => byId.get(id) ?? `#${id}`, rocks: new Set(Object.keys(ROCK)) });
	if (fs.existsSync(fog)) {
		const old = JSON.parse(fs.readFileSync(fog, 'utf8'));
		level.settings.fog = { ...old.fog, regions: (old.regions ?? []).map(r => ({ entrances: (r.entrances ?? []).map(e => e.split('/').map(Number)), ...r.fog })) };
	}
	fs.writeFileSync(out, stringify(level));
	console.log(`${name}: ${Object.keys(level.segments).length} segments, ${Object.keys(level.portals).length} portals, ${Object.keys(level.entities).length} entities, ${Object.keys(level.events).length} events`);
	for (const w of warnings) console.log(`   ${w}`);
}
