// Run with: node test/forms.test.mjs
// The editor's gameplay forms (public/src/edit/forms.js), without a browser:
// what put() makes of a field's change, and that every form shows every
// shipped level and the campaign without changing or losing a thing (each
// field offers what's there now).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { opened, stringify, portalsBySide } from '../public/src/level.js';
import { openCampaign, withLevelVariables, stringifyCampaign } from '../public/src/campaign.js';
import { compileLevel } from '../public/src/compile.js';
import { Draft, newLevel, extrude, addEntity, check } from '../public/src/edit/ops.js';
import { Forms, put, lift, get } from '../public/src/edit/forms.js';

const DIR = new URL('../public/assets/missions/undermine/', import.meta.url);
const read = f => JSON.parse(fs.readFileSync(new URL(f, DIR), 'utf8'));
const gd = JSON.parse(fs.readFileSync(new URL('../public/assets/gamedata.json', import.meta.url), 'utf8'));

// ---- changes: by path, in copies, with what's emptied gone, and undone in one history.
const level = newLevel('Forms'), doc = read('campaign.json'), d = new Draft(level, doc), first = Number(Object.keys(level.segments)[0]);
const next = extrude(d, [first, 4], 20), thing = addEntity(d, { object: { id: 'gate_switch' } }, [0, 0, 0], first);
d.commit('set up');
const wasLevel = stringify(level), wasDoc = stringifyCampaign(doc);
assert.deepEqual(JSON.parse(wasDoc), { ...doc }, 'the campaign\'s text reads back the same');
d.dirty = d.campaignDirty = false;

put(d, `entities|${thing}|on|hit|0|0`, { do: 'set', var: 'reactor_down', value: true });
put(d, `entities|${thing}|on|hit|0|1`, { do: 'message', id: 'research_loss' });
assert.equal(get(d, `entities|${thing}|on|hit`)[0].length, 2);
lift(d, `entities|${thing}|on|hit|0|1`);
assert.deepEqual(level.entities[thing].on.hit[0].map(a => a.do), ['message', 'set']);
d.commit('handlers');
assert.ok(d.dirty && !d.campaignDirty);
put(d, `entities|${thing}|on|hit|0|1`, undefined);
put(d, `entities|${thing}|on|hit|0|0`, undefined);
assert.ok(!('on' in level.entities[thing]), 'the last action gone, so is the handler, and the slot');
d.commit('none');

// (Both segments picked: the whole hazard goes to the other too.)
put(d, `segments|${first}|hazard`, { type: 'heat', rate: 10 });
put(d, `segments|${first}|hazard|rate`, 25, [first, next]);
assert.deepEqual(level.segments[next].hazard, { type: 'heat', rate: 25 });
put(d, `sides|${first}/4|checkpoint`, true);
put(d, `sides|${first}/4|checkpoint`, undefined);
assert.ok(!(`${first}/4` in level.sides), 'a side with nothing left has no record');
d.commit('hazard');
put(d, 'c:variables|alarm', { scope: 'shared', type: 'boolean' });
put(d, 'c:|channels', ['public', 'security', 'pirates']);
put(d, 'c:robots|7', {});
d.commit('campaign');
assert.ok(d.campaignDirty && doc.variables.alarm && doc.robots[7] && doc.channels.length === 3);
while (d.done.length > 1) d.undo();
assert.equal(stringify(level), wasLevel, 'undone: the level');
assert.equal(stringifyCampaign(doc), wasDoc, 'and the campaign');

// What an action names in the level is checked.
const campaign = openCampaign(doc, 'undermine');
put(d, `entities|${thing}|on|hit|0|0`, { do: 'mark', object: 9999 });
assert.ok(check(level, compileLevel(level), campaign).some(p => /no entity 9999/.test(p.text)));
d.cancel();

