// Bakes BodyParts3D STL files into public/models/bones.{json,bin}.
// Usage: node tools/bake-bones.mjs <folder with FMAxxxxx.stl files>
//
// Skull and jaw: centimetres, Y up, facing +Z, origin midway between the eyes.
// Hand bones: each in its own joint frame, x = towards the thumb, y = along the
// bone from proximal to distal joint, z = towards the palm side.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';

const src = process.argv[2];
if (!src) throw new Error('Pass the folder that holds the STL files');
await MeshoptSimplifier.ready;
const parts = JSON.parse(readFileSync(new URL('./parts.json', import.meta.url)));

const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const mul = (a, s) => a.map((v) => v * s);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(...a);
const norm = (a) => mul(a, 1 / len(a));
const reject = (a, axis) => norm(sub(a, mul(axis, dot(a, axis))));
const mean = (ps) => mul(ps.reduce(add, [0, 0, 0]), 1 / ps.length);

function load(fma, ratio) {
  const b = readFileSync(join(src, `${fma}.stl`));
  const n = b.readUInt32LE(80);
  const seen = new Map();
  const pts = [];
  let idx = [];
  for (let t = 0; t < n; t++) {
    const tri = [];
    for (let c = 0; c < 3; c++) {
      const o = 84 + t * 50 + 12 + c * 12;
      const x = b.readFloatLE(o), y = b.readFloatLE(o + 4), z = b.readFloatLE(o + 8);
      const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      if (!seen.has(key)) { seen.set(key, pts.length); pts.push([x / 10, z / 10, -y / 10]); }
      tri.push(seen.get(key));
    }
    if (new Set(tri).size === 3) idx.push(...tri);
  }
  if (ratio < 1) {
    const target = Math.floor((idx.length * ratio) / 3) * 3;
    [idx] = MeshoptSimplifier.simplify(new Uint32Array(idx), new Float32Array(pts.flat()), 3, target, 0.01);
    const map = new Map(), kept = [];
    idx = Array.from(idx, (i) => { if (!map.has(i)) { map.set(i, kept.length); kept.push(pts[i]); } return map.get(i); });
    return { pts: kept, idx };
  }
  return { pts, idx };
}

function normals(pts, idx, rounds) {
  const acc = pts.map(() => [0, 0, 0]);
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
    const f = cross(sub(pts[b], pts[a]), sub(pts[c], pts[a]));
    for (const v of [a, b, c]) acc[v] = add(acc[v], f);
  }
  let out = acc.map((v) => (len(v) > 0 ? norm(v) : [0, 0, 1]));
  // Relax over neighbours: scan noise otherwise sparkles in the rim shader.
  for (let k = 0; k < rounds; k++) {
    const next = out.map((v) => mul(v, 2));
    for (let i = 0; i < idx.length; i += 3) for (let j = 0; j < 3; j++) {
      const a = idx[i + j], b = idx[i + ((j + 1) % 3)];
      next[a] = add(next[a], out[b]);
      next[b] = add(next[b], out[a]);
    }
    out = next.map((v, i) => (len(v) > 1e-6 ? norm(v) : out[i]));
  }
  return out;
}

const chunks = [];
let offset = 0;
function emit(typed) {
  const at = offset;
  const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
  const pad = Buffer.alloc((4 - (buf.length % 4)) % 4);
  chunks.push(buf, pad);
  offset += buf.length + pad.length;
  return at;
}
// Normals are packed as four signed bytes; the fourth marks teeth.
function pack(meshes) {
  const pts = [], nrm = [], idx = [];
  for (const m of meshes) {
    const base = pts.length;
    for (const p of m.pts) pts.push(p);
    for (const p of normals(m.pts, m.idx, m.rounds ?? 1)) nrm.push([...p, m.tissue === 'tooth' ? 1 : 0]);
    for (const i of m.idx) idx.push(i + base);
  }
  return {
    vertices: pts.length,
    indices: idx.length,
    position: emit(new Float32Array(pts.flat())),
    normal: emit(new Int8Array(nrm.flatMap((v) => v.map((c) => Math.round(c * 127))))),
    index: emit(new Uint32Array(idx)),
  };
}

// ---------- skull ----------
const skull = parts.filter((p) => p[3] === 'skull').map(([fma, name, tissue]) => ({ name, tissue, rounds: tissue === 'tooth' ? 1 : 4, ...load(fma, tissue === 'tooth' ? 0.35 : 0.55) }));
const mandible = skull.find((m) => m.name === 'Mandible');
const ext = (pts, a, f) => pts.reduce((m, p) => f(m, p[a]), f === Math.min ? Infinity : -Infinity);
const eye = [0, ext(mandible.pts, 1, Math.min) + 9.65, ext(mandible.pts, 2, Math.max) - 0.78];
for (const m of skull) m.pts = m.pts.map((p) => sub(p, eye));
const zMin = ext(mandible.pts, 2, Math.min), zMax = ext(mandible.pts, 2, Math.max);
const rear = mandible.pts.filter((p) => p[2] < zMin + (zMax - zMin) * 0.25);
const top = ext(rear, 1, Math.max);
const condyle = mean(rear.filter((p) => p[1] > top - 0.4));
const isJaw = (m) => m.name === 'Mandible' || / lower /.test(m.name);
const out = {
  skull: pack(skull.filter((m) => !isJaw(m))),
  jaw: pack(skull.filter(isJaw)),
  hinge: [0, condyle[1], condyle[2]],
  chin: [0, ext(mandible.pts, 1, Math.min), zMax],
  hand: {},
};

