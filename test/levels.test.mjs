// Run with: node test/levels.test.mjs
// Every shipped level opens (an old file brought up to date), compiles, and
// its handlers and conditions check out against its mission's campaign.
import { readFileSync, readdirSync } from 'node:fs';
import { opened, stringify } from '../public/src/level.js';
import { compileLevel } from '../public/src/compile.js';
import { checkHandlers, checkConds } from '../public/src/gameplay.js';
import { openCampaign, withRegionVariables } from '../public/src/campaign.js';

const base = new URL('../public/assets/missions', import.meta.url).pathname.replace(/^\/(?=\w:)/, '');
const missions = ['descent', 'chet', 'minerva', 'undermine'];
let levels = 0, vars = 0, sides = 0, held = 0, timed = 0, access = 0, exits = 0, warned = 0;
// The mission's own campaign where one exists, else the implicit classic one.
const campFor = m => {
	let json = null;
	try { json = JSON.parse(readFileSync(`${base}/${m}/campaign.json`, 'utf8')); } catch {}
	return openCampaign(json, m);
};
for (const m of missions) {
	const camp = campFor(m);
	for (const w of camp.warnings) { console.log(`  ${m} campaign: ${w}`); warned++; }
	for (const f of readdirSync(`${base}/${m}`).filter(f => f.endsWith('.level.json'))) {
		const doc = opened(JSON.parse(readFileSync(`${base}/${m}/${f}`, 'utf8')));
		if (doc.version !== 2) throw new Error(`${m}/${f}: still v${doc.version}`);
		if (doc.events) throw new Error(`${m}/${f}: events survived`);
		levels++;
		vars += Object.keys(doc.variables).length;
		sides += Object.keys(doc.sides).length;
		// Validate every handler and condition against the campaign + level vars.
		const mergeWarnings = [];
		const c = withRegionVariables(camp, doc.variables, mergeWarnings);
		const complain = w => { console.log(`  ${m}/${f}: ${w}`); warned++; };
		mergeWarnings.forEach(complain);
		for (const [at, s] of Object.entries(doc.sides)) {
			for (const slot of ['crossed', 'hit']) if (s[slot]) checkHandlers(s[slot], c, `side ${at} ${slot}`).forEach(complain);
			if (s.exit) exits++;
		}
		for (const p of Object.values(doc.portals)) {
			const b = p.barrier;
			if (!b) continue;
			if (b.hold) { held++; if (b.hold.some(x => x.timer)) timed++; checkConds(b.hold, c, 'shared', `portal hold`).forEach(complain); }
			if (b.access) { access++; checkConds(b.access, c, 'interaction', `portal access`).forEach(complain); }
			if (b.shownWhen) checkConds(b.shownWhen, c, 'shared', `portal shownWhen`).forEach(complain);
			if (b.a?.locked || b.b?.locked || b.a?.keys || b.b?.keys) throw new Error(`${m}/${f}: per-end lock survived`);
		}
		for (const s of Object.values(doc.segments)) if (s.active && s.active !== true) checkConds(s.active, c, 'shared', 'matcen').forEach(complain);
		const r = Object.values(doc.entities).find(e => e.reactor);
		if (r?.on?.destroyed) checkHandlers(r.on.destroyed, c, 'reactor destroyed').forEach(complain);
		if (doc.settings.onReactorDown) checkHandlers(doc.settings.onReactorDown, c, 'onReactorDown').forEach(complain);
		// It must compile and round-trip.
		const level = compileLevel(doc);
		const bad = level.warnings.filter(w => !/don't meet|unreachable/.test(w));
		if (bad.length) console.log(`  ${m}/${f}: compile: ${bad.join('; ')}`);
		const again = JSON.parse(stringify(doc));
		if (again.version !== 2 || Object.keys(again.sides).length !== Object.keys(doc.sides).length) throw new Error(`${m}/${f}: bad round-trip`);
	}
}
console.log(`${levels} levels: ${vars} variables, ${sides} scripted sides (${exits} exits), ${held} held doors (${timed} timed), ${access} key doors, ${warned} validation warnings`);
process.exit(warned ? 1 : 0);
