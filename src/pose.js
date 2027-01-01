import { Matrix4, Quaternion, Vector3 } from 'three';
import { CANONICAL } from './canonical-face.js';

const V = (p, i) => new Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
const deg = 180 / Math.PI;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ---------- face ----------
const canon = CANONICAL.map(([i, x, y, z]) => [i, new Vector3(x, y, z)]);
const canonMid = canon.reduce((s, [, p]) => s.add(p), new Vector3()).divideScalar(canon.length);
const canonSpread = canon.reduce((s, [, p]) => s + p.distanceToSquared(canonMid), 0);
// Where the skull (origin between the eyes) sits in the canonical face.
const SEAT = new Vector3(0, 2.62, 3.75);
const SKULL_SCALE = new Vector3(1.17, 1.22, 1.15);

// Best rotation, scale and position taking the canonical face to the tracked one
// (Horn's quaternion method; the dominant eigenvector comes from power iteration).
export function fitFace(p) {
  const mid = canon.reduce((s, [i]) => s.add(V(p, i)), new Vector3()).divideScalar(canon.length);
  const m = new Float64Array(9);
  let spread = 0;
  for (const [i, c] of canon) {
    const a = c.clone().sub(canonMid).toArray();
    const b = V(p, i).sub(mid);
    spread += b.lengthSq();
    b.toArray().forEach((bv, k) => a.forEach((av, j) => { m[j * 3 + k] += av * bv; }));
  }
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = m;
  const n = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, yy - xx - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, zz - xx - yy],
  ];
  const shift = Math.sqrt(m.reduce((s, v) => s + v * v, 0)) * 2;
  let q = [1, 0.01, 0.01, 0.01];
  for (let k = 0; k < 80; k++) {
    const r = n.map((row, i) => row.reduce((s, v, j) => s + v * q[j], shift * q[i]));
    const l = Math.hypot(...r);
    q = r.map((v) => v / l);
  }
  const rotation = new Quaternion(q[1], q[2], q[3], q[0]);
  const scale = Math.sqrt(spread / canonSpread);
  const position = mid.sub(canonMid.clone().applyQuaternion(rotation).multiplyScalar(scale));
  return { rotation, scale, position };
}

export class FacePose {
  fit = new Vector3(1, 1, 1);
  update(p, jaw, focal, hinge) {
    const { rotation, scale, position } = fitFace(p);
    const inverse = rotation.clone().invert();
    const local = (i) => V(p, i).sub(position).applyQuaternion(inverse).divideScalar(scale);
    // Slowly learn this person's proportions, only from calm frontal frames.
    const f = new Vector3(0, 0, 1).applyQuaternion(rotation);
    if (jaw < 0.06 && f.z > 0.93) {
      const w = clamp((local(454).x - local(234).x) / 15.33, 0.85, 1.15);
      const h = clamp((local(168).y - local(152).y) / 12.67, 0.85, 1.15);
      this.fit.x += (w - this.fit.x) * 0.06;
      this.fit.y += (h - this.fit.y) * 0.06;
    }
    const size = SKULL_SCALE.clone().multiply(this.fit);
    this.skull = new Matrix4().compose(position, rotation, new Vector3(scale, scale, scale))
      .multiply(new Matrix4().compose(SEAT, new Quaternion(), size));
    const open = clamp(jaw / 0.75, 0, 1);
    this.jaw = this.skull.clone()
      .multiply(new Matrix4().makeTranslation(hinge[0], hinge[1] - open * 0.35, hinge[2] + open * 0.7))
      .multiply(new Matrix4().makeRotationX(open * 0.42))
      .multiply(new Matrix4().makeTranslation(-hinge[0], -hinge[1], -hinge[2]));
    this.anchor = new Vector3().setFromMatrixPosition(this.skull);
    const u = new Vector3(0, 1, 0).applyQuaternion(rotation);
    this.readout = {
      yaw: Math.atan2(f.x, f.z) * deg,
      pitch: -Math.asin(clamp(f.y, -1, 1)) * deg,
      roll: Math.atan2(-u.x, u.y) * deg,
      jaw: open * 100,
      range: focal / scale,
    };
  }
}

// ---------- hand ----------
const basis = (x, y, z, at) => new Matrix4().makeBasis(x, y, z).setPosition(at);
const reject = (v, axis) => v.clone().addScaledVector(axis, -v.dot(axis)).normalize();

// Returns one matrix per bone plus one for the carpals, matching tools/bake-bones.mjs.
export function poseHand(p, isRight, data) {
  const at = (i) => V(p, i);
  const chirality = isRight ? 1 : -1;
  const wrist = at(0);
  const upRaw = at(9).sub(wrist);
  const palm = upRaw.length();
  const up = upRaw.clone().normalize();
  const across = at(5).sub(at(17));
  const side = reject(across, up);
  const palmar = side.clone().cross(up).multiplyScalar(chirality);
  const size = palm / data.palmLength;
  const width = Math.max(Math.abs(across.dot(side)), palm * 0.4);
  const palmMatrix = basis(side.clone().multiplyScalar(width), up.clone().multiplyScalar(palm), palmar.clone().multiplyScalar(palm), wrist);
  const cmc = (f) => (f ? new Vector3(...data.cmc[f]).applyMatrix4(palmMatrix) : at(1));

  const bones = data.bones.map(({ finger, segment, length }) => {
    const first = finger * 4 + 1;
    const a = segment === 0 ? cmc(finger) : at(first + segment - (finger ? 1 : 0));
    const b = at(first + segment + (finger ? 0 : 1));
    // The tip landmark is on the skin; bone stops a little short of it.
    if (segment === (finger ? 3 : 2)) b.lerp(a, 0.12);
    const along = b.sub(a);
    const l = along.length();
    const y = along.divideScalar(l || 1);
    const x = reject(finger ? side : palmar, y);
    const n = (finger ? x.clone().cross(y) : y.clone().cross(x)).multiplyScalar(chirality);
    // Foreshortened segments keep most of their thickness.
    return basis(x.multiplyScalar(size), y.multiplyScalar(l / length), n.multiplyScalar(size), a);
  });
  return { palm, bones, carpals: palmMatrix };
}

