/**
 * Motion that the browser's compositor runs by itself: the Quest Trail map's lag fix. Every moving part of the map is
 * an HTML box (class tq-mo) animated with CSS keyframes of transform and opacity only. The art used to move with SMIL
 * (<animate> inside its svg), and every tick of that made the browser restyle and repaint the map, several screens
 * tall, on its main thread: about six frames a second on a mid-range phone, and taps and scrolling stuck behind it.
 *
 * Keyframes are named after a hash of their content, so a motion used twice shares one rule and two maps never clash.
 * An html string carries the rules it uses in a <style> of its own (Moves.css).
 *
 * Inside the map, the moving parts of a band of it that's far off screen stop (TrailMap.tsx): every running animation,
 * even one the compositor runs, costs the main thread time whenever it redraws anything (a die face during a roll). A
 * box with a band of its own (data-b on the box: leaves, confetti, birds, clouds) is taken out of the page; a moving
 * part of a drawing (its band is on the drawing's box: sails, eyes, smoke) holds still in its first pose.
 */

/**
 * Runs the map's motion in the browser (TrailMap.tsx). The html carries CSS animations, so the art moves wherever it's
 * shown (the month-end badges, the preview tool), but inside the map index.css switches those off and this starts the
 * same keyframes as Web Animations: React listens for animation events at its root, so every loop of a CSS animation
 * woke the main thread up, and each wake-up made it update every running animation (93% busy at rest on a slowed-down
 * phone; with Web Animations, 9%). Moving parts in bands of the map that aren't listed as on stop (`setOn`).
 */
export class MapMotion {
  private on: Set<number> | null = null;
  private running = new Map<Element, Animation[]>();
  private frames = new Map<string, Keyframe[]>();
  private root: HTMLElement;
  constructor(root: HTMLElement) { this.root = root; }

  /** The bands on or near the screen (null: all of them) */
  setOn(on: Set<number> | null) { this.on = on; this.sync(); }

  /** After the map's html changed: reads its keyframes again and starts or stops what changed */
  scan() {
    this.frames.clear();
    this.root.querySelectorAll('style').forEach((el) => {
      let rules: CSSRuleList | undefined;
      try { rules = el.sheet?.cssRules; } catch { rules = undefined; }
      for (const r of Array.from(rules ?? [])) {
        if (!(r instanceof CSSKeyframesRule)) continue;
        const stops = Array.from(r.cssRules).map((k) => {
          const kr = k as CSSKeyframeRule, f: Keyframe = { offset: parseFloat(kr.keyText) / 100 };
          for (let i = 0; i < kr.style.length; i++) f[kr.style[i]] = kr.style.getPropertyValue(kr.style[i]);
          return f;
        });
        this.frames.set(r.name, stops.sort((a, b) => (a.offset as number) - (b.offset as number)));
      }
    });
    this.sync();
  }

  stop() { for (const as of this.running.values()) as.forEach((a) => a.cancel()); this.running.clear(); }

  private sync() {
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches, seen = new Set<Element>();
    this.root.querySelectorAll<HTMLElement>('.tq-mo').forEach((el) => {
      seen.add(el);
      const b = el.getAttribute('data-b') ?? el.parentElement?.closest('[data-b]')?.getAttribute('data-b');
      const want = b == null || !this.on || this.on.has(Number(b)), have = this.running.get(el);
      if (want && !have) {
        const as = this.start(el, still);
        if (as.length) this.running.set(el, as);
      } else if (!want && have) { have.forEach((a) => a.cancel()); this.running.delete(el); }
    });
    for (const [el, as] of this.running) if (!seen.has(el)) { as.forEach((a) => a.cancel()); this.running.delete(el); }
  }

