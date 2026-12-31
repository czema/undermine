# Descent 1 asset utilities

These are Python 3 scripts that turn the original Descent 1 data files (DESCENT.PIG, DESCENT.HOG, mission .HOG files) into web-friendly assets: PNG, WAV, MIDI, Ogg Vorbis, glTF and JSON. They use only the standard library. The exceptions are `midi_to_ogg.py`, which also runs FluidSynth and FFmpeg, `fit_texture.py`, which needs Pillow, and `make_rock.py` and `make_slabs.py`, which need Pillow and NumPy.

The game data lives in `F:\Downloads\Descent\d1x-rebirth\Data`. Input paths and output folders are relative to the current directory, so run the scripts from that folder:

```
cd F:\Downloads\Descent\d1x-rebirth\Data
python U:\utils\extract_pig.py                          # -> pig_data/
python U:\utils\extract_hog.py                          # -> hog_files/ (*.rdl by default)
python U:\utils\extract_hog.py CHET.HOG --all -o chet_hog
python U:\utils\extract_hog_media.py                    # -> hog_data/
python U:\utils\midi_to_ogg.py                          # hog_data/music/*.mid -> *.ogg
```

Use `-h` on any script for its options. Each script's header docstring documents the binary format it reads.

## extract_pig.py: textures, sounds, models, game tables

`python extract_pig.py [DESCENT.PIG] [-p PALETTE] [-o pig_data] [--opaque]`

It reads the palette (PALETTE.256) from DESCENT.HOG in the same folder as the PIG. It writes:

- `textures/*.png`: all 1555 bitmaps. Animation frames are named `name_N.png`. Filenames never contain `#`.
- `sounds/*.wav`: 8-bit unsigned mono WAVs at 11025 Hz.
- `models/model_NN.gltf`: polygon models (robots, ship, reactor, exit, powerups). The z axis is negated to suit glTF's right-handed coordinates. Image paths point to `../textures/`.
- `gamedata.json`: the game tables, with file paths relative to `pig_data/`.

**Transparency in the PNGs:**

- Alpha 255: opaque.
- Alpha 0: normal transparent pixels (palette index 255).
- Alpha 1: "super-transparent" holes (palette index 254). When an overlay texture (tmap2) has a hole, the base texture is cut away too, and you see through the wall.

Texture entries containing holes have `"supertransparent": true`.

**gamedata.json, top-level keys:** `textures`, `effects`, `vclips`, `wall_anims`, `models`, `robots`, `weapons`, `powerups`, `player_ship`, `reactor`, `exit`, `object_types`, `gauges`, `cockpits`, `first_multi_bitmap`, `sounds`.

The `textures` key is the one to use for drawing levels. It is keyed by texture id, which is the number RDL sides store. For the overlay, use `tmap_num2 & 0x3FFF`; the top 2 bits are the overlay's rotation. Examples:

```json
"0":   {"file": "textures/rock001.png", "lighting": 0.0, "damage": 0.0}
"327": {"file": "textures/arw01_0.png", "lighting": 0.0, "damage": 0.0,
        "effect": 0, "frame_time": 0.066666, "frames": ["textures/arw01_0.png", "..."]}
"246": {"file": "textures/metl127.png", "lighting": 0.0, "damage": 0.0, "supertransparent": true}
```

- Animated wall textures have `frames` and `frame_time` (seconds per frame), and the animation loops.
- Doors are listed in `wall_anims`. Each door has `textures` (one texture id per frame), `frames` (file paths), `play_time`, `open_sound`/`close_sound` and `flags`.
- `gamedata.json` keeps Descent's native left-handed coordinates (x right, y up, z forward), the same as RDL geometry.

## extract_hog.py: raw files from any HOG

`python extract_hog.py [DESCENT.HOG] [-e rdl ...] [--all] [-o hog_files] [--list]`

It copies files out unchanged. By default it extracts levels (`.rdl`). Use `-e` to pick other extensions and `--all` for every file.

## extract_hog_media.py: screens, music, level mapping

`python extract_hog_media.py [DESCENT.HOG] [-o hog_data]`

- `screens/*.png`: every `.pcx` as an indexed PNG.
- `music/*.mid`: every `.hmp` song converted to standard MIDI. The level songs (`gameNN.hmp`) are named `levelNN.mid`. There are 22 of them, so levels 23–27 reuse `level01`–`level05`; always take the song from `levels.json`. MIDI CC110 marks the loop start and CC111 the loop end. `.hmq` files are skipped.
- `levels.json`: what goes with each level. It has the keys `levels`, `intro_briefing`, `ending_briefing`, `music` and `screens`. Levels are keyed "1" to "27", plus "-1" to "-3" for the secret levels:

```json
"1": {"rdl": "level01.rdl", "music": "music/level01.mid",
      "briefing": [{"screen": "screens/moon01.png", "message": 5, "text_box": [10, 10, 300, 170]}]}
```

- `message` is the section number in `briefing.txb`.
- `text_box` is `[x, y, w, h]` on the 320×200 screen.
- Before level 1, play `intro_briefing` first.

The game decides its music like this: `descent.sng` slots 0–4 are title, briefing, endlevel, endgame and credits. Level n plays slot `5 + (n-1) % 22`, and secret level -n plays slot `5 + n % 22`. Briefing screens come from a table compiled into the game (d1x-rebirth `titles.c`), so the script holds a copy of that table.

