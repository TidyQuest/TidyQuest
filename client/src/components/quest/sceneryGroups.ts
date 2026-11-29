/* eslint-disable @typescript-eslint/no-explicit-any */
// Quest Trail (ENH-41): the scenery in groups, so each part of the map has a character of its own: groves of trees,
// hedgerows, orchards in rows, meadows of flowers and grass, and small gatherings of things (tents, cottages, hay),
// with open clearings between them. Every world gets them from its own kinds; a few worlds add rows of their own.

/** What a kind of scenery is, for grouping */
const ROLE: Record<string, 'tree' | 'shrub' | 'low' | 'thing'> = {
  round: 'tree', pine: 'tree', apple: 'tree', bare: 'tree', budtree: 'tree', palm: 'tree',
  bush: 'shrub',
  flowers: 'low', tuft: 'low', leaves: 'low', mushroom: 'low', star: 'low', puddle: 'low', drift: 'low', cattail: 'low', wheat: 'low', sunflower: 'low',
  rock: 'thing', log: 'thing', tent: 'thing', cottage: 'thing', lamp: 'thing', haybale: 'thing', fence: 'thing', pumpkin: 'thing', snowman: 'thing',
  ice: 'thing', umbrella: 'thing'
};
/** Things that come in a little gathering rather than one by one, and how many */
const GATHER: Record<string, [number, number]> = { tent: [2, 3], cottage: [2, 3], haybale: [2, 3], pumpkin: [3, 5], rock: [2, 3], umbrella: [2, 2], ice: [2, 4], log: [1, 2] };
/** Rows some worlds plant: [kind, weight among its groups] (an orchard of apple trees, a field of sunflowers...) */
const ROWS: Record<string, [string, number][]> = {
  orchard: [['apple', 0.9]], blossom: [['round', 0.5]], prairie: [['sunflower', 0.45], ['wheat', 0.3]], kites: [['round', 0.25]], rainy: [['budtree', 0.3]]
};
/** The hedgerow's plant where a world has no bushes */
const HEDGE: Record<string, string> = { frozen: 'drift', rainy: 'cattail', misty: 'pine', prairie: 'wheat' };

type Kinds = [string, number, any][];
const weighted = <T>(r: () => number, list: [T, number][]): T => {
  let v = r() * list.reduce((a, k) => a + k[1], 0);
  for (const [k, w] of list) { v -= w; if (v <= 0) return k; }
  return list[0][0];
};

/** A world's groups and their weights, from its kinds */
function mixOf(key: string, kinds: Kinds) {
  const of = (role: string) => kinds.filter((k) => ROLE[k[0]] === role).map((k) => [k[0], k[1]] as [string, number]);
  const trees = of('tree'), shrubs = of('shrub'), low = of('low'), things = of('thing').filter((k) => k[0] !== 'fence');
  const sum = (l: [string, number][]) => l.reduce((a, k) => a + k[1], 0);
  const hedge = shrubs.length ? shrubs[0][0] : HEDGE[key];
  const fence = kinds.some((k) => k[0] === 'fence');
  const groups: [string, number][] = [];
  if (trees.length) groups.push(['grove', sum(trees) * 1.3]);
  if (low.length) groups.push(['meadow', sum(low) * 0.8]);
  if (hedge) groups.push(['hedge', Math.max(10, sum(shrubs)) + (fence ? 8 : 0)]);
  if (things.length) groups.push(['gather', sum(things) * 0.9]);
  (ROWS[key] || []).forEach(([kind, w]) => { if (kinds.some((k) => k[0] === kind)) groups.push(['rows:' + kind, w * 40]); });
  return { trees, shrubs, low, things, hedge, fence, groups };
}