  /** The element's CSS animations as Web Animations, in step with the page's clock (so a band that stops and starts again picks up where it would be) */
  private start(el: HTMLElement, still: boolean): Animation[] {
    if (typeof el.animate !== 'function') return [];
    const list = (s: string) => s.split(',').map((x) => x.trim());
    const ms = (s: string) => (s.endsWith('ms') ? parseFloat(s) : parseFloat(s) * 1000) || 0;
    const names = list(el.style.animationName), durs = list(el.style.animationDuration), delays = list(el.style.animationDelay);
    const out: Animation[] = [];
    names.forEach((n, i) => {
      const f = this.frames.get(n), duration = ms(durs[i] ?? durs[0] ?? '0s');
      if (!f || !(duration > 0)) return;
      const a = el.animate(f, { duration, delay: ms(delays[i] ?? delays[0] ?? '0s'), iterations: Infinity, easing: 'linear' });
      a.startTime = 0;
      if (still) a.pause();
      out.push(a);
    });
    return out;
  }
}

/** The map is cut into bands this tall: a band's moving parts only run while it's on or near the screen */
export const BAND = 300;
export const band = (y: number | string) => Math.max(0, Math.floor(Number(y) / BAND));

const hash = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
};
export const r3 = (v: number) => +v.toFixed(3);
const pc = (v: number) => `${r3(v)}%`;

/** A keyframe: its time from 0 to 1 and its CSS declarations */
export type Stop = [number, string];

/** The keyframes an html string uses */
export class Moves {
  private rules = new Map<string, string>();
  /** Registers keyframes and returns their name */
  kf(stops: Stop[]): string {
    const body = stops.map(([t, d]) => `${pc(t * 100)}{${d}}`).join('');
    const name = 'tq' + hash(body);
    if (!this.rules.has(name)) this.rules.set(name, `@keyframes ${name}{${body}}`);
    return name;
  }
  /** The rules as a <style>, to go in front of the html that uses them */
  css(): string { return this.rules.size ? `<style>${[...this.rules.values()].join('')}</style>` : ''; }
}

/** SMIL values ("a;b;c") with their keyTimes, spread evenly when there are none */
export function smil(values: string, keyTimes?: string | null): [number, string][] {
  const v = values.split(';').map((s) => s.trim());
  const k = keyTimes ? keyTimes.split(';').map(Number) : v.map((_, i) => (v.length > 1 ? i / (v.length - 1) : 0));
  return v.map((s, i) => [k[i] ?? 1, s]);
}
export const nums = (s: string) => s.trim().split(/[\s,]+/).filter(Boolean).map(Number);

/** The CSS animation for a SMIL one: every animation here runs at an even pace, forever */
export const loop = (name: string, dur: string, begin?: string | null) => `${name} ${dur} linear ${begin || '0s'} infinite`;

/** A box that moves: `style` places it, `anim` is its CSS animation (or several, comma separated) */
export const moBox = (style: string, anim: string, inner: string, attrs = '') =>
  `<div class="tq-mo"${attrs} style="${style}; animation: ${anim}; pointer-events: none">${inner}</div>`;
/** A box as big as the one it's in */
export const FILL = 'position: absolute; left: 0; top: 0; width: 100%; height: 100%';

/**
 * A dashed line whose dashes travel along it. SMIL moved its stroke-dashoffset, which only the main thread can redraw,
 * so instead three copies of the line, each a third of the dash pattern further along, fade one into the next and the
 * dashes step along (the user's call, 2026-11-29). Returns each copy's dash offset and animation, or null for a line
 * whose dashes stay put. `values`: the SMIL dash offsets, `dur`: its duration.
 */
export function stepAlong(mo: Moves, dash: string, values: string, dur: string): { off: number; anim: string }[] | null {
  const p = nums(dash).reduce((a, b) => a + b, 0), v = values.split(';').map(Number), secs = parseFloat(dur);
  const d = v[v.length - 1] - v[0];
  if (!(p > 0) || !d || !(secs > 0) || v.some((x) => Number.isNaN(x))) return null;
  const T = (p * secs) / Math.abs(d), s = Math.sign(d);
  const name = mo.kf([[0, 'opacity:1'], [1 / 3, 'opacity:0'], [2 / 3, 'opacity:0'], [1, 'opacity:1']]);
  return [0, 1, 2].map((k) => ({ off: r3(v[0] + (s * k * p) / 3), anim: loop(name, `${r3(T)}s`, k ? `${r3((k * T) / 3 - T)}s` : '0s') }));
}

const SMIL = /^(animate|animateTransform|animateMotion|set)$/;
const TAG = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
const attrOf = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? m[1] : null;
};

