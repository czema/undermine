// Messages between a page (net/online.js) and the server (server/main.js),
// as JSON text.
//
// The page sends:
//   { join: level }        first: a ship in the room for that level
//   { c: [command, ...] }  its commands (packCommand), 60 a second
// The server sends:
//   { welcome: { id, tick, you, q } }  the ship: its id, where it is
//                                      (packOwn) and the way it faces
//   { full: true } or { error }        no ship (then it closes)
//   { s, ack, you, ships }             30 a second: the room at server tick
//       s. ack: the page's last command the ship has flown; you: the ship
//       then (packOwn); ships: the others (packOther).
// The page's own ship goes in full, so the page flies on from exactly where
// the server has it (Online.receive); the others are rounded.

// A command: [seq, view, qx, qy, qz, qw, tx, ty, tz, boost]. seq counts the
// page's commands from 1; view is the server tick it was drawing the other
// ships at (for lag compensation, to come).
export const packCommand = c => [c.seq, c.view, ...c.q, ...c.thrust, c.boost ? 1 : 0];

// The command packed in `a`, or null if it isn't one. The orientation must
// be close to a unit quaternion (it's made exactly one), and the thrust at
// most 1 long.
export function readCommand(a) {
	if (!Array.isArray(a) || a.length !== 10 || !a.every(Number.isFinite)) return null;
	const q = a.slice(2, 6), thrust = a.slice(6, 9);
	const ql = Math.hypot(...q), tl = Math.hypot(...thrust);
	if (!(ql > 0.5 && ql < 2)) return null;
	if (Math.abs(ql - 1) > 1e-6) for (let i = 0; i < 4; i++) q[i] /= ql;
	if (tl > 1 + 1e-9) for (let i = 0; i < 3; i++) thrust[i] /= tl;
	return { seq: a[0], view: a[1], q, thrust, boost: a[9] === 1 };
}

// The page's own ship: [x, y, z, vx, vy, vz, segment, flown, energy].
export const packOwn = s => [...s.position.toArray(), ...s.velocity.toArray(), s.segment, s.flown, s.energy];
export function placeOwn(s, a) {
	s.position.fromArray(a);
	s.velocity.fromArray(a, 3);
	s.segment = a[6]; s.flown = a[7]; s.energy = a[8];
}

// Another ship: [id, x, y, z, qx, qy, qz, qw], to a hundredth of a unit
// and a ten-thousandth.
const round = k => x => Math.round(x * k) / k;
export const packOther = (id, s) => [id, ...s.position.toArray().map(round(100)), ...s.quaternion.toArray().map(round(1e4))];
