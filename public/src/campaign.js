// A campaign: the gameplay definitions a mission's levels are played under
// (docs/Gameplay-Architecture.md §1). Kept in the mission's folder as
// campaign.json and read like level data, in the browser or on a server. A
// level played without one (a fresh editor level) gets the implicit campaign:
// the classic ship and no declared variables.
//
// Pure JS: no DOM, no three.js.
import { readAsset } from './data.js';
import { TYPES, PICKUPS, BASE, POWER_TIME } from './inventory.js';
import { checkConds, checkHandlers, checkExpired } from './gameplay.js';

export const FORMAT = 'undermine-campaign', VERSION = 1;

// The classic loadout: what a fresh ship had before campaigns.
export const CLASSIC_INVENTORY = { laser: 1, concussion: 6, afterburner: 1 };

// Ship settings a campaign leaves out.
const SHIP_DEFAULTS = {
	maxEnergy: BASE.maxEnergy, maxShields: BASE.maxShields,
	initialEnergy: 100, initialShields: 100,
	respawnEnergy: 100, respawnShields: 100,
	capacity: BASE.capacity,
};

const VAR_TYPES = ['boolean', 'number', 'enum', 'timer'];
const VAR_INITIAL = { boolean: false, number: 0, timer: 0 };

// The file's text from `doc`: a record a line, as a level's (level.js stringify).
const TABLES = ['variables', 'materials', 'inventory', 'pickups', 'objects', 'messages', 'endings', 'robots', 'levels'];
export function stringifyCampaign(doc) {
	const line = JSON.stringify, table = t => `{\n${Object.entries(t).map(([id, r]) => `${line(id)}: ${line(r)}`).join(',\n')}\n}`;
	return `{\n${Object.entries({ format: FORMAT, version: VERSION, ...doc }).map(([k, v]) => `${line(k)}: ${TABLES.includes(k) ? table(v) : line(v)}`).join(',\n')}\n}\n`;
}

// `doc`: parsed campaign.json, or null for the implicit campaign. Returns
// the campaign with every table present and merged over the built-ins,
// plus `warnings` from validation.
export function openCampaign(doc, id = 'implicit') {
	const warnings = [];
	if (doc && doc.format !== FORMAT) { warnings.push('not a campaign file; using the implicit campaign'); doc = null; }
	doc ??= {};
	if (doc.regions) { doc.levels = doc.regions; delete doc.regions; } // (its name until 2027-01-02)
	const c = {
		id, name: doc.name ?? id,
		start: doc.start ?? null, // the start level (null: the mission's first)
		levels: doc.levels ?? {}, // level name -> { next, secret }: where its exit (and secret exit) leads; next null ends the campaign
		ship: { ...SHIP_DEFAULTS, ...doc.ship },
		variables: {}, damageTypes: doc.damageTypes ?? [],
		materials: doc.materials ?? {}, // texture name -> { type, impulse, damage? (gamedata's if absent) }
		inventory: { ...TYPES, ...doc.inventory },
		pickups: { ...PICKUPS, ...doc.pickups },
		objects: doc.objects ?? {}, // placeable object types: { sprite: { vclip | texture }, radius, solid, towable, pickup: { type, quantity }, mode: 'terminal' | 'save', channels, hp }
		channels: doc.channels ?? [],
		messages: doc.messages ?? {},
		endings: { escaped: { title: 'MISSION COMPLETE', text: 'You made it out of the mine.' }, ...doc.endings },
		robots: doc.robots ?? {}, // robot id -> { targetWhen: [conds], towable }
		warnings,
	};
	c.ship.initial ??= { ...CLASSIC_INVENTORY };
	c.ship.respawn ??= { ...CLASSIC_INVENTORY };
	// Variables, with their defaults filled in and initial values checked.
	for (const [vid, v] of Object.entries(doc.variables ?? {})) c.variables[vid] = normalizeVariable(vid, v, warnings);
	warnings.push(...checkCampaign(c));
	return c;
}

function normalizeVariable(vid, v, warnings) {
	const type = VAR_TYPES.includes(v.type) ? v.type : (warnings.push(`variable ${vid}: no type ${v.type}; boolean`), 'boolean');
	const d = { name: v.name ?? vid, description: v.description ?? '', scope: v.scope === 'personal' ? 'personal' : 'shared', type, initial: v.initial ?? (type === 'enum' ? v.values?.[0] : VAR_INITIAL[type]) };
	if (type === 'number') { d.min = v.min; d.max = v.max; if (typeof d.initial !== 'number' || d.initial < (d.min ?? -Infinity) || d.initial > (d.max ?? Infinity)) { warnings.push(`variable ${vid}: bad initial ${d.initial}`); d.initial = Math.min(d.max ?? 0, Math.max(d.min ?? 0, 0)); } }
	if (type === 'enum') { d.values = v.values ?? []; if (!d.values.length) warnings.push(`variable ${vid}: an enum needs values`); if (!d.values.includes(d.initial)) { warnings.push(`variable ${vid}: initial ${d.initial} isn't a value`); d.initial = d.values[0]; } }
	if (type === 'timer' && typeof d.initial !== 'number') { warnings.push(`variable ${vid}: a timer starts from a duration`); d.initial = 0; }
	if (v.expired) { if (type === 'timer') d.expired = v.expired; else warnings.push(`variable ${vid}: only a timer runs out`); } // (handlers: gameplay.js)
	if (type === 'boolean' && typeof d.initial !== 'boolean') { warnings.push(`variable ${vid}: bad initial`); d.initial = false; }
	return d;
}