## midi_to_ogg.py: music as Ogg Vorbis

`python midi_to_ogg.py [hog_data/music] [-o OUTDIR] [-s SOUNDFONT] [-q 5]`

It renders each `.mid` to an `.ogg` file of the same name, next to it (44.1 kHz stereo, Vorbis quality 5, peaks normalized to -1 dBFS). So `levels.json`'s `music/level01.mid` has a matching `music/level01.ogg`; just swap the extension.

- The sound comes from the Roland SC-55 SoundFont by EmperorGrieferus, so it is close to, but not exactly, a real Sound Canvas.
- Songs that loop carry `LOOPSTART` and `LOOPLENGTH` Vorbis comments, measured in samples. The audio itself plays once through. To loop like the game, play to `LOOPSTART + LOOPLENGTH`, then jump back to `LOOPSTART`. Songs without these tags loop from the start.
- It needs FluidSynth, FFmpeg and a SoundFont, which aren't Python packages. They're installed on this PC, and the script's header says where each one comes from.

## make_glow_mask.py: robots' lights

`python make_glow_mask.py [--only red|green|blue] TEXTURE.png [...]`

Writes `TEXTURE_e.png` beside each texture that has lights (pixels of nearly pure colour; on robots painted pure red, say which with `--only green`): white where it glows, black elsewhere. An animation (`NAME_0.png`) gets one mask for all its frames. Repaint it by hand where it's wrong; running this again overwrites it. List the texture in `GLOW_MASKS` (`public/src/robots.js`) for the game to use it. Needs Pillow.

## fit_texture.py: check and fix an HD replacement texture

`python fit_texture.py NEW.png ORIGINAL.png [-o OUT.png] [--scale 4]`

It takes an artist's replacement and the original it replaces (keep originals in `assets/textures/orig/`), and writes `NEW_fit.png`, ready to drop in under the original's name:

- **Size:** exactly the original's size times `--scale` (64×64 becomes 256×256).
- **Position:** the solid area (alpha 128 and up) is scaled and moved onto the original's. The game places textures by fractions of the image, so it must line up.
- **Alpha:** 250–254 is snapped to 255 and 1–2 to 0. Hole textures (the original has alpha 1) keep exactly 0, 1 or 255, and their alpha isn't blended when scaled.
- **Metadata:** colour profiles, text and content-credential chunks are dropped.

It prints the new image's solid area, measured at the original's scale, next to the original's, so you can see what the artist got wrong. It warns when the shapes differ by more than 2%, because fitting then stretches the art. It needs Pillow (`pip install pillow`).

## make_rock.py: a rock texture and its normal map

`python make_rock.py OUT_DIR NAME [--seed 7] [--size 256] [--strength 1.0] [--mean 123] [--spread 15.7] [--plain] [--shine 0.1]`

It makes a tiling grey rock, `NAME.png`, and its normal map, `NAME_n.png`, from the same height field. `--strength` is how deep the relief is; `--mean` and `--spread` are the picture's brightness and contrast (the defaults match the original rock001), and `--plain` leaves the cracks and hollows to the normal map. The game's rock001 is `--seed 2 --plain --spread 5`.

The game loads a normal map only for the textures named in `NORMAL_MAPS` (`public/src/textures.js`), from `<name>_n.png` beside the texture. Green is up the image (OpenGL style). Alpha is how matte the surface is: 255, or no alpha, for no highlight from the headlight; lower is shinier (`--shine` sets it), but not below 2.

## make_slabs.py: ceil015 and its normal map

`python make_slabs.py OUT_DIR NAME [--slope 50] [--groove 0.6] [--seed 1] [--shine 0.4]`

It makes the slab floor `ceil015` as plain stone with darker grout, and a normal map with the grooves, which sit where the original's are drawn. `--slope` is how steep their sides are, `--groove` how bright the grout is next to the slabs. The game's is the defaults.

## rdl2level.mjs: the game's levels from .rdl files

A Node program. The game reads its own level files (`NAME.level.json`: `public/src/level.js`), not `.rdl`. `node utils/rdl2level.mjs MISSION` makes one beside each `.rdl` in that mission's folder (`node utils/rdl2level.mjs FILE.rdl` just that one), and lists what didn't carry over. A level that's there already is left alone, since it may have been changed in the game's editor: `--force` writes over it. It needs the server's packages (`npm install --prefix server`).

## undermine/: the new game's levels

Node programs. `node utils/undermine/level01.mjs` makes `missions/undermine/level01.rdl` from `descent/level01` and a list of tunnels of blastable rock (`TUNNELS`: from and to, as the `segment/side` no-clip shows in red; the rock; powerups inside). Each is a Bezier curve from the one wall to the other. It starts from the original every time, so changes made to the file in an editor are lost. The game's level is made from it by `rdl2level.mjs` (above).

## levelgen/: new levels from parts of the original ones

A Node program, not Python. See [levelgen/README.md](levelgen/README.md).

## Limits

- `extract_hog_media.py` builds `levels.json` only for the original game's levels. A custom mission (e.g. CHET.HOG with CHET.MSN) sets its level order in its `.msn` file, and that file isn't read yet.
- `.txb` briefing text is stored in Descent's scrambled text format and isn't decoded yet.
