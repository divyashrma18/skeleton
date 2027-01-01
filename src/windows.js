import { MAX_WINDOWS } from './render.js';

const HOLD = 130; // ms a pinch must last before it counts
const GRACE = 220; // ms a pinch survives lost tracking
const MIN = 44; // smaller drags are treated as accidents

// Owns the X-ray windows. Pinches and the mouse both arrive as named pointers.
export class Windows {
  list = [];
  pointers = new Map();
  active = null;

  hit(x, y) {
    return this.list.findLast((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
  }

  down(id, x, y, now, hold = HOLD) {
    const p = this.pointers.get(id);
    if (p) return this.move(id, x, y, now);
    this.pointers.set(id, { x, y, x0: x, y0: y, since: now, seen: now, hold });
  }

  move(id, x, y, now) {
    const p = this.pointers.get(id);
    if (!p) return;
    p.seen = now;
    p.x = x;
    p.y = y;
    if (!p.rect) {
      if (now - p.since < p.hold) return;
      const held = this.hit(p.x0, p.y0);
      const taken = held && [...this.pointers.values()].some((o) => o.rect === held);
      if (held && !taken) {
        Object.assign(p, { rect: held, grab: [p.x0 - held.x, p.y0 - held.y] });
      } else {
        p.rect = { x: p.x0, y: p.y0, w: 0, h: 0 };
        this.list.push(p.rect);
        if (this.list.length > MAX_WINDOWS) this.list.shift();
      }
    }
    this.active = p.rect;
    if (p.grab) {
      p.rect.x = x - p.grab[0];
      p.rect.y = y - p.grab[1];
    } else {
      Object.assign(p.rect, { x: Math.min(x, p.x0), y: Math.min(y, p.y0), w: Math.abs(x - p.x0), h: Math.abs(y - p.y0) });
    }
  }

  up(id) {
    const p = this.pointers.get(id);
    this.pointers.delete(id);
    if (p?.rect && !p.grab && (p.rect.w < MIN || p.rect.h < MIN)) this.remove(p.rect);
  }

  expire(now) {
    for (const [id, p] of this.pointers) if (id !== 'mouse' && now - p.seen > GRACE) this.up(id);
  }

  remove(rect) {
    this.list = this.list.filter((r) => r !== rect);
    if (this.active === rect) this.active = this.list.at(-1) ?? null;
  }

  clear() {
    this.list = [];
    this.active = null;
    this.pointers.clear();
  }
}