/** The top-level elements of svg markup, as [start, end] */
function children(inner: string): [number, number][] {
  const out: [number, number][] = [], re = new RegExp(TAG.source, 'g');
  let depth = 0, start = 0, m: RegExpExecArray | null;
  while ((m = re.exec(inner))) {
    if (m[1] === '/') { depth--; if (depth === 0) out.push([start, re.lastIndex]); continue; }
    if (depth === 0) start = m.index;
    if (m[4] === '/') { if (depth === 0) out.push([start, re.lastIndex]); } else depth++;
  }
  return out;
}

/**
 * One element of a drawing that has SMIL of its own, as a box that moves: wrappers the size of the drawing (one for
 * each transform it makes, opacity on the innermost) around an svg with the drawing's viewBox and the element without
 * its SMIL. Null when it moves in a way not handled here.
 */
function movingPart(el: string, vb: number[], mo: Moves, svg: (body: string, style: string) => string): string | null {
  const [vx, vy, vw, vh] = vb, re = new RegExp(TAG.source, 'g');
  const found: { name: string; attrs: string; start: number; end: number }[] = [];
  let depth = 0, m: RegExpExecArray | null;
  while ((m = re.exec(el))) {
    if (m[1] === '/') { depth--; continue; }
    if (SMIL.test(m[2])) {
      // Only the element's own SMIL, written <animate ...></animate> or <animate .../>
      if (depth !== 1) return null;
      let end = re.lastIndex;
      if (m[4] !== '/') {
        const shut = `</${m[2]}>`;
        if (!el.startsWith(shut, end)) return null;
        end += shut.length;
        re.lastIndex = end;
      }
      found.push({ name: m[2], attrs: m[3], start: m.index, end });
      continue;
    }
    if (m[4] !== '/') depth++;
  }
  const head = el.indexOf('>') + 1;
  let open = el.slice(0, head), rest = '', at = head;
  for (const f of found) { rest += el.slice(at, f.start); at = f.end; }
  rest += el.slice(at);
  const setAttr = (n: string, v: string) => {
    open = attrOf(open, n) != null ? open.replace(new RegExp(`(\\s${n}=")[^"]*(")`), `$1${v}$2`) : open.replace(/^<([\w:-]+)/, `<$1 ${n}="${v}"`);
  };
  const delAttr = (n: string) => { open = open.replace(new RegExp(`\\s${n}="[^"]*"`), ''); };
  // Positions and distances in the drawing's units as shares of its box
  const X = (v: number) => pc(((v - vx) / vw) * 100), Y = (v: number) => pc(((v - vy) / vh) * 100);
  const DX = (v: number) => pc((v / vw) * 100), DY = (v: number) => pc((v / vh) * 100);
  const layers: { anims: string[]; rest: string[]; origin?: string; fade?: boolean }[] = [];
  for (const f of found) {
    const a = (n: string) => attrOf(f.attrs, n);
    const values = a('values'), dur = a('dur');
    if (!values || !dur || a('repeatCount') !== 'indefinite' || a('additive') === 'sum') return null;
    const st = smil(values, a('keyTimes')), begin = a('begin');
    // Each box also holds its first pose as its own style: how it stands when its band of the map is still
    const move = (stops: Stop[], origin?: string) => layers.push({ anims: [loop(mo.kf(stops), dur, begin)], rest: [stops[0][1]], origin });
    if (f.name === 'animateTransform') {
      const type = a('type') ?? 'translate';
      // SMIL's moving transform replaces the element's own
      delAttr('transform');
      if (type === 'rotate') {
        const c = nums(st[0][1]);
        move(st.map(([k, v]) => [k, `transform:rotate(${nums(v)[0]}deg)`]), `${X(c[1] ?? 0)} ${Y(c[2] ?? 0)}`);
      } else if (type === 'translate') {
        move(st.map(([k, v]) => { const [x, y = 0] = nums(v); return [k, `transform:translate(${DX(x)},${DY(y)})`]; }));
      } else if (type === 'scale') {
        move(st.map(([k, v]) => { const [x, y = x] = nums(v); return [k, `transform:scale(${x},${y})`]; }), `${X(0)} ${Y(0)}`);
      } else return null;
    } else if (f.name === 'animate') {
      const name = a('attributeName'), v0 = Number(st[0][1]);
      if (name === 'opacity') {
        delAttr('opacity');
        const anim = loop(mo.kf(st.map(([k, v]) => [k, `opacity:${v}`])), dur, begin), last = layers[layers.length - 1], rest = `opacity:${st[0][1]}`;
        if (last && !last.fade) { last.anims.push(anim); last.rest.push(rest); last.fade = true; } else layers.push({ anims: [anim], rest: [rest], fade: true });
      } else if (name === 'cx' || name === 'cy') {
        setAttr(name, String(v0));
        move(st.map(([k, v]) => [k, name === 'cx' ? `transform:translate(${DX(Number(v) - v0)},0)` : `transform:translate(0,${DY(Number(v) - v0)})`]));
      } else if ((name === 'r' || name === 'rx' || name === 'ry') && v0 > 0) {
        setAttr(name, String(v0));
        const o = `${X(Number(attrOf(open, 'cx') ?? 0))} ${Y(Number(attrOf(open, 'cy') ?? 0))}`;
        move(st.map(([k, v]) => { const s = r3(Number(v) / v0); return [k, `transform:scale(${name === 'ry' ? 1 : s},${name === 'rx' ? 1 : s})`]; }), o);
      } else return null;
    } else return null;
  }
  let html = svg(open + rest, 'display: block');
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    html = moBox([FILL, ...(l.origin ? [`transform-origin: ${l.origin}`] : []), ...l.rest].join('; '), l.anims.join(', '), html);
  }
  return html;
}

