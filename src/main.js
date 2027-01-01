import { createTracker, Smoother } from './tracking.js';
import { FacePose, poseHand } from './pose.js';
import { Renderer, loadBones } from './render.js';
import { Windows } from './windows.js';
import { Hud } from './hud.js';

const $ = (id) => document.getElementById(id);
const HINT = 'Hold a pinch, then drag a window over your face or hand';
const testVideo = import.meta.env.DEV && new URLSearchParams(location.search).get('video');

const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true });
const windows = new Windows();
const hud = new Hud($('hud'));
const facePose = new FacePose();
const faceSmooth = new Smoother(2.5, 6);
const hands = [0, 1].map((slot) => ({ slot, smooth: new Smoother(2.5, 6), seen: -1e9 }));
let renderer, track, bones, tracked = { face: null, hands: [] };

function toast(text, ms = 3500) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('toast').classList.remove('on'), ms);
}

// ---------- per-frame tracking ----------
// Normalised landmarks -> screen pixels, origin centred, y up, z towards the camera.
// Not mirrored here; the renderer's camera and toScreen() do that.
function toStage(points) {
  const { vw, vh } = renderer.stage;
  const out = new Float32Array(points.length * 3);
  points.forEach((p, i) => out.set([(p.x - 0.5) * vw, (0.5 - p.y) * vh, -p.z * vw], i * 3));
  return out;
}
const toScreen = (p, i) => [renderer.stage.w / 2 - p[i * 3], renderer.stage.h / 2 - p[i * 3 + 1]];
const gap = (p, a, b, depth = 1) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], (p[a * 3 + 2] - p[b * 3 + 2]) * depth);

// Keeps each physical hand in the same slot, by nearest wrist.
function assignHands(found, now) {
  const free = new Set(hands);
  const result = [];
  for (const h of found) {
    const cost = (s) => (now - s.seen < 400 ? Math.hypot(h.raw[0] - s.at[0], h.raw[1] - s.at[1]) : 1e6 + s.slot);
    const slot = [...free].sort((a, b) => cost(a) - cost(b))[0];
    if (!slot) break;
    free.delete(slot);
    if (now - slot.seen > 400) { slot.smooth.reset(); slot.right = 0; slot.pinching = false; }
    slot.seen = now;
    slot.at = [h.raw[0], h.raw[1]];
    result.push([slot, h]);
  }
  return result;
}

function process(now) {
  const { face, hands: found } = track(video, now);
  const focal = renderer.stage.vw * 0.8;
  tracked = { face: null, points: null, hands: [], focal };
  if (face) {
    const raw = toStage(face.points);
    const p = faceSmooth.push(raw, now, gap(raw, 234, 454));
    facePose.update(p, face.jaw, focal, bones.hinge);
    tracked.face = facePose;
    tracked.points = p;
  } else faceSmooth.reset();

  // The detector sometimes reports one hand twice; keep the first.
  const seen = found.map((f) => ({ ...f, raw: toStage(f.points) }))
    .filter((h, i, all) => !all.slice(0, i).some((o) => Math.hypot(h.raw[0] - o.raw[0], h.raw[1] - o.raw[1]) < gap(o.raw, 0, 9) * 0.5));
  for (const [slot, h] of assignHands(seen, now)) {
    const unit = gap(h.raw, 0, 9);
    const p = slot.smooth.push(h.raw, now, unit);
    // Vote on handedness so one bad frame cannot flip the hand.
    slot.right = Math.max(-8, Math.min(8, slot.right + (h.label === 'Right' ? 1 : -1)));
    const pose = poseHand(p, slot.right > 0, bones.hand);
    tracked.hands.push(pose);
    const pinch = gap(h.raw, 4, 8, 0.5) / unit;
    // Fast motion blurs the fingertips, so a pinch only ends after staying open a moment.
    if (pinch < (slot.pinching ? 0.52 : 0.27)) { slot.pinching = true; slot.closed = now; }
    else if (now - slot.closed > 160) slot.pinching = false;
    if (slot.pinching && slot.closed < now) continue;
    if (slot.pinching) {
      const [a, b] = [toScreen(p, 4), toScreen(p, 8)];
      windows.down(slot.slot, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, now);
    } else windows.up(slot.slot);
  }
}

let lastFrame = -1;
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  if (video.readyState < 2) return;
  renderer.resize(innerWidth, innerHeight);
  // The picture and the bones always come from the same video frame.
  if (video.currentTime !== lastFrame) {
    lastFrame = video.currentTime;
    process(now);
  }
  windows.expire(now);
  renderer.draw(tracked.face, tracked.hands, tracked.focal, windows.list);
  const { w, h, ratio } = renderer.stage;
  hud.resize(w, h, ratio);
  if (tracked.points) hud.face((i) => toScreen(tracked.points, i));
  windows.list.forEach((r) => hud.window(r));
  if (windows.active) hud.readout(windows.active, tracked.face?.readout, now);
  for (const p of windows.pointers.values()) if (p.rect) hud.cursor(p);
  recorder?.paint();
}

