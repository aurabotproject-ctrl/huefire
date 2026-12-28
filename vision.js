// Person detection, shirt colour, player matching and hit zones
const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
let landmarker, last = 0;

export async function loadVision() {
  if (window.HF_DETECTOR) { landmarker = window.HF_DETECTOR; return; }
  const v = await import(CDN + '/vision_bundle.mjs');
  const files = await v.FilesetResolver.forVisionTasks(CDN + '/wasm');
  const make = delegate => v.PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numPoses: 3 });
  try { landmarker = await make('GPU'); } catch { landmarker = await make('CPU'); }
}

const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });

// Returns {poses, px, w, h}. Landmarks are converted to pixels of a small copy of the frame.
export function look(video) {
  if (!landmarker || !video.videoWidth) return null;
  const w = 480, h = Math.round(480 * video.videoHeight / video.videoWidth);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.drawImage(video, 0, 0, w, h);
  last = Math.max(last + 1, performance.now());
  const res = landmarker.detectForVideo(canvas, last);
  const poses = (res.landmarks || []).map(p => p.map(l => ({ x: l.x * w, y: l.y * h, v: l.visibility ?? 1 })));
  return { poses, px: ctx.getImageData(0, 0, w, h).data, w, h };
}

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}
function inPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
const scale = p => Math.max(dist(p[11], p[12]), dist(mid(p[11], p[12]), mid(p[23], p[24])) * .6, 8);
const torso = p => {
  const c = mid(mid(p[11], p[12]), mid(p[23], p[24]));
  return [p[11], p[12], p[24], p[23]].map(q => lerp(c, q, 1.12));
};

// Which body part is under point pt? Returns 'head' | 'body' | 'limb' | null
export function zoneAt(p, pt) {
  const s = scale(p);
  if (p[0].v > .4 && dist(pt, p[0]) < s * .42) return 'head';
  if (inPoly(pt, torso(p))) return 'body';
  const limbs = [[11,13],[13,15],[12,14],[14,16],[23,25],[25,27],[24,26],[26,28]];
  return limbs.some(([a, b]) => p[a].v > .4 && p[b].v > .4 && segDist(pt, p[a], p[b]) < s * .2) ? 'limb' : null;
}

export function hsv(r, g, b) {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, max ? d / max : 0, max / 255];
}
// 27 colour bins: 12 hues x strong/soft, plus black, grey, white
function bin(h, s, v) {
  if (v < .18) return 24;
  if (s < .2) return v > .7 ? 26 : 25;
  return (Math.floor(((h + 15) % 360) / 30) * 2) + (s > .55 ? 0 : 1);
}

function sample(f, poly) {
  const xs = poly.map(p => p.x), ys = poly.map(p => p.y);
  const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(f.w - 1, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(f.h - 1, Math.ceil(Math.max(...ys)));
  const hist = new Array(27).fill(0); let n = 0, red = 0, blue = 0;
  for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) {
    if (!inPoly({ x, y }, poly)) continue;
    const i = (y * f.w + x) * 4, [h, s, v] = hsv(f.px[i], f.px[i + 1], f.px[i + 2]);
    hist[bin(h, s, v)]++; n++;
    if (s > .45 && v > .2 && (h < 14 || h > 340)) red++;
    if (s > .4 && v > .18 && h > 195 && h < 255) blue++;
  }
  if (n < 12) return null;
  return { hist: hist.map(c => +(c / n).toFixed(3)), red: red / n, blue: blue / n };
}

export function describe(f, p) {
  const s = scale(p);
  const strip = (a, b) => [{ x: a.x - s * .12, y: a.y }, { x: a.x + s * .12, y: a.y }, { x: b.x + s * .1, y: b.y }, { x: b.x - s * .1, y: b.y }];
  const t = sample(f, torso(p));
  const legs = [[23,25],[24,26]].filter(([, k]) => p[k].v > .5).map(([a, k]) => sample(f, strip(p[a], p[k]))).filter(Boolean);
  const n = p[0];
  const head = n.v > .5 ? sample(f, [{x:n.x-s*.3,y:n.y-s*.55},{x:n.x+s*.3,y:n.y-s*.55},{x:n.x+s*.3,y:n.y-s*.1},{x:n.x-s*.3,y:n.y-s*.1}]) : null;
  return {
    team: !t ? null : t.red > .25 && t.red > t.blue ? 'red' : t.blue > .25 ? 'blue' : null,
    torso: t?.hist || null,
    legs: legs.length ? legs[0].hist.map((_, i) => legs.reduce((a, l) => a + l.hist[i], 0) / legs.length) : null,
    head: head?.hist || null
  };
}

const overlap = (a, b) => a.reduce((s, v, i) => s + Math.min(v, b[i]), 0);
// How alike is what we see (d) to a saved scan ({front, back})? 0..1
export function similarity(d, sig) {
  let best = 0;
  for (const view of [sig.front, sig.back]) {
    if (!view) continue;
    let sum = 0, weight = 0;
    for (const [part, w] of [['torso', .5], ['legs', .3], ['head', .2]])
      if (d[part] && view[part]) { sum += overlap(d[part], view[part]) * w; weight += w; }
    if (weight) best = Math.max(best, sum / weight);
  }
  return best;
}

// The person under the centre of the frame, if any
export function aim(f) {
  if (!f) return null;
  const pt = { x: f.w / 2, y: f.h / 2 };
  for (const p of f.poses) {
    const zone = zoneAt(p, pt);
    if (zone) return { zone, ...describe(f, p) };
  }
  return null;
}
// The biggest person in view (used for scanning)
export function main(f) {
  if (!f?.poses.length) return null;
  const p = f.poses.reduce((a, b) => scale(b) > scale(a) ? b : a);
  return describe(f, p);
}
