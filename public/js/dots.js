// The moving layer of the home page. Work that runs is a stream of dots along its path; work that waits for
// the user stands still in amber; a finished task sends one green dot home. When nothing runs, nothing moves
// and nothing is drawn.
const SPEED = 74; // px a second
const GAP = 104;
const TAIL = 40;
const HOMEWARD = 1100; // ms a finished task takes

function measure(pts) {
  const at = [0];
  for (let i = 1; i < pts.length; i += 1) at.push(at[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, at, length: at.at(-1) };
}

/** The point `d` px along a line. */
function point({ pts, at }, d) {
  let lo = 0;
  let hi = at.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (at[mid] <= d) lo = mid;
    else hi = mid;
  }
  const part = (d - at[lo]) / (at[hi] - at[lo] || 1);
  return [pts[lo][0] + (pts[hi][0] - pts[lo][0]) * part, pts[lo][1] + (pts[hi][1] - pts[lo][1]) * part];
}

export class Dots {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.still = false;
    this.glow = true;
    this.streams = [];
    this.pulses = [];
    this.frame = 0;
    this.loop = this.loop.bind(this);
  }

  size(w, h) {
    const scale = Math.min(2, window.devicePixelRatio || 1);
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * scale);
    this.canvas.height = Math.round(h * scale);
    this.g.setTransform(scale, 0, 0, scale, 0, 0);
  }

  /** @param streams  [{ pts, color, head, waits, dim, shift }] */
  set(streams, { still, glow }) {
    this.still = still;
    this.glow = glow;
    this.streams = streams.map((s) => ({ ...s, line: measure(s.pts) }));
    if (still) this.draw(0);
    else this.start();
  }

  /** One green dot from the end of a path back to its beginning, then `done`. */
  pulse(pts, color, done) {
    if (this.still) return done();
    this.pulses.push({ line: measure(pts), color, from: performance.now(), done });
    return this.start();
  }

  start() {
    this.frame ||= requestAnimationFrame(this.loop);
  }

  loop(t) {
    this.frame = 0;
    if (!this.canvas.isConnected || this.still) return;
    this.draw(t);
    if (this.streams.length || this.pulses.length) this.start();
  }

  dot([x, y], r, color, alpha, glow = 0) {
    const { g } = this;
    g.globalAlpha = alpha;
    g.fillStyle = color;
    g.shadowColor = color;
    g.shadowBlur = this.glow ? glow : 0;
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fill();
    g.shadowBlur = 0;
  }

  draw(t) {
    this.g.clearRect(0, 0, this.w, this.h);
    for (const s of this.streams) {
      if (s.waits) this.drawWaiting(s, t);
      else this.drawRunning(s, t);
    }
    this.pulses = this.pulses.filter((p) => this.drawPulse(p, t));
    this.g.globalAlpha = 1;
  }

  /** Stands still just before the agent, breathing slowly. */
  drawWaiting({ line, color, dim }, t) {
    const breath = this.still ? 1 : 0.55 + 0.45 * Math.sin(t / 420);
    for (let i = 0; i < 3; i += 1) this.dot(point(line, line.length - 12 - i * 13), 2.6, color, (dim ? 0.2 : 1) * (1 - i * 0.26) * breath, 8);
  }

  drawRunning({ line, color, head, dim, shift }, t) {
    const L = line.length;
    const from = this.still ? 40 : ((t / 1000) * SPEED + shift) % GAP;
    for (let d = from; d < L; d += GAP) {
      const fade = Math.min(1, d / 30, (L - d) / 18) * (dim ? 0.2 : 1);
      if (fade <= 0) continue;
      for (let i = 9; i >= 1; i -= 1) {
        const back = d - (i * TAIL) / 9;
        if (back > 0) this.dot(point(line, back), 2.3 - i * 0.16, color, fade * 0.5 * (1 - i / 10));
      }
      this.dot(point(line, d), 2.8, head, fade, 10);
    }
  }

  drawPulse({ line, color, from, done }, t) {
    const part = (t - from) / HOMEWARD;
    if (part >= 1) {
      done();
      return false;
    }
    const d = line.length * (1 - Math.max(0, part)) ** 2;
    for (let i = 14; i >= 1; i -= 1) {
      const back = d + i * 5;
      if (back < line.length) this.dot(point(line, back), 4 - i * 0.2, color, 0.45 * (1 - i / 15));
    }
    this.dot(point(line, d), 5, color, 1, 18);
    return true;
  }
}
