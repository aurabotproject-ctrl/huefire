// Phone: camera, shooting, scanning
import { $, esc, ID_PREFIX, makePeer, clock, count, sfx, unlockAudio } from './common.js';
import { loadVision, look, aim, main, similarity } from './vision.js';

const q = new URLSearchParams(location.search);
const solo = q.has('test');
const pid = sessionStorage.hfPid ||= Math.random().toString(36).slice(2, 10);
const video = $('#cam');
let peer, conn, call, stream, myTeam = 'red', myName = '', room = (q.get('room') || '').toUpperCase();
let state = { game: { phase: 'lobby', score: { red: 0, blue: 0 } }, players: [] };
let ammo = 12, lastShot = 0, reloading = false, scanning = null, ends = 0, detectMs = 0, backAt = 0, safeAt = 0;
const local = { red: null, blue: null }; // solo test scans

const me = () => state.players.find(p => p.id === pid);
const send = m => conn?.open && conn.send(m);

$('#room').value = room;
$('#name').value = localStorage.getItem('hfName') || '';
if (solo) { $('#joinfields').hidden = true; $('#go').textContent = 'Start test'; }
document.querySelectorAll('[data-team]').forEach(b => b.onclick = () => {
  myTeam = b.dataset.team;
  document.querySelectorAll('[data-team]').forEach(x => x.classList.toggle('ghost', x !== b));
});

async function startCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
  video.srcObject = stream; await video.play();
  stream.getVideoTracks()[0].onended = () => { if (!document.hidden) wake(); };
}

// Phones cut the camera and the connection when they sleep, so restart both
let waking = false;
async function wake() {
  if (waking || document.hidden || !document.body.classList.contains('started')) return;
  waking = true;
  unlockAudio();
  navigator.wakeLock?.request('screen').catch(() => {});
  try {
    await startCamera();
    $('#restart').hidden = true;
    if (!solo) connect(); // the TV asks for the live view again when we rejoin
  } catch { $('#restart').hidden = false; }
  waking = false;
}
document.addEventListener('visibilitychange', wake);
window.addEventListener('pageshow', e => e.persisted && wake());
$('#restart').onclick = wake;

$('#go').onclick = async () => {
  unlockAudio();
  myName = $('#name').value.trim(); room = $('#room').value.trim().toUpperCase();
  if (!solo && (!myName || room.length !== 4)) return $('#msg').textContent = 'Enter your name and the 4-letter code.';
  localStorage.setItem('hfName', myName);
  $('#go').disabled = true;
  try {
    $('#msg').textContent = 'Starting camera…';
    await startCamera();
    $('#msg').textContent = 'Loading person detection (first time takes a while)…';
    await loadVision();
  } catch (e) {
    $('#go').disabled = false;
    return $('#msg').textContent = e.name === 'NotAllowedError' ? 'Camera was blocked. Allow it in your browser settings.' : 'Could not start: ' + e.message;
  }
  document.body.classList.add('started');
  $('#join').hidden = true; $('#hud').hidden = false;
  navigator.wakeLock?.request('screen').catch(() => {});
  solo ? ($('#solo').hidden = false) : connect();
  loop();
};

let heard = 0, retryTimer;
function connect() {
  $('#banner').textContent = 'Connecting…';
  clearTimeout(retryTimer);
  const old = peer;
  conn = call = null;
  const mine = peer = makePeer();
  old?.destroy();
  heard = Date.now();
  const retry = () => {
    if (mine !== peer) return;
    $('#banner').textContent = 'Lost the TV. Reconnecting…';
    clearTimeout(retryTimer); retryTimer = setTimeout(connect, 2000);
  };
  mine.on('error', retry);
  mine.on('open', () => {
    if (mine !== peer) return;
    const c = conn = mine.connect(ID_PREFIX + room, { reliable: true });
    c.on('open', () => send({ t: 'join', pid, name: myName, team: myTeam }));
    c.on('data', m => { if (mine === peer) onMessage(m); });
    c.on('close', retry);
  });
}
// the TV talks every second; silence means the link is dead
setInterval(() => { if (!solo && peer && !document.hidden && Date.now() - heard > 8000) connect(); }, 2000);

