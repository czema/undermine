// A running level, stepped in fixed ticks. For now it holds just ships, each
// flown by its pilot's commands; the rest of the game comes later. The
// server runs one for each level being played (server/main.js).
import { Player } from './player.js';
import { gameData, levelData, playableLevel } from './data.js';
import { levelCollision } from './collision.js';

export const TICK = 1 / 60;
export const MAX_SHIPS = 4;
// A ship flies one of its pilot's commands each tick, catching up with up to
// BURST more after a late bunch, so never more than one a tick on average:
// a pilot can't speed a ship up. At most MAX_QUEUE wait; past that the
// oldest are dropped (a page whose clock runs fast).
const BURST = 6, MAX_QUEUE = 8;

export class Room {
	// The room for level `name` (assets/levels/<name>.rdl).
	static async open(name) {
		const data = await levelData(name);
		if (!data) throw new Error(`no level ${name}`);
		return new Room(name, await gameData(), await playableLevel(data));
	}

	constructor(name, gd, level) {
		Object.assign(this, { name, gd, level });
		this.world = levelCollision(level);
		// Doors don't stop ships until the room runs them; pages
		// online do the same (Doors.openAll).
		for (const d of level.doors) for (const t of d.tris) this.world.setEnabled(t, false);
		this.tick = 0;
		// id -> { id, ship, start: its index in the level's starts, commands:
		// waiting, credit: how many it may fly now, ack: the last one flown,
		// last: the newest taken }
		this.pilots = new Map();
	}

	// A new pilot, `id`, with a ship at a free player start; null if there's
	// no room.
	join(id) {
		const starts = this.level.starts.length ? this.level.starts : [this.level.start];
		const taken = new Set([...this.pilots.values()].map(p => p.start));
		const start = starts.findIndex((s, i) => !taken.has(i));
		if (this.pilots.size >= MAX_SHIPS || start < 0) return null;
		const ship = new Player();
		ship.setShip(this.gd);
		ship.level = this.level;
		ship.startAt(starts[start]);
		ship.invuln = Infinity; // (nothing hurts ships online yet)
		const pilot = { id, ship, start, commands: [], credit: 0, ack: 0, last: 0 };
		this.pilots.set(id, pilot);
		return pilot;
	}

	leave(id) { this.pilots.delete(id); }

	// A command for `pilot`'s ship (checked: protocol.js readCommand).
	command(pilot, cmd) {
		if (cmd.seq <= pilot.last) return; // (old, or sent twice)
		pilot.last = cmd.seq;
		pilot.commands.push(cmd);
		if (pilot.commands.length > MAX_QUEUE) pilot.commands.shift();
	}

	step() {
		this.tick++;
		for (const p of this.pilots.values()) {
			p.credit = Math.min(p.credit + 1, 1 + BURST);
			for (; p.credit >= 1 && p.commands.length; p.credit--) {
				const cmd = p.commands.shift();
				p.ship.update(TICK, cmd, this.world, null);
				p.ack = cmd.seq;
			}
		}
	}
}
