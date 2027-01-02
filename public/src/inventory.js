// The unified inventory (docs/Gameplay-Architecture.md §4): one entry per
// type holds a quantity; weapons, ammunition, keys, tools, upgrades and
// cargo share the same slots. Possession confers the type's mode at once
// (recompute); pickups are all-or-none against the type maximum and the slot
// limit; death applies one disposition per type; spew and voluntary drops
// come out in the largest pickup denominations that fit.
//
// Pure JS: no DOM, no three.js.

// Default cloak and invulnerability duration (seconds): a pickup may give its own.
export const POWER_TIME = 30;
// Vulcan rounds: the cannon's pickup carries this many; the type's maximum.
export const VULCAN_PICKUP = 1000, VULCAN_MAX = 10000;

// Built-in inventory types, by stable id. mode is what possession confers:
//   { weapon: 'primary'|'secondary', slot }   fires from that weapons.js slot
//   { ammo: true }       rounds another weapon consumes (no weapon itself)
//   { quad: true }       the laser fires from four guns
//   { key: 'blue' }      opens doors whose access asks for it
//   { afterburner: true }  boost works
//   { tractor: true }    the tractor beam works (rear view)
//   { maxShields: n } / { maxEnergy: n } / { maxSpeed: n }   capacity and
//       speed upgrades: n per unit held, summed; capacities don't refill
//   { resist: 'heat' }   suppresses that typed environmental damage entirely
// disposition on the owner's death: 'spew' (eject as pickups), 'destroy', 'retain'.
export const TYPES = {
	laser: { name: 'LASER', max: 4, mode: { weapon: 'primary', slot: 0 }, disposition: 'spew' },
	vulcan: { name: 'VULCAN CANNON', max: 1, mode: { weapon: 'primary', slot: 1 }, disposition: 'spew' },
	spreadfire: { name: 'SPREADFIRE CANNON', max: 1, mode: { weapon: 'primary', slot: 2 }, disposition: 'spew' },
	plasma: { name: 'PLASMA CANNON', max: 1, mode: { weapon: 'primary', slot: 3 }, disposition: 'spew' },
	fusion: { name: 'FUSION CANNON', max: 1, mode: { weapon: 'primary', slot: 4 }, disposition: 'spew' },
	quad: { name: 'QUAD LASERS', max: 1, mode: { quad: true }, disposition: 'spew' },
	vulcan_ammo: { name: 'VULCAN AMMO', max: VULCAN_MAX, mode: { ammo: true }, disposition: 'spew' },
	concussion: { name: 'CONCUSSION MISSILE', max: 20, mode: { weapon: 'secondary', slot: 0 }, disposition: 'spew' },
	homing: { name: 'HOMING MISSILE', max: 10, mode: { weapon: 'secondary', slot: 1 }, disposition: 'spew' },
	proximity: { name: 'PROXIMITY BOMB', max: 10, mode: { weapon: 'secondary', slot: 2 }, disposition: 'spew' },
	smart: { name: 'SMART MISSILE', max: 5, mode: { weapon: 'secondary', slot: 3 }, disposition: 'spew' },
	mega: { name: 'MEGA MISSILE', max: 5, mode: { weapon: 'secondary', slot: 4 }, disposition: 'spew' },
	key_blue: { name: 'BLUE KEY', max: 1, mode: { key: 'blue' }, disposition: 'spew' },
	key_red: { name: 'RED KEY', max: 1, mode: { key: 'red' }, disposition: 'spew' },
	key_gold: { name: 'GOLD KEY', max: 1, mode: { key: 'gold' }, disposition: 'spew' },
	afterburner: { name: 'AFTERBURNER', max: 1, mode: { afterburner: true }, disposition: 'retain' },
	tractor: { name: 'TRACTOR BEAM', max: 1, mode: { tractor: true }, disposition: 'retain' },
};

