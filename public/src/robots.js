// Robots come from gamedata.json (robots[id]): model, strength, score,
// max_speed, turn_time, circle_distance, contains (what it leaves when
// destroyed), guns, weapon (none for melee) and fire timing (firing_wait,
// rapidfire_count). Change them there.
//
// This file holds only what the data doesn't say.

// How every robot model is shown:
//   turn   radians about the vertical axis, so the model's front faces +z
//   glow   self-lighting, 0-1: how much of its own colour it shows unlit
export const MODEL_DEFAULTS = { turn: Math.PI, glow: 0.5 };

// Robot textures with a mask of their lights (eyes and the like) beside them,
// <name>_e.png: white glows, seen through fog (glowmask.js). From
// utils/make_glow_mask.py, or painted.
export const GLOW_MASKS = new Set(['rbot021', 'rbot032', 'rbot037', 'rbot049', 'rbot053', 'eye01_0', 'eye02_0', 'glow02_0', 'glow04']);

// The difficulties: which column of the data's per-difficulty values
// (robot speed, turning, fire timing, weapon speed and damage; not shield or
// fire_power, which aren't used)
// a room uses (Room's difficulty: offline the player's pick, online a co-op
// game's host's). Each robot's stats are worked out at every difficulty
// once (enemies.js), so a server's rooms can each have their own.
export const DIFFICULTIES = ['TRAINEE', 'ROOKIE', 'HOTSHOT', 'ACE', 'INSANE'], DEFAULT_DIFFICULTY = 1;

// A per-difficulty value from the data at difficulty `d` (a plain value as is).
export const atDifficulty = (a, d) => (Array.isArray(a) ? a[Math.min(d, a.length - 1)] : a);
