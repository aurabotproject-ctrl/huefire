// TV hub: owns the game state. Phones only report what they see.
import { $, esc, ID_PREFIX, makePeer, clock, sfx, unlockAudio } from './common.js';

const POINTS = { head: 25, body: 10, limb: 5 }, DAMAGE = { head: 50, body: 25, limb: 15 }, KO = 50;
const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const room = sessionStorage.hfRoom ||= Array.from({ length: 4 }, () => letters[Math.random() * letters.length | 0]).join('');
const conns = {}, players = {}, streams = {}, watching = new Set();
const game = { phase: 'lobby', round: 0, rounds: 3, secs: 120, ends: 0, score: { red: 0, blue: 0 }, wins: { red: 0, blue: 0 }, winner: null };
const list = () => Object.values(players);
const team = t => list().filter(p => p.team === t);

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
    const p = players[c.pid] ||= { id: c.pid, hp: 100, kills: 0, hits: 0, sig: null };
    p.name = String(m.name).slice(0, 14) || 'Player';
    if (game.phase === 'lobby' || !p.team) p.team = m.team === 'blue' ? 'blue' : 'red';
    p.online = true; p.seen = Date.now();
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
  if (m.t === 'hit') hit(me, players[m.target], m.zone);
}

function hit(a, b, zone) {
  if (game.phase !== 'live' || !b || !DAMAGE[zone] || a.team === b.team || a.hp <= 0 || b.hp <= 0) return;
  if (Date.now() - (a.lastHit || 0) < 300) return;
  a.lastHit = Date.now();
  b.hp = Math.max(0, b.hp - DAMAGE[zone]);
  a.hits++;
  game.score[a.team] += POINTS[zone];
  conns[b.id]?.send({ t: 'hurt', by: a.name });
  const ko = b.hp === 0;
  if (ko) { a.kills++; game.score[a.team] += KO; }
  conns[a.id]?.send({ t: 'confirm', zone, ko, name: b.name, dmg: DAMAGE[zone] });
  feed(`<span class="${a.team}-t">${esc(a.name)}</span> ${ko ? 'knocked out' : zone === 'head' ? 'headshot' : 'hit'} <span class="${b.team}-t">${esc(b.name)}</span>`);
  sfx[ko ? 'down' : 'hit']();
  if (ko && !team(b.team).some(p => p.online && p.hp > 0)) return endRound(a.team);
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
  game.round++; game.score = { red: 0, blue: 0 };
  list().forEach(p => p.hp = 100);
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
  sfx.go(); changed();
}
function reset() {
  Object.assign(game, { phase: 'lobby', round: 0, score: { red: 0, blue: 0 }, wins: { red: 0, blue: 0 }, winner: null });
  list().forEach(p => Object.assign(p, { hp: 100, kills: 0, hits: 0 }));
  changed();
}

function broadcast() {
  const msg = { t: 'state', game: { ...game, left: Math.max(0, game.ends - Date.now()) },
    players: list().map(({ id, name, team, hp, kills, hits, sig, online }) => ({ id, name, team, hp, kills, hits, sig, online })) };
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
      `<div class="pl"><b>${esc(p.name)}</b><span class="mute">${p.online ? '' : 'offline · '}${p.sig?.front ? 'front ✓' : 'front –'} · ${p.sig?.back ? 'back ✓' : 'back –'}</span></div>`).join('') || '<p class="mute">Waiting for players</p>';
    $('#score-' + t).textContent = game.score[t];
    $('#wins-' + t).textContent = '●'.repeat(game.wins[t]) || ' ';
  }
  $('#start').disabled = !(team('red').length && team('blue').length);
  $('#roundno').textContent = `Round ${game.round} of ${game.rounds}`;
  $('#cards').innerHTML = list().map(p =>
    `<div class="panel card ${p.team === 'blue' ? 'b' : ''} ${p.hp ? '' : 'out'} ${watching.has(p.id) ? 'watch' : ''}" data-id="${esc(p.id)}">
      <b class="head">${esc(p.name)}</b><div class="mute">${p.online ? p.hp + ' HP' : 'offline'} · ${p.hits} hits · ${p.kills} KO</div>
      <div class="bar"><i style="transform:scaleX(${p.hp / 100})"></i></div></div>`).join('');
  const over = game.phase === 'roundEnd' || game.phase === 'matchEnd', big = $('#big');
  big.hidden = !(over || game.phase === 'countdown');
  if (over) {
    const w = game.winner;
    big.style.backgroundImage = w ? `url(img-${w}win.jpg)` : '';
    $('#bigtext').textContent = w ? w + ' wins' : 'Draw';
    $('#bigtext').className = 'huge ' + (w ? w + '-t' : '');
    $('#bigsub').textContent = (game.phase === 'matchEnd' ? 'Match over' : `Round ${game.round}`) + ` · rounds ${game.wins.red} – ${game.wins.blue}`;
    $('#next').textContent = game.phase === 'matchEnd' ? 'New match' : 'Next round';
  } else big.style.backgroundImage = '';
  $('#next').hidden = !over;
}

let lastCount = 0;
setInterval(() => {
  const left = game.ends - Date.now();
  if (game.phase === 'countdown') {
    const n = Math.ceil(left / 1000);
    if (n !== lastCount && n > 0) { lastCount = n; sfx.beep(); $('#bigtext').textContent = n; $('#bigtext').className = 'huge'; $('#bigsub').textContent = 'Get into position'; }
    if (left <= 0) { game.phase = 'live'; game.ends = Date.now() + game.secs * 1000; lastCount = 0; sfx.go(); changed(); }
  }
  else if (game.phase === 'live') { $('#clock').textContent = clock(left); if (left <= 0) endRound(); }
}, 100);
setInterval(() => {
  list().forEach(p => { if (p.online && Date.now() - p.seen > 7000) { p.online = false; render(); } });
  broadcast();
}, 1000);

$('#start').onclick = startRound;
$('#next').onclick = startRound;
$('#end').onclick = () => game.phase === 'live' && endRound();
$('#quit').onclick = reset;
$('#rounds').onchange = e => game.rounds = +e.target.value;
$('#secs').onchange = e => game.secs = +e.target.value;
$('#cards').onclick = e => { const c = e.target.closest('.card'); if (c) toggleWatch(c.dataset.id); };
$('#all').onclick = () => {
  const off = list().every(p => watching.has(p.id));
  list().forEach(p => (off === watching.has(p.id)) && toggleWatch(p.id));
};
render();
