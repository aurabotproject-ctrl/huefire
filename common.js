// Shared helpers
export const $ = s => document.querySelector(s);
export const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const ID_PREFIX = 'huefire-v1-';
// window.HF_PEER_OPTS lets you point at your own PeerJS server later
export const makePeer = id => new window.Peer(id, window.HF_PEER_OPTS || { debug: 1 });
export const clock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// Sounds are synthesised, so there are no audio files to load
let ac;
export function unlockAudio() { try { ac ||= new (window.AudioContext || window.webkitAudioContext)(); ac.resume(); } catch {} }
function tone(f1, f2, dur, type = 'square', vol = .15) {
  if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
  o.type = type; o.frequency.setValueAtTime(f1, t); o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + dur);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur);
}
export const sfx = {
  shot: () => tone(420, 50, .14, 'sawtooth', .3),
  hit: () => tone(900, 1500, .09),
  hurt: () => tone(180, 60, .35, 'sawtooth', .35),
  empty: () => tone(140, 120, .05),
  reload: () => tone(250, 600, .25, 'triangle'),
  beep: () => tone(660, 660, .15, 'sine', .25),
  go: () => tone(880, 1320, .5, 'square', .2),
  down: () => tone(500, 60, .8, 'triangle', .3)
};
