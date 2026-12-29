// Makes levels from parts of the original ones. See README.md.
//   node levelgen.mjs search c1 [seeds]     tries seeds (default 600), lists the best
//   node levelgen.mjs make c1 254 [...]     writes out/c1_254.rdl and checks it
//   node levelgen.mjs all                   makes and checks every level in cfg.mjs, with its picked seed
//   node levelgen.mjs check FILE.rdl [...]  checks any level
import fs from 'node:fs';
import { fork, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cfgs } from './cfg.mjs';
import { rules } from './rules.mjs';
import { check } from './check.mjs';
const [, me, cmd, which, ...rest] = process.argv, OUT = new URL('out/', import.meta.url), SHARDS = 6;
fs.mkdirSync(OUT, { recursive: true });

function test(file) {
	const r = rules(file), c = check(file), t = spawnSync(process.execPath, [fileURLToPath(new URL('../../test/level.test.mjs', import.meta.url)), file], { encoding: 'utf8' });
	console.log(file, JSON.stringify(r.info));
	console.log('  way through', c.flown, c.flown === c.graph && c.flown.endsWith('exit') ? 'ok' : `BAD (without the ship's size: ${c.graph})`, '| sealed off:', c.shut.join(' ') || 'none', '| too tight:', c.tight.join(' ') || 'none');
	console.log('  level test', t.status === 0 ? 'ok' : 'BAD\n' + t.stdout, '| rules', r.bad.length ? 'BAD\n    ' + r.bad.join('\n    ') : 'ok');
}
const fileOf = (name, seed) => fileURLToPath(new URL(`${name}_${seed}.rdl`, OUT));
async function build(name, seed) {
	const { make } = await import('./dress.mjs'), cfg = await ready(name), file = fileOf(name, seed);
	console.log(name, seed, make(seed, cfg, file).notes.join(', '));
	return file;
}
// A level's settings, with the parts the ones before it used (made first if they haven't been).
async function ready(name) {
	const cfg = cfgs[name]; if (!cfg) throw new Error(`no ${name} in cfg.mjs`);
	if (!cfg.after) return cfg;
	const json = fileOf(cfg.after, cfgs[cfg.after].seed).replace(/rdl$/, 'json');
	if (!fs.existsSync(json)) await build(cfg.after, cfgs[cfg.after].seed);
	return { ...cfg, used: JSON.parse(fs.readFileSync(json, 'utf8')).used };
}

if (cmd === 'search' && process.send) { // one shard
	const { assemble } = await import('./grow.mjs'), cfg = await ready(which), [from, to] = rest.map(Number);
	for (let seed = from; seed <= to; seed++) { const r = assemble(seed, cfg); if (!r.fail) process.send({ seed, score: Math.round(r.score), ...r.info }); }
	process.disconnect();
} else if (cmd === 'search') {
	await ready(which);
	const n = Math.ceil((+rest[0] || 600) / SHARDS), found = [];
	await Promise.all([...Array(SHARDS).keys()].map(i => new Promise(done => fork(me, ['search', which, i * n + 1, (i + 1) * n]).on('message', r => found.push(r)).on('exit', done))));
	console.log(found.length, 'levels from', n * SHARDS, 'seeds'); found.sort((a, b) => b.score - a.score).slice(0, 10).forEach(r => console.log(JSON.stringify(r)));
} else if (cmd === 'make') for (const s of rest) try { test(await build(which, +s)); } catch (e) { console.log(which, s, 'FAILED', e.message); }
else if (cmd === 'all') for (const c in cfgs) test(await build(c, cfgs[c].seed));
else if (cmd === 'check') [which, ...rest].forEach(test);
else console.log(fs.readFileSync(me, 'utf8').split('\n').filter(l => l.startsWith('//')).join('\n'));
