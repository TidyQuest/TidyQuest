// Quest Trail art (ENH-42): the place-name signs and signposts as wooden boards. Grain and two nail heads on the board,
// a round post, its shadow on the ground (down and to the right, like everything under the one sun), and a small touch
// from the month's world: snow on top in winter, a vine in spring, a shell or wheat at the foot in summer, a leaf in
// autumn. The board keeps its size (only backgrounds and positioned extras change), so nothing around it moves.
import { SHADE } from './light';

const INK = '#3E2614', EDGE = '#6E4522', DEEP = '#4F2F15';
/** The board: honey-coloured planks with a lit top, fine grain and a nail at each end (inline style, no size change) */
export const WOOD_BOARD = 'position: relative; ' +
  `background: radial-gradient(circle at 5px 50%, #4A3A2E 1.3px, #B59C82 1.5px, rgba(0,0,0,0) 2.1px), ` +
  `radial-gradient(circle at calc(100% - 5px) 50%, #4A3A2E 1.3px, #B59C82 1.5px, rgba(0,0,0,0) 2.1px), ` +
  'linear-gradient(180deg, rgba(255,255,255,.3), rgba(255,255,255,0) 40%, rgba(80,45,15,0) 70%, rgba(80,45,15,.14)), ' +
  'repeating-linear-gradient(177deg, rgba(122,78,38,0) 0 3px, rgba(122,78,38,.2) 3px 4px, rgba(122,78,38,0) 4px 6.5px, rgba(122,78,38,.1) 6.5px 7.5px, rgba(122,78,38,0) 7.5px 10px), ' +
  `#DDAE70; border: 2px solid ${EDGE}; box-shadow: 0 2px 0 ${DEEP}; color: ${INK}`;
/** The post: round, lit on the left */
export const WOOD_POST = `background: linear-gradient(90deg, #A0703F, ${EDGE} 55%, ${DEEP})`;

type Touch = 'snow' | 'vine' | 'moss' | 'leaf' | 'shell' | 'wheat';
const TOUCH: Record<string, { k: Touch; c?: string }> = {
  summit: { k: 'snow' }, frozen: { k: 'snow' }, village: { k: 'snow' },
  rainy: { k: 'vine', c: '#8DB5CB' }, blossom: { k: 'vine', c: '#F783AC' }, kites: { k: 'vine', c: '#FCC419' },
  camp: { k: 'moss', c: '#5E9C3A' }, shores: { k: 'shell' }, prairie: { k: 'wheat' },
  orchard: { k: 'leaf', c: '#D6332A' }, woods: { k: 'leaf', c: '#E8590C' }, misty: { k: 'moss', c: '#7C8C5A' },
};

/** Extras inside the board (it is position: relative): snow or moss along the top, a vine round the left end, a leaf pinned on */
export function boardTouch(world: string): string {
  const t = TOUCH[world];
  if (!t) return '';
  const cap = (fill: string, line: string) => '<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" style="position: absolute; left: -4px; top: -6px; width: calc(100% + 8px); height: 10px; pointer-events: none">' +
    `<path d="M1 7Q0 2 5 1.5H95Q100 2 99 7Q96 8.6 93 7.4Q90 9.6 86 7.6Q80 8.4 74 7.4Q70 9.8 65 7.8Q58 8.6 50 7.6Q44 9.4 38 7.6Q30 8.6 24 7.4Q19 9.8 14 7.6Q9 8.6 5 7.4Q3 8.4 1 7Z" fill="${fill}" stroke="${line}" stroke-width="1" vector-effect="non-scaling-stroke"></path></svg>`;
  if (t.k === 'snow') return cap('#FFFFFF', '#B7CADF');
  if (t.k === 'moss') return cap(t.c!, 'rgba(40,60,20,.35)');
  if (t.k === 'vine') {
    const f = t.c!;
    return '<svg width="22" height="26" viewBox="0 0 22 26" aria-hidden="true" style="position: absolute; left: -8px; top: -8px; pointer-events: none">' +
      '<path d="M3 25Q1 16 6 11Q10 7 9 2M6 11Q11 9 15 10" stroke="#3E8E41" stroke-width="1.6" fill="none" stroke-linecap="round"></path>' +
      '<path d="M2.5 18Q-1 15 1 12Q4 14 2.5 18ZM9 2Q13 0 15 3Q11 5 9 2ZM15 10Q19 7 21 10Q18 13 15 10ZM6 11Q2 9 3 6Q7 7 6 11Z" fill="#4CA64F"></path>' +
      `<circle cx="11.5" cy="6" r="3" fill="${f}"></circle><circle cx="11.5" cy="6" r="1.1" fill="#FFF4C2"></circle><circle cx="4" cy="21" r="2.6" fill="${f}"></circle><circle cx="4" cy="21" r=".9" fill="#FFF4C2"></circle></svg>`;
  }
  if (t.k === 'leaf') {
    return '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style="position: absolute; right: -6px; top: -7px; pointer-events: none; transform: rotate(24deg)">' +
      `<path d="M7 1C11 3 12 8 7 13C2 8 3 3 7 1Z" fill="${t.c}"></path><path d="M7 2.5V12.5M7 6L9.4 4.6M7 8.6L4.6 7.2" stroke="rgba(60,25,5,.45)" stroke-width=".8" fill="none" stroke-linecap="round"></path></svg>`;
  }
  return '';
}

/**
 * The post's shadow on the ground and any touch at its foot, placed in the sign's holder (absolute, after the post):
 * `foot` is the post's bottom from the holder's top.
 */
export function postFoot(world: string, foot: number): string {
  const t = TOUCH[world];
  const shadow = `<span style="position: absolute; left: calc(50% - 2px); top: ${foot - 3}px; width: 16px; height: 5px; border-radius: 50%; background: radial-gradient(closest-side, rgba(${SHADE}, .3), rgba(${SHADE}, 0)); pointer-events: none"></span>`;
  if (t?.k === 'shell') {
    return shadow + `<svg width="14" height="12" viewBox="0 0 14 12" aria-hidden="true" style="position: absolute; left: calc(50% + 4px); top: ${foot - 10}px; pointer-events: none">` +
      '<path d="M7 11L1.5 5Q2.5 1 7 .8Q11.5 1 12.5 5Z" fill="#FFC2B3" stroke="#E07A62" stroke-width=".9" stroke-linejoin="round"></path>' +
      '<path d="M7 11L4 2.2M7 11V1M7 11L10 2.2" stroke="#E07A62" stroke-width=".8"></path><path d="M5.5 10.6H8.5L8 12H6Z" fill="#E07A62"></path></svg>';
  }
  if (t?.k === 'wheat') {
    return shadow + `<svg width="12" height="22" viewBox="0 0 12 22" aria-hidden="true" style="position: absolute; left: calc(50% + 2px); top: ${foot - 21}px; pointer-events: none">` +
      '<path d="M2 21.5Q4 12 9 3" stroke="#B8902A" stroke-width="1.2" fill="none" stroke-linecap="round"></path>' +
      '<path d="M9 1.5Q11 3 9.4 5.4Q7.6 4 9 1.5ZM7.6 5Q10.4 5.8 8.8 8.4Q6.6 7.6 7.6 5ZM6.4 8.2Q9 9.2 7.4 11.6Q5.4 10.8 6.4 8.2ZM6.6 3.6Q7.8 6 5.6 7.4Q4.8 5 6.6 3.6ZM5.2 7Q6.6 9.4 4.6 10.8Q3.6 8.6 5.2 7Z" fill="#E8C35A" stroke="#B8902A" stroke-width=".5"></path></svg>';
  }
  return shadow;
}