/**
 * A drawing (one <svg>, with a viewBox) whose moving parts are lifted out so that the compositor moves them: each element
 * with SMIL of its own becomes a box over the drawing (`movingPart`), and the still elements before, between and after
 * those stay in svgs of their own, all stacked in one box in the drawing's order. It handles what the art uses:
 * rotate, translate and scale, and opacity, cx, cy, r, rx and ry. Anything else, or SMIL deeper inside an element,
 * leaves the drawing as it was (it still moves, just on the main thread). `mo`: where the keyframes go; without it the
 * result carries its own <style>.
 */
export function lift(html: string, mo?: Moves): string {
  if (!html.includes('<animate')) return html;
  const open = html.indexOf('<svg'), close = html.lastIndexOf('</svg>'), openEnd = html.indexOf('>', open) + 1;
  if (open < 0 || close < openEnd) return html;
  const svgTag = html.slice(open, openEnd), inner = html.slice(openEnd, close), vb = attrOf(svgTag, 'viewBox');
  const box = vb ? nums(vb) : [];
  if (box.length !== 4 || !(box[2] > 0) || !(box[3] > 0)) return html;
  const own = mo ?? new Moves();
  const keep = ['viewBox', 'overflow', 'preserveAspectRatio'].map((n) => { const v = attrOf(svgTag, n); return v != null ? ` ${n}="${v}"` : ''; }).join('');
  const visible = attrOf(svgTag, 'overflow') === 'visible' || /overflow:\s*visible/.test(attrOf(svgTag, 'style') ?? '');
  const svg = (body: string, style: string) => `<svg width="100%" height="100%"${keep} style="${style}${visible ? '; overflow: visible' : ''}" aria-hidden="true">${body}</svg>`;
  const layers: string[] = [];
  let still = '', last = 0;
  const flush = () => { if (still.trim()) layers.push(svg(still, 'position: absolute; left: 0; top: 0')); still = ''; };
  for (const [s, e] of children(inner)) {
    still += inner.slice(last, s);
    last = e;
    const el = inner.slice(s, e), part = el.includes('<animate') ? movingPart(el, box, own, svg) : null;
    if (part == null) {
      if (el.includes('<animate')) return html;
      still += el;
    } else { flush(); layers.push(part); }
  }
  still += inner.slice(last);
  flush();
  return html.slice(0, open) + (mo ? '' : own.css()) +
    `<div style="position: relative; width: 100%; aspect-ratio: ${box[2]} / ${box[3]}">${layers.join('')}</div>` + html.slice(close + 6);
}
