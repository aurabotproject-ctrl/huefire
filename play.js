// Phone: camera, shooting, scanning
import { $, esc, ID_PREFIX, makePeer, clock, sfx, unlockAudio } from './common.js';
import { loadVision, look, aim, main, similarity } from './vision.js';

const q = new URLSearchParams(location.search);
const solo = q.has('test');
const pid = sessionStorage.hfPid ||= Math.random().toString(36).slice(2, 10);
const video = $('#cam');
let peer, conn, call, stream, myTeam = 'red', myName = '', room = (q.get('room') || '').toUpperCase();
let state = { game: { phase: 'lobby', score: { red: 0, blue: 0 } }, players: [] };
let ammo = 12, lastShot = 0, reloading = false, scanning = null, ends = 0, detectMs = 0;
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

$('#go').onclick = async () => {
  unlockAudio();
  myName = $('#name').value.trim(); room = $('#room').value.trim().toUpperCase();
  if (!solo && (!myName || room.length !== 4)) return $('#msg').textContent = 'Enter your name and the 4-letter code.';
  localStorage.setItem('hfName', myName);
  $('#go').disabled = true;
  try {
    $('#msg').textContent = 'Starting camera…';
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
    video.srcObject = stream; await video.play();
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

function connect() {
  $('#banner').textContent = 'Connecting…';
  peer?.destroy();
  peer = makePeer();
  let retried = false;
  const retry = () => { if (!retried) { retried = true; $('#banner').textContent = 'Lost the TV. Reconnecting…'; setTimeout(connect, 2000); } };
  peer.on('error', retry);
  peer.on('open', () => {
    conn = peer.connect(ID_PREFIX + room, { reliable: true });
    conn.on('open', () => send({ t: 'join', pid, name: myName, team: myTeam }));
    conn.on('data', onMessage);
    conn.on('close', retry);
  });
}

function onMessage(m) {
  if (m.t === 'state') {
    const before = state.game.phase;
    state = m; ends = Date.now() + m.game.left;
    myTeam = me()?.team || myTeam;
    if (m.game.phase === 'countdown' && before !== 'countdown') { ammo = 12; sfx.beep(); }
    if (m.game.phase === 'live' && before === 'countdown') sfx.go();
    render();
  }
  if (m.t === 'hurt') { restart($('#flash'), 'on'); sfx.hurt(); navigator.vibrate?.(200); pop('Hit by ' + m.by, 'var(--red)'); }
  if (m.t === 'confirm') { sfx.hit(); pop(m.ko ? 'KO ' + m.name : `-${m.dmg} ${m.name}`, m.zone === 'head' ? 'var(--acc)' : '#fff'); }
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

function restart(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
function pop(text, color = '#fff') {
  const d = document.createElement('div'); d.className = 'pop'; d.textContent = text; d.style.color = color;
  $('#hud').append(d); setTimeout(() => d.remove(), 900);
}

// Decide what a shot at this person means
function resolve(t) {
  if (!t.team) return { note: 'No team colour' };
  if (t.team === myTeam) return { note: 'Friendly!' };
  const foes = state.players.filter(p => p.team === t.team && p.online);
  const scanned = foes.filter(p => p.sig).map(p => ({ p, s: similarity(t, p.sig) })).sort((a, b) => b.s - a.s);
  let target = scanned[0]?.s > .3 ? scanned[0].p : null;
  target ||= foes.find(p => !p.sig && p.hp > 0) || foes.find(p => p.hp > 0);
  if (!target) return { note: 'No one to hit' };
  return target.hp > 0 ? { target } : { note: target.name + ' is already out' };
}

function fire() {
  if (scanning || reloading || Date.now() - lastShot < 400) return;
  const live = solo || (state.game.phase === 'live' && me()?.hp > 0);
  if (!live) return;
  if (ammo <= 0) { sfx.empty(); return reload(); }
  lastShot = Date.now(); ammo--;
  const t = aim(look(video));
  sfx.shot(); restart($('#gun'), 'kick'); restart($('#muzzle'), 'on');
  $('#ammo').textContent = ammo;
  if (!t) return;
  if (solo) return soloHit(t);
  const r = resolve(t);
  r.target ? send({ t: 'hit', target: r.target.id, zone: t.zone }) : pop(r.note, 'var(--mute)');
}
function soloHit(t) {
  const names = Object.entries(local).filter(([, s]) => s).map(([k, s]) => [k, similarity(t, s)]).sort((a, b) => b[1] - a[1]);
  const who = names.length ? ` · player ${names[0][0] === 'red' ? 'A' : 'B'} ${Math.round(names[0][1] * 100)}%` : '';
  sfx.hit(); pop(`${t.zone} · ${t.team || 'no team'}${who}`, t.team ? `var(--${t.team})` : '#fff');
}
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
  for (let i = 0; i < 8; i++) { const d = main(look(video)); if (d?.torso) got.push(d); await wait(150); }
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

function render() {
  const g = state.game, p = me();
  $('#lobby').hidden = !!scanning || g.phase !== 'lobby';
  $('#scanlist').innerHTML = state.players.map(x =>
    `<div class="row"><b class="${x.team}-t">${esc(x.name)}${x.id === pid ? ' (you)' : ''}</b>
     <button class="btn ghost sm" data-id="${esc(x.id)}" data-view="front">Front ${x.sig?.front ? '✓' : ''}</button>
     <button class="btn ghost sm" data-id="${esc(x.id)}" data-view="back">Back ${x.sig?.back ? '✓' : ''}</button></div>`).join('');
  const hp = p?.hp ?? 100;
  $('#hptext').textContent = `${p?.name || ''} ${hp} HP`;
  $('#hp i').style.transform = `scaleX(${hp / 100})`;
  $('#sr').textContent = g.score.red; $('#sb').textContent = g.score.blue;
  if (!scanning) $('#banner').textContent =
    g.phase === 'live' && hp <= 0 ? 'You are out. Back next round.' :
    g.phase === 'countdown' ? 'Get ready!' :
    g.phase === 'roundEnd' || g.phase === 'matchEnd' ? (g.winner ? g.winner.toUpperCase() + ' WINS' : 'DRAW') : '';
}

$('#scanlist').onclick = e => { const b = e.target.closest('button'); if (b) scan(b.dataset.id, b.dataset.view); };
document.querySelectorAll('[data-solo]').forEach(b => b.onclick = () => scan(b.dataset.solo, b.dataset.view));
$('#fire').addEventListener('pointerdown', e => { e.preventDefault(); fire(); });
$('#reload').onclick = reload;

function loop() {
  const t0 = performance.now();
  if (!scanning && !document.hidden) $('#ret').classList.toggle('lock', !!aim(look(video)));
  detectMs = performance.now() - t0;
  if (ends && state.game.phase === 'live') $('#clock').textContent = clock(ends - Date.now());
  // slower phones automatically check less often
  setTimeout(loop, Math.max(120, detectMs * 2));
}
setInterval(() => send({ t: 'ping' }), 2000);