// The campaign as a level sees it: the level's own declared variables
// (level.js `variables`, always shared) joined onto the dictionary. A
// campaign id redeclared is a warning, and the campaign's stays.
export function withLevelVariables(campaign, vars, warnings = []) {
	if (!vars || !Object.keys(vars).length) return campaign;
	const variables = { ...campaign.variables };
	for (const [vid, v] of Object.entries(vars)) {
		if (campaign.variables[vid]) { warnings.push(`variable ${vid}: the campaign has one of that name, the level's is ignored`); continue; }
		variables[vid] = normalizeVariable(vid, { ...v, scope: 'shared' }, warnings);
	}
	const c = { ...campaign, variables };
	for (const [vid, v] of Object.entries(variables)) if (v.expired && !campaign.variables[vid]) warnings.push(...checkExpired(v, c, `timer ${vid}`, false));
	return c;
}

// Validation past the variable dictionary: references between the tables.
function checkCampaign(c) {
	const out = [];
	for (const [id, v] of Object.entries(c.variables)) if (v.expired) out.push(...checkExpired(v, c, `timer ${id}`, true));
	for (const [id, m] of Object.entries(c.materials)) {
		if (m.type && !c.damageTypes.includes(m.type)) out.push(`material ${id}: damage type ${m.type} isn't declared`);
	}
	for (const [id, t] of Object.entries(c.inventory)) {
		if (t.mode?.resist && !c.damageTypes.includes(t.mode.resist)) out.push(`inventory ${id}: resists undeclared ${t.mode.resist}`);
		if (t.disposition && !['spew', 'destroy', 'retain'].includes(t.disposition)) out.push(`inventory ${id}: no disposition ${t.disposition}`);
	}
	for (const [id, p] of Object.entries(c.pickups)) {
		if (p.grants && !c.inventory[p.grants]) out.push(`pickup ${id}: grants unknown type ${p.grants}`);
		if (p.effect && !['cloak', 'invulnerable'].includes(p.effect)) out.push(`pickup ${id}: no effect ${p.effect}`);
		if (p.resource && !['energy', 'shields'].includes(p.resource)) out.push(`pickup ${id}: no resource ${p.resource}`);
	}
	for (const [id, o] of Object.entries(c.objects)) {
		if (o.pickup && !c.inventory[o.pickup.type]) out.push(`object ${id}: picks up as unknown type ${o.pickup.type}`);
		if (o.mode && !['terminal', 'save'].includes(o.mode)) out.push(`object ${id}: no mode ${o.mode}`);
		for (const ch of o.channels ?? []) if (!c.channels.includes(ch)) out.push(`object ${id}: no channel ${ch}`);
	}
	for (const [id, m] of Object.entries(c.messages)) {
		if (m.ship) { if (m.channel || m.options) out.push(`message ${id}: a ship message has no channel or options`); continue; }
		if (!c.channels.includes(m.channel)) out.push(`message ${id}: no channel ${m.channel}`); // (terminal messages take exactly one channel)
		out.push(...checkConds(m.when, c, 'interaction', `message ${id}`)); // (an omitted condition means always available: no warning)
		(m.options ?? []).forEach((o, i) => {
			if (!o.label) out.push(`message ${id}: option ${i} needs a label`);
			out.push(...checkHandlers(o.selected, c, `message ${id} option ${i}`));
		});
	}
	for (const [vid, inits] of [['initial', c.ship.initial], ['respawn', c.ship.respawn]]) {
		for (const type of Object.keys(inits)) if (!c.inventory[type]) out.push(`ship ${vid}: unknown type ${type}`);
	}
	for (const [id, r] of Object.entries(c.robots)) out.push(...checkConds(r.targetWhen, c, 'interaction', `robot ${id}`));
	return out;
}

// Mission `id`'s campaign (missions/<id>/campaign.json), read once; the
// implicit campaign if there's no file.
const campaigns = new Map();
export function campaignData(id) {
	if (!campaigns.has(id)) {
		campaigns.set(id, readAsset(`missions/${id}/campaign.json`, 'json').then(doc => openCampaign(doc, id))
			.catch(err => { console.warn(`missions/${id}/campaign.json: ${err.message}`); return openCampaign(null, id); }));
	}
	return campaigns.get(id);
}
// The campaign of the mission level `name` belongs to.
export const campaignOf = name => campaignData(name.split('/')[0]);
// The campaign from now on, whatever its file says (tests; null: the file's again).
export function setCampaignData(id, campaign) {
	if (campaign) campaigns.set(id, Promise.resolve(campaign)); else campaigns.delete(id);
}

// A pickup definition by id (campaign pickups are merged over the built-ins).
export const pickupDef = (c, id) => c.pickups[id] ?? null;

// Effect durations may come from the pickup; the default is the classic 30 s.
export const effectSeconds = p => p.seconds > 0 ? p.seconds : POWER_TIME;
