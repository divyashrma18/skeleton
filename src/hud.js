const INK = 'rgb(246 240 252 / .92)';
const DIM = 'rgb(246 240 252 / .55)';
const signed = (v) => `${v < 0 ? '-' : '+'}${Math.abs(v).toFixed(1).padStart(4, '0')}`;

export class Hud {
  jaw = new Float32Array(48);
  constructor(canvas) { this.canvas = canvas; this.c = canvas.getContext('2d'); }

  resize(w, h, ratio) {
    if (this.canvas.width !== Math.round(w * ratio) || this.canvas.height !== Math.round(h * ratio)) {
      this.canvas.width = Math.round(w * ratio);
      this.canvas.height = Math.round(h * ratio);
    }
    this.c.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.c.clearRect(0, 0, w, h);
    Object.assign(this, { w, h });
  }

  line(...pts) {
    this.c.beginPath();
    pts.forEach(([x, y], i) => (i ? this.c.lineTo(x, y) : this.c.moveTo(x, y)));
    this.c.stroke();
  }

  face(at) {
    const { c } = this;
    const [brow, eyeA, eyeB, nose, mouthA, mouthB, sideA, sideB, chin] = [151, 468, 473, 1, 61, 291, 234, 454, 152].map(at);
    c.strokeStyle = DIM;
    c.lineWidth = 1;
    this.line(eyeA, eyeB);
    this.line(mouthA, mouthB);
    this.line(brow, nose, chin);
    c.setLineDash([4, 4]);
    this.line(brow, [brow[0] + (brow[0] - chin[0]) * 0.55, brow[1] + (brow[1] - chin[1]) * 0.55]);
    c.setLineDash([]);
    c.strokeStyle = INK;
    c.lineWidth = 1.3;
    for (const [x, y] of [brow, eyeA, eyeB, nose, mouthA, mouthB, sideA, sideB, chin]) c.strokeRect(x - 3.5, y - 3.5, 7, 7);
  }

  window({ x, y, w, h }) {
    const { c } = this;
    c.strokeStyle = 'rgb(246 240 252 / .72)';
    c.lineWidth = 1;
    c.strokeRect(x, y, w, h);
    c.beginPath();
    for (let i = 1; i * 15 < w; i++) for (const [e, d] of [[y, 1], [y + h, -1]]) { c.moveTo(x + i * 15, e); c.lineTo(x + i * 15, e + d * (i % 5 ? 4 : 8)); }
    for (let i = 1; i * 15 < h; i++) for (const [e, d] of [[x, 1], [x + w, -1]]) { c.moveTo(e, y + i * 15); c.lineTo(e + d * (i % 5 ? 4 : 8), y + i * 15); }
    c.stroke();
    c.strokeStyle = 'rgb(255 252 255 / .97)';
    c.lineWidth = 3;
    const o = 8, a = Math.min(22, w / 2 + o, h / 2 + o);
    for (const [cx, cy, sx, sy] of [[x - o, y - o, 1, 1], [x + w + o, y - o, -1, 1], [x - o, y + h + o, 1, -1], [x + w + o, y + h + o, -1, -1]]) {
      this.line([cx + sx * a, cy], [cx, cy], [cx, cy + sy * a]);
    }
  }

  readout(rect, r, time) {
    const { c } = this;
    const width = 104;
    let x = rect.x + rect.w + 20;
    if (x + width > this.w - 8) x = rect.x - 20 - width;
    if (x < 8) x = rect.x + rect.w - width - 14;
    const y = Math.max(16, Math.min(rect.y + 8, this.h - 190));
    this.jaw.copyWithin(0, 1);
    this.jaw[47] = r ? r.jaw / 100 : 0;
    c.strokeStyle = INK;
    c.lineWidth = 1.2;
    this.line(...Array.from(this.jaw, (j, i) => [x + (i * width) / 47, y - Math.sin(i * 0.95 + time / 160) * (1.8 + j * 9)]));
    c.font = '500 11px "SF Mono", ui-monospace, Menlo, Consolas, monospace';
    c.shadowColor = 'rgb(0 0 0 / .6)';
    c.shadowBlur = 3;
    const rows = [
      ['YAW', r ? signed(r.yaw) : '--'],
      ['PITCH', r ? signed(r.pitch) : '--'],
      ['ROLL', r ? signed(r.roll) : '--'],
      ['JAW', r ? `${Math.round(r.jaw)}%` : '--'],
      ['RANGE', r ? `${Math.round(r.range)} CM` : '--'],
      ['SIZE', `${Math.round(rect.w)}x${Math.round(rect.h)}`],
    ];
    c.fillStyle = INK;
    rows.forEach(([k, v], i) => {
      c.textAlign = 'left';
      c.fillText(k, x, y + 26 + i * 16);
      c.textAlign = 'right';
      c.fillText(v, x + width, y + 26 + i * 16);
    });
    c.shadowBlur = 0;
  }

  cursor({ x, y }) {
    const { c } = this;
    c.strokeStyle = c.fillStyle = 'rgb(255 252 255 / .97)';
    c.lineWidth = 2;
    c.beginPath(); c.arc(x, y, 12, 0, 7); c.stroke();
    c.beginPath(); c.arc(x, y, 4, 0, 7); c.fill();
  }
}