function onMessage(m) {
  if (m.t === 'state') {
    heard = Date.now();
    const before = state.game.phase;
    const wasOut = me()?.hp === 0;
    $('#rec').hidden = !m.game.rec;
    state = m; safeAt = me()?.safe ? Date.now() + me().safe : 0; backAt = me()?.back ? Date.now() + me().back : 0; ends = Date.now() + m.game.left;
    myTeam = me()?.team || myTeam;
    if (m.game.phase === 'countdown' && before !== 'countdown') { ammo = 12; sfx.beep(); }
    if (m.game.phase === 'live' && before === 'countdown') sfx.go();
    render();
    if (wasOut && before === 'live' && m.game.phase === 'live' && me()?.hp > 0) { ammo = 12; $('#ammo').textContent = ammo; sfx.go(); pop('You are back', 'var(--acc)'); }
  }
  if (m.t === 'note') pop(m.text, 'var(--mute)');
  if (m.t === 'hurt') { hurtFx(); pop('Hit by ' + m.by, 'var(--red)'); }
  if (m.t === 'confirm') { hitMarker(m.ko); sfx.hit(); pop(m.ko ? 'KO ' + m.name : `-${m.dmg} ${m.name}`, m.zone === 'head' ? 'var(--acc)' : '#fff'); }
  if (m.t === 'video') setVideo(m.on);
}

function setVideo(on) {
  call?.close(); call = null;
  if (!on || !stream || !peer?.open) return;
  call = peer.call(ID_PREFIX + room, stream, { metadata: { pid } });
  // keep the feed small so the game stays fast
  setTimeout(async () => {
    const s = call?.peerConnection?.getSenders()[0];
    if (!s) return;
    try { const p = s.getParameters(); if (p.encodings?.[0]) { Object.assign(p.encodings[0], { scaleResolutionDownBy: 2, maxBitrate: 500000, maxFramerate: 20 }); await s.setParameters(p); } } catch {}
  }, 1000);
}

// Effects use element.animate so they replay reliably on every shot
function shake(el, px, ms) {
  const steps = Array.from({ length: 7 }, (_, i) => {
    const k = px * (1 - i / 7), side = i % 2 ? -1 : 1;
    return { transform: `scale(${1 + px / 180}) translate(${side * k}px, ${-side * k * .6}px) rotate(${side * k / 14}deg)` };
  });
  el.animate([...steps, { transform: 'none' }], ms);
}
function shotFx() {
  sfx.shot();
  shake(video, 9, 200);
  $('#gun').animate([{ transform: 'none' }, { transform: 'translate(3vh, 5vh) rotate(9deg)', offset: .3 }, { transform: 'none' }], 220);
  $('#muzzle').animate([{ opacity: 1, transform: 'scale(.7)' }, { opacity: 1, transform: 'scale(1.5)', offset: .4 }, { opacity: 0, transform: 'scale(1.1)' }], 180);
  $('#flash').style.boxShadow = 'none';
  navigator.vibrate?.(40);
}
function hurtFx() {
  sfx.hurt();
  shake(video, 28, 600);
  shake($('#gun'), 24, 600);
  $('#hurtfx').animate([{ opacity: 1 }, { opacity: .85, offset: .25 }, { opacity: 0 }], 850);
  navigator.vibrate?.([200, 60, 200]);
}
function hitMarker(ko) {
  $('#marker').style.color = ko ? 'var(--red)' : '#fff';
  $('#marker').animate([{ opacity: 1, transform: 'rotate(45deg) scale(1.9)' }, { opacity: 1, transform: 'rotate(45deg) scale(1)', offset: .3 }, { opacity: 0, transform: 'rotate(45deg) scale(1.1)' }], ko ? 700 : 400);
}
// ammo cells follow the number, and refill one by one on reload
$('#pips').innerHTML = Array.from({ length: 12 }, (_, i) => `<i style="--n:${i}"></i>`).join('');
new MutationObserver(() => {
  const text = $('#ammo').textContent, n = Number(text), reload = Number.isNaN(n);
  $('#pips').classList.toggle('reloading', reload);
  [...$('#pips').children].forEach((c, i) => c.classList.toggle('off', !reload && i >= n));
  $('#am').classList.toggle('low', !reload && n <= 3);
}).observe($('#ammo'), { childList: true, characterData: true, subtree: true });