// ---- a timer's handlers: offered only what they can do (gameplay.js checkExpired).
{
	const level = { ...newLevel('Timers'), variables: { own: { type: 'timer' } } }, ids = ['all', 'each'];
	const doc = { format: 'undermine-campaign', variables: { all: { scope: 'shared', type: 'timer' }, each: { scope: 'personal', type: 'timer' }, n: { scope: 'personal', type: 'number' } } };
	const campaign = withLevelVariables(openCampaign(doc, 'timers'), level.variables);
	const f = new Forms({ level, doc, campaign, gd, levels: [], weapons: [], texture: '', open: new Set(['variables', 'variables|own', 'c:variables', ...ids.map(id => `c:variables|${id}`)]), find: '', here: 0 });
	const does = (html, at) => { const s = html.split(`data-at="${at}|expired|0|0"`)[1].split('</select>')[0]; return ['set', 'start timer', 'remove object', 'give item', 'add to', 'end the game'].filter(x => s.includes(`>${x}</option>`)).join(); };
	assert.equal(does(f.ownThings(), 'variables|own'), 'set,start timer,remove object,add to');
	assert.equal(does(f.tables(), 'c:variables|all'), 'set,start timer,add to');
	assert.equal(does(f.tables(), 'c:variables|each'), 'set,start timer,give item,add to,end the game');
	// An action can name anything in play: not a start or a light, which are places.
	const d = new Draft(level, null), id = {};
	for (const [what, e] of Object.entries({ robot: { robot: { id: 3 } }, reactor: { reactor: {} }, hostage: { hostage: { size: 5 } }, powerup: { powerup: { id: 2 } }, light: { light: {} } })) id[what] = addEntity(d, e, [0, 0, 0], Number(Object.keys(level.segments)[0]));
	const start = Number(Object.entries(level.entities).find(([, e]) => e.start)[0]);
	d.set('variables', 'own', { type: 'timer', expired: [[{ do: 'remove', object: id.reactor }]] });
	const named = new Forms({ ...f, level }).ownThings().split('data-at="variables|own|expired|0|0|object"')[1].split('</select>')[0];
	for (const [what, n] of Object.entries({ ...id, start })) assert.equal(named.includes(`value="${n}"`), !['light', 'start'].includes(what), what);
	const told = n => { d.set('variables', 'own', { type: 'timer', expired: [[{ do: 'remove', object: n }]] }); return check(level, compileLevel(level), campaign).some(p => /is a place/.test(p.text)); };
	assert.ok(told(start) && told(id.light) && !told(id.reactor) && !told(id.robot));
}

// ---- every form of every level of ours.
let forms = 0;
const lost = html => { const m = /[^>]*\(not found\)/.exec(html); assert.ok(!m, `lost: ${m?.[0]}`); return html; };
for (const file of fs.readdirSync(DIR).filter(f => f.endsWith('.level.json'))) {
	const L = opened(read(file)), c = withLevelVariables(campaign, L.variables), at = portalsBySide(L), before = stringify(L);
	const open = new Set(['down', 'placed', 'ship', 'names', 'variables', ...Object.keys(L.variables).map(v => `variables|${v}`)]);
	for (const [t, r] of Object.entries(doc)) if (typeof r === 'object' && !Array.isArray(r)) { open.add(`c:${t}`); for (const id of Object.keys(r)) open.add(`c:${t}|${id}`); }
	const f = new Forms({ level: L, doc, campaign: c, gd, levels: ['undermine/demo01', 'undermine/demo02'], weapons: [[0, 'laser']], texture: 'rock001', open, find: '', here: 9 });
	const all = [f.ownThings()];
	// (A campaign's message may name a thing of another level: demo01's.)
	if (file === 'demo01.level.json') all.push(f.tables()); else assert.ok(f.tables().length > 1000);
	for (const [id, e] of Object.entries(L.entities)) all.push(f.entity(id, e));
	for (const [id, S] of Object.entries(L.segments)) { all.push(f.segment(id, S)); for (let k = 0; k < 6; k++) { const p = at.get(`${id}/${k}`); all.push(f.side(`${id}/${k}`, p, L.portals[p])); } }
	all.forEach(lost);
	assert.ok(!all.some(h => /undefined|\[object/.test(h)), `${file}: a form with nothing to say: ${all.find(h => /undefined|\[object/.test(h))?.match(/.{60}(undefined|\[object).{60}/s)?.[0]}`);
	assert.equal(stringify(L), before);
	forms += all.length;
}
console.log(`forms: ok (${forms} shown)`);
