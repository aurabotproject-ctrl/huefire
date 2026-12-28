// TV hub: owns the game state. Phones only report what they see.
import { $, esc, ID_PREFIX, makePeer, clock, count, sfx, unlockAudio } from './common.js';
import { recording, startRecording, stopRecording } from './recorder.js';

const POINTS = { head: 25, body: 10, limb: 5 }, DAMAGE = { head: 50, body: 25, limb: 15 }, KO = 50;
const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const room = sessionStorage.hfRoom ||= Array.from({ length: 4 }, () => letters[Math.random() * letters.length | 0]).join('');
const conns = {}, players = {}, streams = {}, watching = new Set();
const game = { mode: 'duel', pool: { red: 0, blue: 0 }, max: 100, phase: 'lobby', round: 0, rounds: 3, secs: 120, respawn: 0, grace: 5, night: false, ends: 0, score: { red: 0, blue: 0 }, wins: { red: 0, blue: 0 }, winner: null };
const list = () => Object.values(players);
const team = t => list().filter(p => p.team === t);
const online = () => list().filter(p => p.online);
const canStart = () => game.mode === 'duel' ? online().length === 2 : ['red', 'blue'].every(t => team(t).some(p => p.online));

const link = new URL('play.html?room=' + room, location.href).href;
$('#code').textContent = room;
$('#link').href = link;
const qr = window.qrcode(0, 'M'); qr.addData(link); qr.make();
$('#qr').innerHTML = qr.createSvgTag({ scalable: true });

const peer = makePeer(ID_PREFIX + room);
peer.on('open', () => $('#status').textContent = 'Ready. Scan to join.');
peer.on('error', e => $('#status').textContent = 'Connection problem (' + e.type + '). Refresh this page.');
peer.on('disconnected', () => peer.reconnect());
peer.on('connection', c => {
  c.on('data', m => onMessage(c, m));
  c.on('close', () => { const p = players[c.pid]; if (p && conns[c.pid] === c) { p.online = false; changed(); } });
});
peer.on('call', call => {
  const pid = call.metadata?.pid;
  call.answer();
  call.on('stream', s => { streams[pid] = { s, call }; renderVideos(); });
  call.on('close', () => { if (streams[pid]?.call === call) { delete streams[pid]; renderVideos(); } });
});

function onMessage(c, m) {
  if (m.t === 'join') {
    c.pid = String(m.pid);
    conns[c.pid] = c;
    const name = String(m.name).slice(0, 14) || 'Player';
    // Same person on a new tab or browser: give them their old record back
    if (!players[c.pid]) {
      const old = list().find(p => (!p.online || Date.now() - p.seen > 3000) &&
        (p.name.toLowerCase() === name.toLowerCase() || (game.mode === 'duel' && game.phase !== 'lobby' && !p.online)));
      if (old) {
        delete players[old.id]; conns[old.id]?.close(); delete conns[old.id]; delete streams[old.id];
        if (watching.delete(old.id)) watching.add(c.pid);
        players[c.pid] = Object.assign(old, { id: c.pid });
      }
    }
    const p = players[c.pid] ||= { id: c.pid, hp: 100, kills: 0, hits: 0, sig: null };
    p.name = name;
    if (game.phase === 'lobby' || !p.team) p.team = m.team === 'blue' ? 'blue' : 'red';
    p.online = true; p.seen = Date.now();
    // 1 v 1 players are always on opposite sides
    const rival = game.mode === 'duel' && list().find(x => x !== p && x.online);
    if (rival) p.team = rival.team === 'red' ? 'blue' : 'red';
    if (watching.has(c.pid)) c.send({ t: 'video', on: true });
    return changed();
  }
  const me = players[c.pid];
  if (!me) return;
  me.seen = Date.now();
  if (!me.online) { me.online = true; changed(); }
  if (m.t === 'scan' && players[m.id] && ['front', 'back'].includes(m.view)) {
    const p = players[m.id];
    p.sig = { ...p.sig, [m.view]: m.data };
    changed();
  }
  if (m.t === 'hit') game.mode === 'teams' ? teamHit(me, m.team, m.zone) : hit(me, players[m.target], m.zone);
}