export interface GroupArgs {
  r: () => number;
  mapW: number;
  H: number;
  /** The world's own kinds and its neighbours' (for the top and bottom of the map, where they blend in) */
  worlds: { own: { key: string; kinds: Kinds }; prev: { key: string; kinds: Kinds }; next: { key: string; kinds: Kinds } };
  /** Which world a group at height y comes from, given a random number */
  worldAt: (y: number, v: number) => 'own' | 'prev' | 'next';
  baseSize: Record<string, number>;
  fits: (x: number, y: number, size: number) => boolean;
  add: (kind: string, x: number, y: number, size: number, from: 'own' | 'prev' | 'next', v: number) => void;
  /** Feet of what's already standing (the named places' own trees and flowers): groups keep a little clear of them */
  taken: { x: number; y: number; s: number }[];
}

/**
 * Lays the groups out over the map: a group's centre in each cell of a loose grid (some cells left open as clearings),
 * then its members round that centre, each only where the scenery may stand (fits). Members of one group may touch
 * and overlap a little; different groups keep apart, so the clearings between them stay open.
 */
export function placeGroups(a: GroupArgs): void {
  const { r, mapW, H, baseSize, fits } = a;
  const mixes = { own: mixOf(a.worlds.own.key, a.worlds.own.kinds), prev: mixOf(a.worlds.prev.key, a.worlds.prev.kinds), next: mixOf(a.worlds.next.key, a.worlds.next.kinds) };
  const feet: { x: number; y: number; s: number; g: number }[] = a.taken.map((t) => ({ ...t, g: -1 }));
  let gid = 0;
  /** Room for a member of group g at (x, y): clear of other groups' feet, and not right on top of its own */
  const room = (x: number, y: number, s: number, g: number, near: number) => feet.every((f) => {
    const d = Math.hypot((f.x - x) / 1.25, f.y - y);
    return f.g === g ? d > (f.s + s) * near : d > (f.s + s) * 0.62;
  });
  const put = (kind: string, x: number, y: number, size: number, from: 'own' | 'prev' | 'next', g: number, near = 0.3) => {
    if (!fits(x, y, size) || !room(x, y, size, g, near)) return false;
    a.add(kind, x, y, size, from, Math.floor(r() * 3));
    feet.push({ x, y, s: size / 2, g });
    return true;
  };
  const sz = (kind: string, lo: number, hi: number) => (baseSize[kind] || 30) * (lo + r() * (hi - lo));

  // Phones have less open ground between the bends, so their groups sit closer together
  const CELL = mapW < 600 ? 124 : 132;
  const cols = Math.max(3, Math.round(mapW / CELL)), cw = mapW / cols;
  for (let gy = 150; gy < H - 40; gy += CELL * 0.86) {
    for (let c = 0; c < cols; c++) {
      const row = Math.round(gy / CELL), shift = row % 2 ? cw / 2 : 0;
      const cx = (c + 0.5) * cw + shift + (r() - 0.5) * cw * 0.5, cy = gy + (r() - 0.5) * CELL * 0.5;
      // About one cell in three stays open: a clearing
      if (r() < 0.33 || cx < -10 || cx > mapW + 10) continue;
      const from = a.worldAt(cy, r()), M = mixes[from];
      if (!M.groups.length) continue;
      const g = gid++, type = weighted(r, M.groups);
      if (type === 'grove') {
        // A grove: one kind of tree mostly, the biggest in the middle, smaller ones round it, a bush or two at its edge
        const main = weighted(r, M.trees), n = 3 + Math.floor(r() * 4);
        put(main, cx, cy, sz(main, 1.1, 1.35), from, g);
        for (let k = 0, tries = 0; k < n - 1 && tries < n * 4; tries++) {
          const kind = r() < 0.8 ? main : weighted(r, M.trees), ang = r() * Math.PI * 2, d = 14 + r() * 26;
          if (put(kind, cx + Math.cos(ang) * d * 1.3, cy + Math.sin(ang) * d * 0.6, sz(kind, 0.68, 1.12), from, g, 0.24)) k++;
        }
        const edge = M.shrubs.length ? M.shrubs : M.low;
        for (let k = 0, m = Math.floor(r() * 3); k < m && edge.length; k++) {
          const kind = weighted(r, edge), ang = r() * Math.PI * 2;
          put(kind, cx + Math.cos(ang) * 58, cy + Math.abs(Math.sin(ang)) * 26 + 8, sz(kind, 0.75, 1), from, g, 0.25);
        }
      } else if (type === 'meadow') {
        // A meadow: low plants close together in a loose oval
        const main = weighted(r, M.low), n = 5 + Math.floor(r() * 5);
        for (let k = 0, tries = 0; k < n && tries < n * 3; tries++) {
          const kind = r() < 0.65 ? main : weighted(r, M.low), ang = r() * Math.PI * 2, d = Math.sqrt(r()) * 50;
          if (put(kind, cx + Math.cos(ang) * d * 1.3, cy + Math.sin(ang) * d * 0.55, sz(kind, 0.7, 1.15), from, g, 0.2)) k++;
        }
      } else if (type === 'hedge' && M.hedge) {
        // A hedgerow: a slightly bending line of bushes (with fence posts between them where the world has a fence)
        const n = 4 + Math.floor(r() * 4), tilt = (r() - 0.5) * 0.5, bend = (r() - 0.5) * 16, step = (baseSize[M.hedge] || 30) * 0.62;
        for (let k = 0; k < n; k++) {
          const t = k - (n - 1) / 2, x = cx + t * step, y = cy + t * step * tilt + bend * (1 - (2 * t / n) ** 2);
          const kind = M.fence && k % 3 === 1 ? 'fence' : M.hedge;
          put(kind, x, y, sz(kind, 0.85, 1.05), from, g, 0.12);
        }
      } else if (type === 'gather') {
        // A gathering: a few of one thing (tents round a clearing, cottages, hay bales), or one on its own
        const kind = weighted(r, M.things), [lo, hi] = GATHER[kind] || [1, 1], n = lo + Math.floor(r() * (hi - lo + 1));
        for (let k = 0, tries = 0; k < n && tries < n * 4; tries++) {
          const ang = r() * Math.PI * 2, d = k ? 22 + r() * 22 : 0;
          if (put(kind, cx + Math.cos(ang) * d * 1.4, cy + Math.sin(ang) * d * 0.6, sz(kind, 0.85, 1.1), from, g, 0.3)) k++;
        }
        if (M.low.length) for (let k = 0, m = Math.floor(r() * 3); k < m; k++) { const kind = weighted(r, M.low); put(kind, cx + (r() - 0.5) * 80, cy + 10 + r() * 16, sz(kind, 0.7, 1), from, g, 0.2); }
      } else if (type.startsWith('rows:')) {
        // Rows: an orchard or a field, evenly spaced in two or three short rows
        const kind = type.slice(5), s = baseSize[kind] || 40, nx = 3 + Math.floor(r() * 2), ny = 2 + Math.floor(r() * 2);
        const dx = s * (ROLE[kind] === 'tree' ? 0.82 : 0.6), dy = s * (ROLE[kind] === 'tree' ? 0.5 : 0.4);
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          put(kind, cx + (i - (nx - 1) / 2) * dx + (j % 2 ? dx / 2 : 0), cy + (j - (ny - 1) / 2) * dy, sz(kind, 0.88, 1.02), from, g, 0.1);
        }
      }
    }
  }
  // A few loose plants in the open ground, so the clearings aren't bare
  for (let k = 0, n = Math.round(mapW * H / 22000); k < n; k++) {
    const x = 10 + r() * (mapW - 20), y = 150 + r() * (H - 190), from = a.worldAt(y, r()), M = mixes[from];
    if (!M.low.length) continue;
    const kind = weighted(r, M.low);
    put(kind, x, y, sz(kind, 0.7, 0.95), from, -2 - k, 0.62);
  }
}
