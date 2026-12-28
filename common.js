// Shared helpers
export const $ = s => document.querySelector(s);
export const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const ID_PREFIX = 'huefire-v1-';
// window.HF_PEER_OPTS lets you point at your own PeerJS server later
export const makePeer = id => new window.Peer(id, window.HF_PEER_OPTS || { debug: 1 });
export const clock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// Sounds are synthesised, so there are no audio files to load
let ac;
export function unlockAudio() {
  try {
    if (navigator.audioSession) navigator.audioSession.type = 'playback'; // iPhone: ignore the silent switch
    if (!ac || ac.state === 'closed') ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state !== 'running') ac.resume();
  } catch {}
}
function noise(dur, cutoff, vol, at = 0) {
  if (!ac) return;
  const buf = ac.createBuffer(1, ac.sampleRate * dur, ac.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
  const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  s.buffer = buf; f.type = 'lowpass'; f.frequency.value = cutoff; g.gain.value = vol;
  s.connect(f).connect(g).connect(ac.destination); s.start(ac.currentTime + at);
}
function tone(f1, f2, dur, type = 'square', vol = .15) {
  if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
  o.type = type; o.frequency.setValueAtTime(f1, t); o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + dur);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur);
}
export const sfx = {
  shot: () => { noise(.18, 3500, .7); tone(700, 60, .18, 'sawtooth', .35); },
  hit: () => tone(900, 1500, .09),
  hurt: () => { noise(.45, 600, 1); tone(150, 40, .5, 'square', .4); tone(1100, 250, .25, 'sawtooth', .2); },
  empty: () => { noise(.025, 6000, .8); noise(.02, 2500, .5, .045); }, // dry click
  // magazine out, rounds fed in, magazine seated, slide racked (fits the 1.2 s reload)
  reload: () => {
    noise(.05, 3000, .7); noise(.12, 900, .4, .06);
    for (let i = 0; i < 5; i++) noise(.03, 4500, .45, .28 + i * .08);
    noise(.09, 1200, 1, .74);
    noise(.06, 5000, .7, .96); noise(.07, 2200, 1, 1.08);
  },
  beep: () => tone(660, 660, .15, 'sine', .25),
  go: () => tone(880, 1320, .5, 'square', .2),
  down: () => tone(500, 60, .8, 'triangle', .3)
};

// Numbers roll to their new value and give a little kick
export function count(el, to) {
  if (!el || el.dataset.to === String(to)) return;
  const from = Number(el.textContent) || 0, t0 = performance.now();
  el.dataset.to = to;
  el.animate([{ transform: 'scale(1.35)', filter: 'brightness(2)' }, { transform: 'none', filter: 'none' }], 350);
  const step = now => {
    if (el.dataset.to !== String(to)) return;
    const k = Math.min(1, (now - t0) / 450);
    el.textContent = Math.round(from + (to - from) * k);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