const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

function pop(text, color = '#fff') {
  const d = document.createElement('div'); d.className = 'pop'; d.textContent = text; d.style.color = color;
  $('#hud').append(d); setTimeout(() => d.remove(), 900);
}

// Decide what a shot at this person means
function resolve(t) {
  const mode = state.game.mode;
  if (mode === 'duel') {
    const target = state.players.find(p => p.id !== pid && p.online);
    return target ? { target } : { note: 'Opponent not connected' };
  }
  if (!t.team) return { note: 'No team colour' };
  if (t.team === myTeam) return { note: 'Friendly!' };
  if (mode === 'teams') return { side: t.team };
  const foes = state.players.filter(p => p.team === t.team && p.online);
  const scanned = foes.filter(p => p.sig).map(p => ({ p, s: similarity(t, p.sig) })).sort((a, b) => b.s - a.s);
  const [best, next] = scanned;
  let target = best?.s > .3 && !(next && best.s - next.s < .05) ? best.p : null;
  // guess only when there is one possible answer
  const unscanned = foes.filter(p => !p.sig);
  target ||= foes.length === 1 ? foes[0] : !(best?.s > .3) && unscanned.length === 1 ? unscanned[0] : null;
  if (!target) return { note: foes.length ? 'Not sure who that is' : 'No one to hit' };
  return target.hp > 0 ? { target } : { note: target.name + ' is already out' };
}

// What the camera has under the reticle. Never throws.
function sight() {
  try {
    const f = look(video);
    if (!f) return { error: 'Camera not ready' };
    return { t: aim(f), people: f.poses.length };
  } catch (e) { console.error(e); return { error: 'Detection error: ' + e.message }; }
}

// After being shot: a countdown to get to safety, with no shooting either way
const graceLeft = () => (solo ? soloHp > 0 : state.game.phase === 'live' && me()?.hp > 0) ? Math.max(0, Math.ceil((safeAt - Date.now()) / 1000)) : 0;
setInterval(() => {
  const s = graceLeft();
  $('#grace').hidden = !s;
  if (s) $('#grace').textContent = `Get to safety! ${s}`;
}, 100);

// Night mode: torch on while scanning and during rounds. A restarted camera is a new track, so keep checking
let soloTorch = false, torchTrack = null, torchOn = false, torchWarned = null;
function syncTorch() {
  const track = stream?.getVideoTracks()[0];
  if (!track) return;
  if (track !== torchTrack) { torchTrack = track; torchOn = false; }
  const want = solo ? soloTorch : !!state.game.night && (!!scanning || ['countdown', 'live'].includes(state.game.phase));
  if (want === torchOn) return;
  if (!track.getCapabilities?.().torch) {
    if (want && torchWarned !== track) { torchWarned = track; pop('This browser cannot control the torch', 'var(--red)'); }
    return;
  }
  torchOn = want;
  track.applyConstraints({ advanced: [{ torch: want }] }).catch(() => { torchOn = !want; });
}
setInterval(syncTorch, 500);

function fire() {
  unlockAudio();
  if (scanning || reloading || Date.now() - lastShot < 400) return;
  if (graceLeft()) return pop('No shooting while you get to safety', 'var(--mute)');
  if (solo && !soloHp) return pop('You are out', 'var(--mute)');
  if (ammo <= 0) { sfx.empty(); return pop('Empty: press reload', 'var(--acc)'); }
  lastShot = Date.now(); ammo--;
  $('#ammo').textContent = ammo;
  shotFx();
  if (!solo) {
    if (!conn?.open) return pop('Not connected to TV', 'var(--red)');
    if (state.game.phase !== 'live') return pop('Practice shot: round not running', 'var(--mute)');
    if (!(me()?.hp > 0)) return pop('You are out', 'var(--mute)');
  }
  judge();
}