// ---------- recording ----------
let recorder = null;
function toggleRecording() {
  if (recorder) return recorder.stop();
  const canvas = document.createElement('canvas');
  canvas.width = $('view').width & ~1;
  canvas.height = $('view').height & ~1;
  const c = canvas.getContext('2d');
  // Frames are pushed by hand; a fixed capture rate drops every other one.
  const stream = canvas.captureStream(0);
  const paint = () => {
    [$('view'), $('hud')].forEach((s) => c.drawImage(s, 0, 0, canvas.width, canvas.height));
    stream.getVideoTracks()[0].requestFrame();
  };
  const type = ['video/mp4;codecs=avc1.640033', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  const media = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 16e6 });
  const chunks = [];
  media.ondataavailable = (e) => chunks.push(e.data);
  media.onstop = () => {
    const url = URL.createObjectURL(new Blob(chunks, { type }));
    const ext = type.includes('mp4') ? 'mp4' : 'webm';
    Object.assign(document.createElement('a'), { href: url, download: `xray-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${ext}` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast('Recording saved to your downloads');
  };
  media.start(1000);
  paint();
  recorder = { paint, stop() { recorder = null; media.stop(); $('record').classList.remove('on'); $('record').setAttribute('aria-label', 'Record video'); } };
  $('record').classList.add('on');
  $('record').setAttribute('aria-label', 'Stop recording');
  toast('Recording. Press again to stop');
}

// ---------- camera ----------
async function openCamera(deviceId) {
  if (testVideo) {
    Object.assign(video, { crossOrigin: 'anonymous', src: testVideo, loop: true });
  } else {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...(deviceId && { deviceId: { exact: deviceId } }) },
    });
    video.srcObject?.getTracks().forEach((t) => t.stop());
    video.srcObject = stream;
  }
  await video.play();
}

async function switchCamera() {
  const cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  if (cameras.length < 2) return toast('Only one camera found');
  const current = video.srcObject?.getVideoTracks()[0].getSettings().deviceId;
  const next = cameras[(cameras.findIndex((d) => d.deviceId === current) + 1) % cameras.length];
  try {
    await openCamera(next.deviceId);
    toast(next.label || 'Camera switched');
  } catch {
    toast('Could not open that camera');
  }
}

function explain(error) {
  if (error.name === 'NotAllowedError') return 'Camera access is blocked. Allow it in the address bar, then try again.';
  if (error.name === 'NotFoundError') return 'No camera found. Connect one, then try again.';
  if (error.name === 'NotReadableError') return 'Another app is using the camera. Close it, then try again.';
  return `Could not start: ${error.message}`;
}

async function start() {
  $('go').disabled = true;
  $('message').textContent = 'Starting…';
  try {
    [bones, track] = await Promise.all([bones ?? loadBones(), track ?? createTracker(), openCamera()]);
    if (!renderer) {
      renderer = new Renderer($('view'), video, bones);
      requestAnimationFrame(loop);
    }
    $('start').hidden = true;
    toast(HINT, 6000);
  } catch (error) {
    console.error(error);
    $('message').textContent = explain(error);
    $('go').disabled = false;
  }
}

// ---------- controls ----------
const clear = () => { windows.clear(); toast(HINT); };
const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
const help = () => toast('Pinch empty space to draw a window. Pinch inside one to move it. Mouse works too; double-click removes one.', 7000);
const actions = { record: toggleRecording, clear, camera: switchCamera, full: fullscreen, help };
for (const [id, run] of Object.entries(actions)) $(id).onclick = run;
$('go').onclick = start;
window.xrayReady = true;
const keys = { r: 'record', c: 'clear', v: 'camera', f: 'full', '?': 'help' };
addEventListener('keydown', (e) => { if (renderer && !e.metaKey && !e.ctrlKey && !e.repeat) actions[keys[e.key.toLowerCase()]]?.(); });

const surface = $('hud');
surface.onpointerdown = (e) => { surface.setPointerCapture(e.pointerId); windows.down('mouse', e.clientX, e.clientY, performance.now(), 0); };
surface.onpointermove = (e) => windows.move('mouse', e.clientX, e.clientY, performance.now());
surface.onpointerup = surface.onpointercancel = () => windows.up('mouse');
surface.ondblclick = (e) => { const r = windows.hit(e.clientX, e.clientY); if (r) windows.remove(r); };

if (import.meta.env.DEV) window.__xray = { windows, video, get tracked() { return tracked; } };
