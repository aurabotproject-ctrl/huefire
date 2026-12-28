// TV recorder: draws every live view that is showing into one split-screen video
const $ = s => document.querySelector(s);
const W = 1280, H = 720, TOP = 60;
const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
const g = canvas.getContext('2d');
const TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm'];
let rec, timer, takes = 0;

function draw() {
  g.fillStyle = '#090C12'; g.fillRect(0, 0, W, H);
  g.font = '700 32px "Chakra Petch", sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
  const text = (t, x, y, color) => { g.fillStyle = color; g.fillText(t, x, y); };
  text('RED ' + $('#score-red').textContent, W * .25, TOP / 2, '#FF3B55');
  text($('#clock').textContent, W / 2, TOP / 2, '#fff');
  text('BLUE ' + $('#score-blue').textContent, W * .75, TOP / 2, '#2F8FFF');
  const views = [...$('#videos').children];
  const cols = Math.ceil(Math.sqrt(views.length)), rows = Math.ceil(views.length / (cols || 1));
  const cw = W / cols, ch = (H - TOP) / rows;
  views.forEach((el, i) => {
    const v = el.querySelector('video');
    const x = i % cols * cw, y = TOP + Math.floor(i / cols) * ch;
    if (v.videoWidth) {
      // fit the whole picture in its cell, so nothing is cropped off
      const k = Math.min(cw / v.videoWidth, ch / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
      const cx = x + cw / 2, cy = y + ch / 2;
      g.drawImage(v, cx - w / 2, cy - h / 2, w, h);
      g.strokeStyle = '#C6FF3A'; g.lineWidth = 2; g.beginPath();
      g.moveTo(cx - 14, cy); g.lineTo(cx + 14, cy); g.moveTo(cx, cy - 14); g.lineTo(cx, cy + 14); g.stroke();
      text(el.querySelector('span').textContent, cx, cy + h / 2 - 24, el.classList.contains('b') ? '#2F8FFF' : '#FF3B55');
    }
  });
}

function save(chunks, type) {
  const url = URL.createObjectURL(new Blob(chunks, { type }));
  const ext = type.includes('mp4') ? 'mp4' : 'webm', n = ++takes;
  const item = document.createElement('div'); item.className = 'panel'; item.style.marginTop = '12px';
  item.innerHTML = `<video controls playsinline style="width:100%" src="${url}"></video>
    <p><a class="btn sm" href="${url}" download="huefire-game-${n}.${ext}">Download recording ${n} (${ext.toUpperCase()})</a></p>`;
  $('#recordings').prepend(item);
}

export const recording = () => !!rec;
export function stopRecording() {
  if (!rec) return;
  clearInterval(timer); rec.stop(); rec = null;
  $('#record').textContent = 'Record';
}
export function startRecording() {
  if (!window.MediaRecorder || !canvas.captureStream) return alert('This browser cannot record. Try Chrome, Edge or Safari.');
  const type = TYPES.find(t => MediaRecorder.isTypeSupported(t));
  draw(); timer = setInterval(draw, 33);
  const chunks = [], r = rec = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 2500000 });
  r.ondataavailable = e => e.data.size && chunks.push(e.data);
  r.onstop = () => save(chunks, r.mimeType || type);
  r.start(1000);
  $('#record').textContent = '■ Stop recording';
}
// recordings live only in this tab
window.addEventListener('beforeunload', e => { if (rec || takes) e.preventDefault(); });