// let the effects start drawing before the (slower) person detection runs
async function judge() {
  await nextFrame();
  const { t, error } = sight();
  if (error) return pop(error, 'var(--red)');
  if (!t) return pop('Miss', 'var(--mute)');
  if (solo) return soloHit(t);
  const r = resolve(t);
  r.note ? pop(r.note, 'var(--mute)') : send({ t: 'hit', target: r.target?.id, team: r.side, zone: t.zone });
}
function soloHit(t) {
  const names = Object.entries(local).filter(([, s]) => s).map(([k, s]) => [k, similarity(t, s)]).sort((a, b) => b[1] - a[1]);
  const who = names.length ? ` · player ${names[0][0] === 'red' ? 'A' : 'B'} ${Math.round(names[0][1] * 100)}%` : '';
  // one pretend health bar for whoever you hit, so damage and KO can be seen
  const dmg = { head: 50, body: 25, limb: 15 }[t.zone];
  dummyHp -= dmg;
  const ko = dummyHp <= 0;
  if (ko) dummyHp = 100;
  hitMarker(ko); ko ? sfx.down() : sfx.hit();
  pop(ko ? 'KO' : `-${dmg} ${t.zone}`, t.zone === 'head' ? 'var(--acc)' : '#fff');
  if (who || t.team) $('#banner').textContent = `${t.team || 'no team'}${who}`;
}

// 1 player test: your own health, to try the damage effects
let dummyHp = 100, soloHp = 100, reviveTimer;
function setSoloHp(hp) {
  clearTimeout(reviveTimer);
  soloHp = Math.max(0, hp);
  count($('#hpnum'), soloHp);
  document.querySelectorAll('#hp .segbar *').forEach(e => e.style.transform = `scaleX(${soloHp / 100})`);
  $('#hud').classList.toggle('low', soloHp > 0 && soloHp <= 30);
  $('#banner').textContent = soloHp ? '' : 'You are out. Back in 3';
  if (!soloHp) reviveTimer = setTimeout(() => { ammo = 12; $('#ammo').textContent = ammo; setSoloHp(100); safeAt = Date.now() + 5000; sfx.go(); pop('You are back', 'var(--acc)'); }, 3000);
}
const tests = {
  torch: () => { soloTorch = !soloTorch; syncTorch(); },
  hurt: () => { if (!soloHp) return; hurtFx(); pop('Hit by Test', 'var(--red)'); setSoloHp(soloHp - 25); safeAt = Date.now() + 5000; },
  low: () => { hurtFx(); setSoloHp(25); safeAt = Date.now() + 5000; },
  out: () => { hurtFx(); sfx.down(); setSoloHp(0); },
  head: () => { hitMarker(false); sfx.hit(); pop('-50 head', 'var(--acc)'); },
  ko: () => { hitMarker(true); sfx.down(); pop('KO Test', '#fff'); },
  reset: () => { safeAt = 0; dummyHp = 100; ammo = 12; $('#ammo').textContent = ammo; setSoloHp(100); }
};
document.querySelectorAll('[data-test]').forEach(b => b.onclick = () => { unlockAudio(); tests[b.dataset.test](); });
function reload() {
  if (reloading || ammo === 12) return;
  reloading = true; sfx.reload(); $('#ammo').textContent = '…';
  setTimeout(() => { ammo = 12; reloading = false; $('#ammo').textContent = ammo; }, 1200);
}

// Scanning: 3 second countdown, then keep the average of several frames
async function scan(id, view) {
  if (scanning) return;
  scanning = true;
  $('#lobby').hidden = true; $('#solo').hidden = true; $('#guide').hidden = false;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  for (let n = 3; n; n--) { $('#banner').textContent = `Scanning ${view} in ${n}…`; sfx.beep(); await wait(1000); }
  const got = [];
  for (let i = 0; i < 8; i++) { try { const d = main(look(video)); if (d?.torso) got.push(d); } catch (e) { console.error(e); } await wait(150); }
  scanning = null; $('#guide').hidden = true;
  if (got.length < 3) { $('#banner').textContent = ''; pop('No one found. Try again', 'var(--red)'); }
  else {
    const avg = k => { const a = got.map(d => d[k]).filter(Boolean); return a.length ? a[0].map((_, i) => +(a.reduce((s, h) => s + h[i], 0) / a.length).toFixed(3)) : null; };
    const data = { torso: avg('torso'), legs: avg('legs'), head: avg('head') };
    if (solo) local[id] = { ...local[id], [view]: data };
    else {
      const who = state.players.find(p => p.id === id);
      send({ t: 'scan', id, view, data });
      // warn if two team mates look nearly the same
      const twin = state.players.find(p => p.id !== id && p.team === who?.team && p.sig && similarity(data, p.sig) > .85);
      if (twin) pop(`Looks like ${twin.name}: add a headband`, 'var(--acc)');
    }
    sfx.go(); pop('Saved ' + view, 'var(--acc)'); $('#banner').textContent = '';
  }
  solo ? ($('#solo').hidden = false) : render();
}

