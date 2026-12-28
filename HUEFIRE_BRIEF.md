# HUEFIRE: project brief (paste into any AI chat, and attach the code files)

## The idea
A browser camera-tag game for teens and adults. Each phone is a player's camera and blaster (gloved hand, reticle, fire button). A TV runs the hub. Red-shirt team against blue-shirt team. Players join by QR code. Hosted free on GitHub Pages, no build step.

## Files (all in one folder)
| File | Job |
|---|---|
| index.html | Start menu |
| hub.html + hub.js | TV: QR, teams, settings, rounds, scoreboard, live views. Owns game state |
| play.html + play.js | Phone: join, scan players, shoot, HUD. `?test=1` = one-phone test |
| vision.js | MediaPipe pose detection, shirt colour, player matching, hit zones |
| recorder.js | TV: split-screen recording, replay, download |
| common.js | Helpers and synthesised sounds |
| style.css | All styling |
| gun.svg | Placeholder blaster, used until img-gun.png exists |

Libraries (CDN): MediaPipe tasks-vision 0.10.14 (pose_landmarker_lite), PeerJS 1.5.5 (free public broker, WebRTC), qrcode-generator 1.4.4.

## Modes (picked on the TV)
- **1 v 1** (default): exactly two players, any detected person hit counts for the opponent. No colour or scan needed.
- **Teams**: shirt colour decides the team, each team shares one health pool (100 x larger team size).
- **Teams + scans**: individual health, players matched from front/back scans.

## Rules
- 100 HP. Head 50 damage, body 25, limb 15.
- Team points: head 25, body 10, limb 5, knockout bonus 50.
- Respawn (TV setting: off, 5 s, 10 s): off = out until the next round; on = back with full health and the grace period, and the round ends on time.
- Grace period (TV setting: off, 3, 5 default, 10 s): after being hit, a player can't shoot or be hit while a countdown runs. In Teams mode it covers the whole team.
- Night mode (TV setting): phone torches on while scanning and during rounds, where the browser allows it.
- A rejoin with the same name takes back the old player. In scan mode an unclear match does no damage.
- With respawn off: knocked out = out until the next round. Round ends when a team is all out or time is up (most points wins). Best of 1, 3 or 5.
- 12 shots per magazine, 0.4 s between shots, 1.2 s manual reload (empty gun only clicks). No friendly fire.

## How a hit is decided (steps 3 to 4 depend on the mode)
1. On FIRE, detect poses in the current camera frame.
2. Is the screen centre on a head, body or limb?
3. Torso colour says red or blue.
4. Compare torso, legs and head colours with that team's saved front/back scans and pick the best match. Unscanned players are used as a fallback.
5. The phone sends `hit` to the hub, which checks it and applies damage.

## Messages
Phone to hub: `join {pid,name,team}`, `scan {id,view,data}`, `hit {target,team,zone}`, `ping`.
Hub to phone: `state {game,players}`, `hurt {by}`, `confirm {name,zone,dmg,ko}`, `video {on}`, `note {text}`.
Live view: the phone calls the hub with its camera stream only while the TV is showing it.

## Design
Sci-fi HUD: rolling numbers, segmented health bar with damage trail, ammo cells, spinning reticle, hit marker, low-health pulse, TV tug-of-war score bar.
Background #090C12, red #FF3B55, blue #2F8FFF, lime #C6FF3A. Fonts: Chakra Petch (headings), Inter (text). Animate only transform and opacity so phones don't lag.
Art (included): img-logo.png, img-bg.jpg, img-gun.png, img-redwin.jpg, img-bluewin.jpg, img-icon.png. gun.svg is only a fallback.

## Publish on GitHub Pages
1. New repo (for example `huefire`), then Add file > Upload files, and drag in all the files.
2. Settings > Pages > Deploy from a branch > main / root.
3. Open the https address on the TV's computer and choose Host on TV. Phones scan the QR code.
4. On iPhone use Safari and allow the camera.

## Status
Version 11 (night mode, torch untested on real phones; version 10: grace period, rules tested in simulation only; version 9: manual reload and new click and reload sounds, not yet heard on a phone; version 8: 1 player test: every detected person can be shot, effect buttons, detection time in ms; untested on a phone; version 7: TV recording, tested in simulation only; version 6: respawn, rejoin and scan-match fixes, tested in simulation only; version 5: fixes from first real-phone test: camera and connection restart after sleep, detection on CPU, on-screen "what I see" text; real-phone detection still being confirmed). Tested in a desktop browser with a simulated camera and simulated person detection: join, scan, round start, hits, score, live view, round end, solo mode.
NOT yet tested: real phones, real person detection, real shirt colours, iPhone Safari, TV browser.

## Ideas for next
Tune colour and match thresholds from real tests, lighting calibration, respawn mode, power-ups, spectator auto-switching of views, post-match awards, own connection server if the public one is unreliable.

## Notes for the assistant
The camera only works over https. Player videos go device to device and nothing is recorded unless the host presses Record on the TV (saved only in that browser tab until downloaded; phones show a Recording label). Ask to see the current files before changing them.