// ---------- hand ----------
const hand = Object.fromEntries(parts.filter((p) => p[3] === 'hand').map(([fma, name]) => [name.toLowerCase(), load(fma, 1)]));
const fingers = ['thumb', 'index finger', 'middle finger', 'ring finger', 'little finger'];
const ordinal = ['first', 'second', 'third', 'fourth', 'fifth'];
const chain = fingers.map((f, i) => [
  hand[`right ${ordinal[i]} metacarpal bone`],
  hand[`proximal phalanx of right ${f}`],
  ...(i ? [hand[`middle phalanx of right ${f}`]] : []),
  hand[`distal phalanx of right ${f}`],
]);
const carpals = Object.entries(hand).filter(([n]) => !/phalanx|metacarpal/.test(n)).map(([, m]) => m);
const carpalMid = mean(carpals.map((m) => mean(m.pts)));

function longAxis(pts) {
  const c = mean(pts);
  let v = [0.1, 1, 0.1];
  for (let k = 0; k < 60; k++) {
    let next = [0, 0, 0];
    for (const p of pts) { const d = sub(p, c); next = add(next, mul(d, dot(d, v))); }
    v = norm(next);
  }
  return v;
}
// Joint centres, walking each finger outwards from the carpus.
const joints = chain.map((bones) => {
  let near = carpalMid;
  const ends = bones.map((m) => {
    let ax = longAxis(m.pts);
    if (dot(sub(mean(m.pts), near), ax) < 0) ax = mul(ax, -1);
    const t = m.pts.map((p) => dot(p, ax));
    const lo = Math.min(...t), hi = Math.max(...t), cut = (hi - lo) * 0.08;
    const a = mean(m.pts.filter((_, i) => t[i] < lo + cut));
    const b = mean(m.pts.filter((_, i) => t[i] > hi - cut));
    near = b;
    return [a, b];
  });
  const js = [ends[0][0]];
  for (let i = 1; i < ends.length; i++) js.push(mul(add(ends[i - 1][1], ends[i][0]), 0.5));
  js.push(ends.at(-1)[1]);
  return js;
});

// Palm frame of the right hand. The wrist landmark sits at the proximal carpus.
const mid = joints[2][1];
const up0 = norm(sub(mid, carpalMid));
const low = Math.min(...carpals.flatMap((m) => m.pts.map((p) => dot(p, up0))));
const wrist = add(carpalMid, mul(up0, low - dot(carpalMid, up0)));
const up = norm(sub(mid, wrist));
const side = reject(sub(joints[1][1], joints[4][1]), up);
const back = cross(side, up);
const palmLen = len(sub(mid, wrist));
const palmWidth = Math.abs(dot(sub(joints[1][1], joints[4][1]), side));
const palmLocal = (p) => { const d = sub(p, wrist); return [dot(d, side) / palmWidth, dot(d, up) / palmLen, dot(d, back) / palmLen]; };
out.hand.palmLength = palmLen;
// CMC joints in normalised palm coordinates; MediaPipe has no landmark for them.
out.hand.cmc = joints.map((j) => palmLocal(j[0]));
out.hand.carpals = pack(carpals.map((m) => ({ pts: m.pts.map(palmLocal), idx: m.idx })));
out.hand.bones = [];
chain.forEach((bones, f) => bones.forEach((m, b) => {
  const a = joints[f][b], z = joints[f][b + 1];
  const y = norm(sub(z, a));
  const ref = f === 0 ? back : side;
  const x = reject(ref, y);
  const n = f === 0 ? cross(y, x) : cross(x, y);
  const pts = m.pts.map((p) => { const d = sub(p, a); return [dot(d, x), dot(d, y), dot(d, n)]; });
  out.hand.bones.push({ finger: f, segment: b, length: len(sub(z, a)), ...pack([{ pts, idx: m.idx }]) });
}));

const dir = new URL('../public/models/', import.meta.url);
writeFileSync(new URL('bones.bin', dir), Buffer.concat(chunks));
writeFileSync(new URL('bones.json', dir), JSON.stringify(out));
console.log('triangles: skull', out.skull.indices / 3, 'jaw', out.jaw.indices / 3, '| MB', (offset / 1e6).toFixed(2));
console.log('hinge', out.hinge, 'chin', out.chin);
console.log('palm', palmLen.toFixed(2), palmWidth.toFixed(2), 'segment lengths', out.hand.bones.map((b) => `${b.finger}.${b.segment}:${b.length.toFixed(1)}`).join(' '));
console.log('palmar·anterior', back[2].toFixed(2), 'cmc', out.hand.cmc.map((c) => c.map((v) => v.toFixed(2)).join('/')).join('  '));