const outText = () => backAt ? `You are out. Back in ${Math.max(1, Math.ceil((backAt - Date.now()) / 1000))}` : 'You are out. Back next round.';

function render() {
  const g = state.game, p = me();
  $('#lobby').hidden = !!scanning || g.phase !== 'lobby';
  const scans = g.mode === 'scan';
  $('#lobbytitle').textContent = scans ? 'Scan the players' : 'You are in';
  $('#lobbyhelp').textContent = scans ? 'Point at a player. Fit their whole body in view, front then back.' : g.mode === 'duel' ? '1 v 1: any person you hit counts.' : `Teams: you are ${myTeam}. Shoot the other colour.`;
  $('#scanlist').innerHTML = !scans ? '' : state.players.map(x =>
    `<div class="row"><b class="${x.team}-t">${esc(x.name)}${x.id === pid ? ' (you)' : ''}</b>
     <button class="btn ghost sm" data-id="${esc(x.id)}" data-view="front">Front ${x.sig?.front ? '✓' : ''}</button>
     <button class="btn ghost sm" data-id="${esc(x.id)}" data-view="back">Back ${x.sig?.back ? '✓' : ''}</button></div>`).join('');
  const hp = p?.hp ?? 100;
  $('#hptext').textContent = `${p?.name || ''} · ${p?.team || myTeam}`;
  count($('#hpnum'), hp);
  document.querySelectorAll('#hp .segbar *').forEach(e => e.style.transform = `scaleX(${hp / 100})`);
  $('#hud').classList.toggle('low', g.phase === 'live' && hp > 0 && hp <= 30);
  count($('#sr'), g.score.red); count($('#sb'), g.score.blue);
  if (!scanning) $('#banner').textContent =
    g.phase === 'live' && hp <= 0 ? outText() :
    g.phase === 'countdown' ? 'Get ready!' :
    g.phase === 'roundEnd' || g.phase === 'matchEnd' ? (g.winner ? g.winner.toUpperCase() + ' WINS' : 'DRAW') : '';
}

$('#scanlist').onclick = e => { const b = e.target.closest('button'); if (b) scan(b.dataset.id, b.dataset.view); };
document.addEventListener('pointerdown', unlockAudio); // wakes sound again after sleep
document.querySelectorAll('[data-solo]').forEach(b => b.onclick = () => scan(b.dataset.solo, b.dataset.view));
$('#fire').addEventListener('pointerdown', e => { e.preventDefault(); fire(); });
$('#reload').onclick = reload;

function loop() {
  const t0 = performance.now();
  if (!scanning && !document.hidden) {
    const { t, people, error } = sight();
    $('#ret').classList.toggle('lock', !!t);
    $('#see').textContent = error || (t ? state.game.mode === 'duel' ? `ON TARGET: ${t.zone}` : `ON TARGET: ${t.team || 'no team colour'} ${t.zone}` : people ? `${people} seen, aim at them` : 'No person seen');
  }
  detectMs = performance.now() - t0;
  if (solo && !scanning) $('#see').textContent += ` · ${Math.round(detectMs)} ms`;
  if (ends && state.game.phase === 'live') $('#clock').textContent = clock(ends - Date.now());
  if (!scanning && backAt && state.game.phase === 'live') $('#banner').textContent = outText();
  // slower phones automatically check less often
  setTimeout(loop, Math.max(120, detectMs * 2));
}
setInterval(() => send({ t: 'ping' }), 2000);