// The weapons.js slots' types, in PRIMARIES and SECONDARIES order.
export const PRIMARY_TYPES = ['laser', 'vulcan', 'spreadfire', 'plasma', 'fusion'];
export const SECONDARY_TYPES = ['concussion', 'homing', 'proximity', 'smart', 'mega'];
export const KEY_TYPES = { blue: 'key_blue', red: 'key_red', gold: 'key_gold' };

// Built-in physical pickups, by gamedata.json powerup id. Each grants one
// inventory type and quantity, adjusts a resource, or starts a timed effect;
// its sprite still comes from gamedata's powerups table. `ammo: true` on the
// vulcan cannon: the rounds in it ride along, topped up as far as they fit.
export const PICKUPS = {
	0: { resource: 'shields', amount: 30 }, // the original's extra life
	1: { resource: 'energy', amount: 15 },
	2: { resource: 'shields', amount: 15 },
	3: { grants: 'laser', quantity: 1, label: 'LASER BOOSTED' },
	4: { grants: 'key_blue', quantity: 1 },
	5: { grants: 'key_red', quantity: 1 },
	6: { grants: 'key_gold', quantity: 1 },
	10: { grants: 'concussion', quantity: 1 },
	11: { grants: 'concussion', quantity: 4, label: '4 CONCUSSION MISSILES' },
	12: { grants: 'quad', quantity: 1 },
	13: { grants: 'vulcan', quantity: 1, ammo: true },
	14: { grants: 'spreadfire', quantity: 1 },
	15: { grants: 'plasma', quantity: 1 },
	16: { grants: 'fusion', quantity: 1 },
	17: { grants: 'proximity', quantity: 4, label: '4 PROXIMITY BOMBS' },
	18: { grants: 'homing', quantity: 1 },
	19: { grants: 'homing', quantity: 4, label: '4 HOMING MISSILES' },
	20: { grants: 'smart', quantity: 1 },
	21: { grants: 'mega', quantity: 1 },
	22: { grants: 'vulcan_ammo', quantity: VULCAN_PICKUP, label: 'VULCAN AMMO' },
	23: { effect: 'cloak', seconds: POWER_TIME, label: 'CLOAKING DEVICE' },
	25: { effect: 'invulnerable', seconds: POWER_TIME, label: 'INVULNERABILITY' },
};

// The ship's base capacities and handling, before upgrades (campaign ship
// settings override the capacities).
export const BASE = { maxEnergy: 200, maxShields: 200, capacity: 32 };

// ---- helpers over a ship with { inventory: Map, caps } (player.js)

export const invCount = (ship, type) => ship.inventory.get(type) ?? 0;

// The type's definition: the campaign's (which may add or override), or the built-in.
export const typeDef = (campaign, type) => campaign?.inventory?.[type] ?? TYPES[type] ?? null;

// Grant all or none: the whole quantity fits under the type maximum and
// there's a slot if a new entry is needed. True if taken.
export function grant(ship, type, count, campaign = null) {
	const def = typeDef(campaign, type);
	if (!def || !(count > 0)) return false;
	const have = invCount(ship, type);
	if (have + count > (def.max ?? Infinity)) return false;
	if (have === 0 && ship.inventory.size >= (campaign?.ship?.capacity ?? BASE.capacity)) return false;
	ship.inventory.set(type, have + count);
	recompute(ship, campaign);
	return true;
}

// Take all or none; a zero entry frees its slot. True if taken.
export function take(ship, type, count, campaign = null) {
	const have = invCount(ship, type);
	if (!(count > 0) || have < count) return false;
	if (have === count) ship.inventory.delete(type); else ship.inventory.set(type, have - count);
	recompute(ship, campaign);
	return true;
}

// Ammo riding a pickup (the vulcan cannon's rounds): topped up as far as it
// fits, never blocking the pickup itself.
export function topUpAmmo(ship, type, count, campaign = null) {
	const def = typeDef(campaign, type);
	if (!def) return;
	const have = invCount(ship, type);
	if (have === 0 && ship.inventory.size >= (campaign?.ship?.capacity ?? BASE.capacity)) return;
	const add = Math.min(count, (def.max ?? Infinity) - have);
	if (add > 0) { ship.inventory.set(type, have + add); recompute(ship, campaign); }
}

