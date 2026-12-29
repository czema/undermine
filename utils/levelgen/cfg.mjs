// The levels to make. seed: the one picked (levelgen.mjs all). size: segments, roughly. foes: robot kinds are
// those the original levels have up to this one. hosts: hostage rooms. traps: ambushes near keys, of robots
// `guards`. supplies: [powerup id, at least this many]. loot: [object type, id] in each secret room.
// after: a level whose rooms (and those of the ones before it) aren't used again.
export const cfgs = {
	c1: { name: 'Patchwork Outpost', seed: 254, size: 190, locks: 2, robots: 30, foes: 5, hosts: 1, traps: 0, guards: [9], supplies: [[2, 9], [1, 6], [3, 2], [10, 3], [18, 1]], loot: [[7, 13], [7, 19]] },
	c2: { name: 'Chimera Works', seed: 912, after: 'c1', size: 230, locks: 2, robots: 38, foes: 7, hosts: 1, traps: 1, guards: [9, 11, 9], supplies: [[2, 10], [1, 6], [3, 2], [10, 4], [18, 2]], loot: [[7, 15], [7, 19], [7, 3]] },
	c3: { name: 'Faultline', seed: 762, after: 'c2', size: 260, locks: 2, robots: 46, foes: 10, hosts: 2, traps: 1, guards: [9, 11, 9], supplies: [[2, 11], [1, 7], [3, 2], [10, 4], [18, 2]], loot: [[7, 15], [7, 19], [7, 25], [7, 2]] },
	c4: { name: 'Grafted Deep', seed: 894, after: 'c3', size: 310, locks: 3, robots: 56, foes: 14, hosts: 2, traps: 2, guards: [11, 9, 12], supplies: [[2, 13], [1, 8], [3, 2], [10, 5], [18, 3], [22, 2]], loot: [[7, 16], [7, 20], [7, 12], [7, 23], [7, 0]] },
};
