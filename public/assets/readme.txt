UNDERMINE GAME ASSETS
=====================

This folder holds the game's data: textures, sounds, models, levels and
music. None of it is in the git repository. You make it yourself from your
own copy of Descent's data files, DESCENT.PIG and DESCENT.HOG, with the
Python scripts in utils/ (utils/README.md has the full details).

Use the full (registered) game's files, for example from a GOG or Steam
copy or a d1x-rebirth Data folder. The shareware files haven't been tried.


WHAT YOU NEED
-------------
- Python 3 (standard library only, for steps 1 and 2).
- For the music (step 3, optional): FluidSynth, FFmpeg and a General MIDI
  SoundFont. The header of utils/midi_to_ogg.py says where to get each.
  Without music the game plays silently.


STEP 0: A WORK FOLDER
---------------------
Copy DESCENT.PIG and DESCENT.HOG into an empty folder and open a command
prompt there. The scripts read and write relative to the current folder.
Below, REPO is where you cloned the game (the folder holding utils/ and
public/).

    cd C:\work\descent


STEP 1: TEXTURES, SOUNDS, MODELS AND GAME DATA
----------------------------------------------
    python REPO\utils\extract_pig.py

This writes pig_data\. Copy everything in it here, into public\assets\:

    pig_data\gamedata.json  ->  public\assets\gamedata.json
    pig_data\textures\      ->  public\assets\textures\
    pig_data\sounds\        ->  public\assets\sounds\
    pig_data\models\        ->  public\assets\models\

For example:

    xcopy /e /i pig_data REPO\public\assets


STEP 2: LEVELS
--------------
    python REPO\utils\extract_hog.py -o hog_levels

This writes the 30 levels (level01.rdl to level27.rdl, levelS1.rdl to
levelS3.rdl) into hog_levels\. Copy them to public\assets\missions\descent\.

Then make two text files by hand. The original game has no mission file, so
the game needs one:

public\assets\missions\list.txt (one mission folder per line):

    descent

public\assets\missions\descent\descent.msn:

    name = Descent: First Strike
    type = normal
    num_levels = 27
    level01.rdl
    level02.rdl
    (... one line for each level, up to ...)
    level27.rdl
    num_secrets = 3
    levelS1.rdl,10
    levelS2.rdl,21
    levelS3.rdl,24

(A secret level's line is its file, then the level whose secret exit leads
to it.)


STEP 3: MUSIC (OPTIONAL)
------------------------
    python REPO\utils\extract_hog_media.py
    python REPO\utils\midi_to_ogg.py

The first writes hog_data\ (the songs as MIDI, briefing screens and
levels.json). The second renders hog_data\music\*.mid to .ogg next to them.
The game reads these names from public\assets\music\, so copy and rename
them like this:

    descent.ogg              ->  intro.ogg    (menus, waiting room)
    endlevel.ogg             ->  exit.ogg     (the ride out of the mine)
    endgame.ogg              ->  end.ogg      (between levels online, the end)
    level01.ogg - level22.ogg -> the same names
    level01.ogg - level05.ogg -> also copied as level23.ogg - level27.ogg
                                 (the original has 22 level songs; later
                                 levels reuse them)
    level02.ogg - level04.ogg -> also copied as level28.ogg - level30.ogg
                                 (the three secret levels)

A song that isn't there is silence. Any .ogg works, so you can use your own
music under these names.


STEP 4: OTHER MISSIONS (OPTIONAL)
---------------------------------
Missions are a .HOG with a .MSN next to it. Extract every file:

    python REPO\utils\extract_hog.py MYMISSION.HOG --all -o mymission

Make the folder public\assets\missions\mymission\, copy the .rdl files and
the .MSN into it, and name the .MSN after the folder (mymission.msn). Add
"mymission" as a line in missions\list.txt. Keep folder and file names
lowercase if the site runs on a case-sensitive server (Linux).


STEP 5: CHECK
-------------
From REPO:

    node test/level.test.mjs

This loads every level in missions\descent\ and checks it. Notes about
overlapping or isolated segments are known glitches in the levels, not
errors. Then open the game; the mission and its levels appear on the
offline setup screen.

Browsers keep assets for 90 days (public\web.config), except the levels and
gamedata.json. After you replace another file, press Ctrl+F5 to see the new one.