function hit(a, b, zone) {
  if (game.phase !== 'live' || !b || !DAMAGE[zone] || a.team === b.team || a.hp <= 0 || b.hp <= 0 || Date.now() < a.safeUntil) return;
  if (Date.now() - (a.lastHit || 0) < 300) return;
  a.lastHit = Date.now();
  if (Date.now() < b.safeUntil) return conns[a.id]?.send({ t: 'note', text: b.name + ' is protected' });
  b.hp = Math.max(0, b.hp - DAMAGE[zone]);
  a.hits++;
  b.safeUntil = Date.now() + game.grace * 1000;
  game.score[a.team] += POINTS[zone];
  conns[b.id]?.send({ t: 'hurt', by: a.name });
  const ko = b.hp === 0;
  if (ko) { a.kills++; game.score[a.team] += KO; if (game.respawn) b.downUntil = Date.now() + game.respawn * 1000; }
  conns[a.id]?.send({ t: 'confirm', zone, ko, name: b.name, dmg: DAMAGE[zone] });
  feed(`<span class="${a.team}-t">${esc(a.name)}</span> ${ko ? 'knocked out' : zone === 'head' ? 'headshot' : 'hit'} <span class="${b.team}-t">${esc(b.name)}</span>`);
  sfx[ko ? 'down' : 'hit']();
  if (ko && !game.respawn && !team(b.team).some(p => p.online && p.hp > 0)) return endRound(a.team);
  changed();
}

// Teams mode: each side shares one pool of health
function teamHit(a, side, zone) {
  if (game.phase !== 'live' || !['red', 'blue'].includes(side) || !DAMAGE[zone] || side === a.team || a.hp <= 0 || game.pool[side] <= 0 || Date.now() < a.safeUntil) return;
  if (Date.now() - (a.lastHit || 0) < 300) return;
  a.lastHit = Date.now();
  if (team(side).some(p => Date.now() < p.safeUntil)) return conns[a.id]?.send({ t: 'note', text: side + ' team is protected' });
  game.pool[side] = Math.max(0, game.pool[side] - DAMAGE[zone]);
  a.hits++;
  team(side).forEach(p => p.safeUntil = Date.now() + game.grace * 1000);
  game.score[a.team] += POINTS[zone];
  const ko = game.pool[side] === 0;
  if (ko) { a.kills++; game.score[a.team] += KO; }
  team(side).forEach(p => { p.hp = Math.ceil(100 * game.pool[side] / game.max); conns[p.id]?.send({ t: 'hurt', by: a.name }); });
  conns[a.id]?.send({ t: 'confirm', zone, ko, name: side + ' team', dmg: DAMAGE[zone] });
  feed(`<span class="${a.team}-t">${esc(a.name)}</span> ${zone === 'head' ? 'headshot' : 'hit'} the <span class="${side}-t">${side} team</span>`);
  sfx[ko ? 'down' : 'hit']();
  if (ko && !game.respawn) return endRound(a.team);
  if (ko) team(side).forEach(p => p.downUntil = Date.now() + game.respawn * 1000);
  changed();
}

function feed(html) {
  const d = document.createElement('div'); d.innerHTML = html;
  $('#feed').prepend(d);
  while ($('#feed').children.length > 6) $('#feed').lastChild.remove();
}

function startRound() {
  unlockAudio();
  if (game.phase === 'matchEnd') return reset();
  if (!['lobby', 'roundEnd'].includes(game.phase)) return;
  if (game.phase === 'lobby') {
    if (!canStart()) return;
    list().forEach(p => { if (!p.online) delete players[p.id]; });
    // 1 v 1: put the two players on opposite sides
    if (game.mode === 'duel') { const [x, y] = list(); if (x.team === y.team) y.team = x.team === 'red' ? 'blue' : 'red'; }
  }
  game.max = 100 * Math.max(team('red').length, team('blue').length);
  game.pool = { red: game.max, blue: game.max };
  game.round++; game.score = { red: 0, blue: 0 };
  list().forEach(p => Object.assign(p, { hp: 100, downUntil: 0, safeUntil: 0 }));
  game.phase = 'countdown'; game.ends = Date.now() + 5000;
  $('#feed').innerHTML = '';
  changed();
}
function endRound(winner) {
  winner ||= game.score.red === game.score.blue ? null : game.score.red > game.score.blue ? 'red' : 'blue';
  if (winner) game.wins[winner]++;
  game.winner = winner;
  game.phase = 'roundEnd';
  const need = Math.floor(game.rounds / 2) + 1;
  if (game.wins.red >= need || game.wins.blue >= need || game.round >= game.rounds) {
    game.phase = 'matchEnd';
    game.winner = game.wins.red === game.wins.blue ? null : game.wins.red > game.wins.blue ? 'red' : 'blue';
  }
  // keep a few seconds of the result screen, then finish the video
  if (game.phase === 'matchEnd') setTimeout(() => { if (game.phase !== 'live') { stopRecording(); broadcast(); } }, 3000);
  sfx.go(); changed();
}
function reset() {
  Object.assign(game, { phase: 'lobby', round: 0, score: { red: 0, blue: 0 }, wins: { red: 0, blue: 0 }, winner: null });
  list().forEach(p => Object.assign(p, { hp: 100, kills: 0, hits: 0, downUntil: 0, safeUntil: 0 }));
  changed();
}

