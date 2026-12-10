// Robots come from gamedata.json (robots[id]): model, strength, score,
// max_speed, turn_time, circle_distance, contains (what it leaves when
// destroyed), guns, weapon (none for melee) and fire timing (firing_wait,
// rapidfire_count). Change them there.
//
// This file holds only what the data doesn't say.

// How every robot model is shown:
//   scale  size multiplier
//   turn   radians about the vertical axis, so the model's front faces +z
//   glow   self-lighting, 0-1: how much of its own colour it shows unlit
export const MODEL_DEFAULTS = { scale: 1, turn: Math.PI, glow: 0.5 };

// Which column of the data's per-difficulty values (robot speed, turning
// and fire timing, weapon speed and damage) to use: 0 Trainee, 1 Rookie, 2 Hotshot, 3 Ace, 4 Insane.
export const DIFFICULTY = 1;

// A per-difficulty value from the data at DIFFICULTY (a plain value as is).
export const atDifficulty = a => (Array.isArray(a) ? a[Math.min(DIFFICULTY, a.length - 1)] : a);