// What possession confers, summed over the inventory: ship.caps. Raising a
// capacity doesn't refill it; lowering one clamps the resource and discards
// the excess (no pickups spawned).
export function recompute(ship, campaign = null) {
	const caps = {
		maxEnergy: campaign?.ship?.maxEnergy ?? BASE.maxEnergy,
		maxShields: campaign?.ship?.maxShields ?? BASE.maxShields,
		maxSpeed: 0, afterburner: false, tractor: false, quad: false, resist: new Set(),
	};
	for (const [type, n] of ship.inventory) {
		const m = typeDef(campaign, type)?.mode;
		if (!m) continue;
		if (m.maxEnergy) caps.maxEnergy += m.maxEnergy * n;
		if (m.maxShields) caps.maxShields += m.maxShields * n;
		if (m.maxSpeed) caps.maxSpeed += m.maxSpeed * n;
		if (m.afterburner) caps.afterburner = true;
		if (m.tractor) caps.tractor = true;
		if (m.quad) caps.quad = true;
		if (m.resist) caps.resist.add(m.resist);
	}
	ship.caps = caps;
	ship.energy = Math.min(ship.energy, caps.maxEnergy);
	ship.shields = Math.min(ship.shields, caps.maxShields);
}

// ---- denominations. Pickup definitions granting a type, largest first:
// what spew and drops come out as.
export function denominations(campaign, type) {
	const out = [];
	const all = { ...PICKUPS, ...campaign?.pickups };
	for (const [id, p] of Object.entries(all)) if (p.grants === type && p.quantity > 0) out.push({ id: isNaN(id) ? id : Number(id), quantity: p.quantity });
	return out.sort((a, b) => b.quantity - a.quantity);
}

// `count` of a type as pickups: as many of the largest denomination as fit,
// then on down; the unrepresentable remainder is discarded, never rounded up.
export function represent(campaign, type, count) {
	const out = [];
	for (const d of denominations(campaign, type)) for (; count >= d.quantity; count -= d.quantity) out.push(d.id);
	return out;
}

// The ship destroyed: one disposition per type. Returns { spew: [pickup ids],
// retained: Map(type -> count) }. The caller spawns the spew and carries the
// retained types to the replacement ship. Lasers spew one fewer than held: the
// first is the ship's own (a new one has it too, so a wreck would be worth a level).
export function onDeath(ship, campaign = null) {
	const spew = [], retained = new Map();
	for (const [type, n] of ship.inventory) {
		const d = typeDef(campaign, type)?.disposition ?? 'spew';
		if (d === 'retain') retained.set(type, n);
		else if (d === 'spew') spew.push(...represent(campaign, type, type === 'laser' ? n - 1 : n));
	}
	return { spew, retained };
}

// A new ship's inventory: the configured quantities (respawn or initial),
// merged with what was retained by taking the greater per type, respecting
// maxima and the slot limit.
export function loadout(ship, configured, retained, campaign = null) {
	ship.inventory = new Map();
	const want = new Map(Object.entries(configured ?? {}));
	for (const [type, n] of retained ?? []) want.set(type, Math.max(want.get(type) ?? 0, n));
	for (const [type, n] of want) {
		const def = typeDef(campaign, type);
		if (!def || !(n > 0)) continue;
		if (ship.inventory.size >= (campaign?.ship?.capacity ?? BASE.capacity)) break;
		ship.inventory.set(type, Math.min(n, def.max ?? Infinity));
	}
	recompute(ship, campaign);
}

// A voluntary drop (one click): the smallest denomination the ship can
// afford, taken out. Returns { id, quantity } to spawn, or null.
export function drop(ship, type, campaign = null) {
	const have = invCount(ship, type);
	const afford = denominations(campaign, type).reverse().find(d => d.quantity <= have);
	if (!afford || !take(ship, type, afford.quantity, campaign)) return null;
	return afford;
}