function broadcast() {
  const msg = { t: 'state', game: { ...game, left: Math.max(0, game.ends - Date.now()), rec: recording() },
    players: list().map(({ id, name, team, hp, kills, hits, sig, online, downUntil, safeUntil }) => ({ id, name, team, hp, kills, hits, sig, online, back: Math.max(0, (downUntil || 0) - Date.now()), safe: Math.max(0, (safeUntil || 0) - Date.now()) })) };
  Object.values(conns).forEach(c => c.open && c.send(msg));
}
function changed() { render(); broadcast(); }

function toggleWatch(id) {
  const on = !watching.has(id);
  on ? watching.add(id) : watching.delete(id);
  conns[id]?.send({ t: 'video', on });
  if (!on) { streams[id]?.call.close(); delete streams[id]; }
  render(); renderVideos();
}
function renderVideos() {
  const box = $('#videos');
  [...box.children].forEach(el => { if (!watching.has(el.dataset.id) || !streams[el.dataset.id]) el.remove(); });
  for (const id of watching) {
    if (!streams[id] || !players[id]) continue;
    let el = [...box.children].find(e => e.dataset.id === id);
    if (!el) {
      el = document.createElement('div'); el.dataset.id = id;
      el.innerHTML = '<video autoplay muted playsinline></video><span></span>';
      box.append(el);
    }
    el.className = 'vid' + (players[id].team === 'blue' ? ' b' : '');
    el.querySelector('span').textContent = players[id].name;
    const v = el.querySelector('video');
    if (v.srcObject !== streams[id].s) v.srcObject = streams[id].s;
  }
}

