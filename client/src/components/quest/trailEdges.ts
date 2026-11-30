/* eslint-disable @typescript-eslint/no-explicit-any */
// Quest Trail art (ENH-39): the small things along the trail's edges and on the water. Pebbles on the trail's rim,
// grass (or snow lumps in winter) just outside it, and sparkles on the streams. They have their own random numbers, so
// nothing else on the map moves; each kind is one path (the sparkles a few each), so a whole map costs a handful of
// elements.

interface Pt { x: number; y: number }
interface Stream { fy: (x: number) => number }
export interface Edges {
  /** Pebbles on the trail's rim: their shade, then the stones */
  pebShade: string; pebbles: string;
  /** Grass tufts outside the rim, one path per colour */
  tufts: { c: string; d: string }[];
  /** Snow lumps (winter worlds) instead of grass: shade, then the snow */
  lumpShade: string; lumps: string;
  /** Sparkles on the water: 4-point stars that twinkle */
  /** Each sparkle's star, its middle and size (it twinkles in a box of its own, trailArt.ts) and its timing */
  sparks: { d: string; x: number; y: number; r: number; dur: string; begin: string }[];
}

const f1 = (v: number) => Math.round(v * 10) / 10;
/** An ellipse turned `ang` radians, as a path */
const ell = (x: number, y: number, rx: number, ry: number, ang = 0) => {
  const c = Math.cos(ang), s = Math.sin(ang), deg = f1((ang * 180) / Math.PI);
  return `M${f1(x - rx * c)},${f1(y - rx * s)}A${f1(rx)} ${f1(ry)} ${deg} 1 0 ${f1(x + rx * c)},${f1(y + rx * s)}A${f1(rx)} ${f1(ry)} ${deg} 1 0 ${f1(x - rx * c)},${f1(y - rx * s)}Z`;
};
const WINTER = new Set(['snow', 'ice', 'frost']);
/** The grass beside the trail: the world's darker ground colour, a dune green on the sand */
const grassOf = (TT: any) => (TT.tex.kind === 'sand' ? '#8FA654' : TT.tex.dark);

export function trailEdges(o: {
  at: (s: number) => Pt; len: number; streams: Stream[]; dist: (x: number, y: number) => number; mapW: number; H: number;
  T: any; TP: any; TN: any; blend: (y: number) => { prev: number; next: number }; rnd: () => number;
}): Edges {
  const { at, len, streams, dist, mapW, H, T, TP, TN, blend, rnd } = o;
  const wet = (x: number, y: number, m: number) => streams.some((s) => Math.abs(y - s.fy(x)) < m);
  // Which month's look a spot takes: near the top some of last month's, near the bottom some of next month's
  const worldAt = (y: number) => { const b = blend(y), v = rnd(); return v < b.prev ? TP : v < b.prev + b.next ? TN : T; };
  const side = (s: number, off: number) => {
    const p = at(s), q = at(Math.min(len, s + 2)), L = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const tx = (q.x - p.x) / L, ty = (q.y - p.y) / L;
    return { x: p.x - ty * off, y: p.y + tx * off, ang: Math.atan2(ty, tx) };
  };
  const pebShade: string[] = [], pebbles: string[] = [], lumpShade: string[] = [], lumps: string[] = [];
  const tufts = new Map<string, string[]>();

  // Pebbles sit on the rim (the trail is 38 wide inside a 46 edge), now on one side, now the other
  for (let s = 26; s < len - 26; s += 8 + rnd() * 14) {
    const k = rnd() < 0.5 ? -1 : 1, P = side(s, k * (19.6 + rnd() * 2.4)), rx = 1.4 + rnd() * 1.5, ry = rx * (0.6 + rnd() * 0.25);
    if (rnd() < 0.35 || wet(P.x, P.y, 34)) continue;
    pebShade.push(ell(P.x + 0.7, P.y + 0.9, rx, ry, P.ang));
    pebbles.push(ell(P.x, P.y, rx, ry, P.ang));
  }
  // Grass tufts (or snow lumps) just outside the rim, in little runs
  for (let s = 30; s < len - 30; s += 14 + rnd() * 26) {
    const k = rnd() < 0.5 ? -1 : 1, P = side(s, k * (24 + rnd() * 3)), h = 4.5 + rnd() * 3, TT = worldAt(P.y);
    if (wet(P.x, P.y, 36) || P.x < 6 || P.x > mapW - 6) continue;
    if (WINTER.has(TT.tex.kind)) {
      const rx = 2.6 + rnd() * 2.4;
      lumpShade.push(ell(P.x + 0.9, P.y + 1.1, rx, rx * 0.55));
      lumps.push(ell(P.x, P.y, rx, rx * 0.55));
      continue;
    }
    const c = grassOf(TT), lean = (rnd() - 0.5) * 2, b = P.x, y = P.y;
    const d = `M${f1(b - 2.2)},${f1(y)}Q${f1(b - 2.6 + lean)},${f1(y - h * 0.5)} ${f1(b - 4.2 + lean)},${f1(y - h * 0.8)}` +
      `M${f1(b)},${f1(y)}Q${f1(b + lean * 0.5)},${f1(y - h * 0.6)} ${f1(b + 0.6 + lean)},${f1(y - h)}` +
      `M${f1(b + 2.2)},${f1(y)}Q${f1(b + 2.6 + lean)},${f1(y - h * 0.45)} ${f1(b + 4.4 + lean)},${f1(y - h * 0.7)}`;
    (tufts.get(c) ?? tufts.set(c, []).get(c)!).push(d);
  }
  // Sparkles on the water, clear of the bridges
  const star = (x: number, y: number, r: number) => `M${f1(x)},${f1(y - r)}L${f1(x + r * 0.24)},${f1(y - r * 0.24)}L${f1(x + r)},${f1(y)}` +
    `L${f1(x + r * 0.24)},${f1(y + r * 0.24)}L${f1(x)},${f1(y + r)}L${f1(x - r * 0.24)},${f1(y + r * 0.24)}L${f1(x - r)},${f1(y)}L${f1(x - r * 0.24)},${f1(y - r * 0.24)}Z`;
  const sparks: Edges['sparks'] = [];
  streams.forEach((st) => {
    for (let x = 14 + rnd() * 40; x < mapW - 10; x += 46 + rnd() * 52) {
      const y = st.fy(x) + (rnd() - 0.5) * 16, r = 3 + rnd() * 2.6;
      if (dist(x, y) < 44 || y < 0 || y > H) continue;
      sparks.push({ d: star(x, y, r), x: f1(x), y: f1(y), r: f1(r), dur: (2.2 + rnd() * 1.8).toFixed(1) + 's', begin: '-' + (rnd() * 4).toFixed(1) + 's' });
    }
  });
  return {
    pebShade: pebShade.join(''), pebbles: pebbles.join(''), lumpShade: lumpShade.join(''), lumps: lumps.join(''), sparks,
    tufts: [...tufts].map(([c, ds]) => ({ c, d: ds.join('') })),
  };
}

/** A bridge's place from its transform ('translate(x y) rotate(a) scale(s 1)'), so its posts can stand unstretched */
export function bridgeAt(t: string): { x: number; y: number; a: number; s: number } {
  const m = /translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)(?: scale\(([\d.]+) 1\))?/.exec(t || '');
  return m ? { x: Number(m[1]), y: Number(m[2]), a: Number(m[3]), s: Number(m[4] || 1) } : { x: 0, y: 0, a: 0, s: 1 };
}