function render() {
  const lobby = game.phase === 'lobby';
  $('#lobby').hidden = !lobby; $('#match').hidden = lobby;
  for (const t of ['red', 'blue']) {
    $('#list-' + t).innerHTML = team(t).map(p =>
      `<div class="pl"><b>${esc(p.name)}</b><span class="mute">${p.online ? '' : 'offline · '}${game.mode !== 'scan' ? 'ready' : `${p.sig?.front ? 'front ✓' : 'front –'} · ${p.sig?.back ? 'back ✓' : 'back –'}`}</span></div>`).join('') || '<p class="mute">Waiting for players</p>';
    count($('#score-' + t), game.score[t]);
    $('#wins-' + t).textContent = '●'.repeat(game.wins[t]) || ' ';
  }
  $('#start').disabled = !canStart();
  $('#hint').textContent = { duel: 'Exactly two players. Any person you hit counts.', teams: 'Red and blue shirts. Each team shares health.', scan: 'Red and blue shirts. Scan each player for individual health.' }[game.mode];
  $('#roundno').textContent = `Round ${game.round} of ${game.rounds}`;
  // cards are updated in place so their bars can slide
  const box = $('#cards');
  [...box.children].forEach(el => { if (!players[el.dataset.id]) el.remove(); });
  for (const p of list()) {
    let el = [...box.children].find(e => e.dataset.id === p.id);
    if (!el) {
      el = document.createElement('div'); el.dataset.id = p.id;
      el.innerHTML = '<b class="head"></b><span class="num"></span><div class="mute"></div><div class="segbar"><u></u><i></i></div>';
      box.append(el);
    }
    if (+el.dataset.hp > p.hp) el.animate([{ transform: 'translateX(-10px)', filter: 'brightness(2.5)' }, { transform: 'translateX(8px)' }, { transform: 'none', filter: 'none' }], 400);
    el.dataset.hp = p.hp;
    el.className = `panel card ${p.team === 'blue' ? 'b' : ''} ${p.hp <= 30 ? 'low' : ''} ${p.hp ? '' : 'out'} ${watching.has(p.id) ? 'watch' : ''}`;
    el.querySelector('.head').textContent = p.name;
    count(el.querySelector('.num'), p.hp);
    el.querySelector('.mute').textContent = `${p.online ? '' : 'offline · '}${p.hits} hits · ${p.kills} KO`;
    el.querySelectorAll('.segbar *').forEach(e => e.style.transform = `scaleX(${p.hp / 100})`);
  }
  const total = game.score.red + game.score.blue;
  $('#tug i').style.transform = `scaleX(${total ? game.score.red / total : .5})`;
  const over = game.phase === 'roundEnd' || game.phase === 'matchEnd', big = $('#big');
  big.hidden = !(over || game.phase === 'countdown');
  if (over) {
    const w = game.winner;
    big.style.backgroundImage = w ? `url(img-${w}win.jpg)` : '';
    $('#bigtext').textContent = w ? (game.mode === 'duel' && team(w)[0] ? team(w)[0].name : w) + ' wins' : 'Draw';
    $('#bigtext').className = 'huge ' + (w ? w + '-t' : '');
    $('#bigsub').textContent = (game.phase === 'matchEnd' ? 'Match over' : `Round ${game.round}`) + ` · rounds ${game.wins.red} – ${game.wins.blue}`;
    $('#next').textContent = game.phase === 'matchEnd' ? 'New match' : 'Next round';
  } else big.style.backgroundImage = '';
  $('#next').hidden = !over;
}

// Bring knocked-out players back, with a grace period
function revive() {
  const now = Date.now(), due = list().filter(p => p.downUntil && now >= p.downUntil);
  if (!due.length) return;
  for (const p of due) {
    Object.assign(p, { hp: 100, downUntil: 0, safeUntil: now + game.grace * 1000 });
    if (game.mode === 'teams') game.pool[p.team] = game.max;
  }
  changed();
}

let lastCount = 0;
setInterval(() => {
  const left = game.ends - Date.now();
  if (game.phase === 'countdown') {
    const n = Math.ceil(left / 1000);
    if (n !== lastCount && n > 0) { lastCount = n; sfx.beep(); $('#bigtext').textContent = n; $('#bigtext').className = 'huge'; $('#bigsub').textContent = 'Get into position'; }
    if (left <= 0) { game.phase = 'live'; game.ends = Date.now() + game.secs * 1000; lastCount = 0; sfx.go(); changed(); }
  }
  else if (game.phase === 'live') { $('#clock').textContent = clock(left); $('#clock').classList.toggle('warn', left <= 10000); if (left <= 0) endRound(); else revive(); }
}, 100);
setInterval(() => {
  list().forEach(p => { if (p.online && Date.now() - p.seen > 7000) { p.online = false; render(); } });
  broadcast();
}, 1000);

$('#start').onclick = startRound;
$('#mode').onchange = e => { game.mode = e.target.value; changed(); };
$('#next').onclick = startRound;
$('#end').onclick = () => game.phase === 'live' && endRound();
$('#quit').onclick = () => { stopRecording(); reset(); };
$('#record').onclick = () => {
  if (recording()) stopRecording();
  else {
    if (!watching.size) list().forEach(p => toggleWatch(p.id));
    startRecording();
  }
  broadcast();
};
$('#rounds').onchange = e => game.rounds = +e.target.value;
$('#respawn').onchange = e => game.respawn = +e.target.value;
$('#grace').onchange = e => game.grace = +e.target.value;
$('#night').onchange = e => { game.night = e.target.value === '1'; changed(); };
$('#secs').onchange = e => game.secs = +e.target.value;
$('#cards').onclick = e => { const c = e.target.closest('.card'); if (c) toggleWatch(c.dataset.id); };
$('#all').onclick = () => {
  const off = list().every(p => watching.has(p.id));
  list().forEach(p => (off === watching.has(p.id)) && toggleWatch(p.id));
};
render();
