import type { BodyComposition, Segment } from '../bluetooth/bodyComposition';

/**
 * Front-facing body silhouette split into the five measured segments (InBody convention: the person faces
 * the viewer, so their right side is on the viewer's left). Returned as SVG markup so the page and the
 * JPG report draw exactly the same figure.
 */
export type SegmentKey = keyof BodyComposition['segments'];
export const segmentNames: Record<SegmentKey, string> = { rightArm: '右手', leftArm: '左手', trunk: '軀幹', rightLeg: '右腳', leftLeg: '左腳' };

const mirror = (d: string) => d.replace(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g, (_, x, y) => `${200 - Number(x)},${y}`);
const rightArm = 'M65,88 C56,91 51,100 49,115 C47,132 45,149 43,166 C41,184 38,202 36,218 C34,227 34,237 38,243 C40,247 45,247 47,242 C50,236 50,227 49,219 C52,202 55,184 58,167 C61,152 65,139 70,129 C69,115 67,101 65,88 Z';
const rightLeg = 'M67,223 C77,232 87,239 97,245 C96,272 94,300 92,326 C93,345 92,364 89,382 C88,391 87,398 87,404 C88,412 86,419 80,421 C73,423 64,422 59,418 C56,414 59,408 66,403 C69,400 71,395 71,388 C68,369 65,349 67,330 C65,300 63,267 65,241 C65,233 66,227 67,223 Z';
const paths: Record<SegmentKey, string> = {
  rightArm, leftArm: mirror(rightArm), rightLeg, leftLeg: mirror(rightLeg),
  trunk: 'M85,76 C77,78 70,82 65,88 C67,101 69,115 70,129 C72,147 73,163 72,178 C71,194 67,208 67,223 C77,232 88,241 100,246 C112,241 123,232 133,223 C133,208 129,194 128,178 C127,163 128,147 130,129 C131,115 133,101 135,88 C130,82 123,78 115,76 Q100,82 85,76 Z',
};
const headPath = 'M100,14 C88,14 81,22 81,35 C81,46 85,55 91,60 C91,67 90,72 85,76 Q100,82 115,76 C110,72 109,67 109,60 C115,55 119,46 119,35 C119,22 112,14 100,14 Z';

// Label cards beside each segment, and the body-center x where their horizontal leader line anchors (viewBox 300×440, body offset +50).
const callouts: Record<SegmentKey, { box: [number, number]; toX: number }> = {
  rightArm: { box: [4, 166], toX: 96 }, leftArm: { box: [218, 166], toX: 204 },
  trunk: { box: [150, 114], toX: 150 },
  rightLeg: { box: [4, 296], toX: 129 }, leftLeg: { box: [218, 296], toX: 171 },
};

export interface FigureOptions {
  mode: 'muscle' | 'fat';
  /** Inline style values so the markup also renders standalone (in the JPG report) without page CSS. */
  /** Whole-body body fat shown in the corner of the fat figure. */
  whole?: { fatPct: number | null; fatKg: number | null };
  colors?: Partial<Record<'above' | 'standard' | 'below' | 'unknown' | 'fat' | 'skin', string>>;
}
const palette = { above: '#2f8f6f', standard: '#8fbfaa', below: '#e0a35a', unknown: '#d5ddd9', fat: '#d9a77c', skin: '#dce6e1' };
// TANITA publishes no range for its muscle score, so colour only follows its sign.
const scoreTone = (s: number | null) => s === null ? 'unknown' : s > 0 ? 'above' : s < 0 ? 'below' : 'standard';

/**
 * TANITA reports a segment's muscle and fat percentage but not its fat weight. Treating the segment as fat + muscle,
 * fat = muscle × pct ÷ (100 − pct).
 */
const rawFatKg = (s: Segment) => s.muscleKg === null || s.fatPct === null || s.fatPct >= 100 ? null : s.muscleKg * s.fatPct / (100 - s.fatPct);
/**
 * Segment fat weights, scaled so they add up to the whole-body fat mass. The raw estimate counts only muscle as the
 * non-fat part and leaves out bone, so on its own it falls short of the whole-body figure by roughly bone × fat ratio.
 */
export function segmentFatKgs(segments: Record<SegmentKey, Segment>, wholeFatKg: number | null): Record<SegmentKey, number | null> {
  const keys = Object.keys(segments) as SegmentKey[], raw = keys.map(k => rawFatKg(segments[k]));
  const sum = raw.reduce<number>((a, v) => a + (v ?? 0), 0), scale = wholeFatKg !== null && sum > 0 && raw.every(v => v !== null) ? wholeFatKg / sum : 1;
  return Object.fromEntries(keys.map((k, i) => [k, raw[i] === null ? null : raw[i]! * scale])) as Record<SegmentKey, number | null>;
}

export function figureSvg(segments: Record<SegmentKey, Segment>, options: FigureOptions): string {
  const c = { ...palette, ...options.colors };
  const keys = Object.keys(paths) as SegmentKey[];
  const sheenId = `fig-${options.mode}-sheen`, headId = `fig-${options.mode}-head`;
  const value = (s: Segment) => options.mode === 'muscle' ? (s.muscleKg === null ? '—' : `${s.muscleKg.toFixed(2)} kg`) : (s.fatPct === null ? '—' : `${s.fatPct.toFixed(1)} %`);
  const fill = (k: SegmentKey) => options.mode === 'fat' ? c.fat : c[scoreTone(segments[k].muscleScore)];
  const order: SegmentKey[] = ['rightArm', 'leftArm', 'rightLeg', 'leftLeg', 'trunk'];
  const body = order.map(k => `<path d="${paths[k]}" fill="${fill(k)}"><title>${segmentNames[k]}：${value(segments[k])}</title></path>`
    + `<path d="${paths[k]}" fill="url(#${sheenId})" stroke="#ffffff" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round" pointer-events="none"/>`).join('');
  const fatKgs = segmentFatKgs(segments, options.whole?.fatKg ?? null);
  const labels = keys.map(k => {
    const fat = options.mode === 'fat', kg = fat ? fatKgs[k] : null, trunk = k === 'trunk';
    const { box: [x, y], toX } = callouts[k], w = trunk ? 96 : 78, h = fat ? 66 : 50;
    const bx = trunk ? x - w / 2 : x, midY = y + h / 2;
    const leader = trunk ? '' : `<line x1="${k.startsWith('right') ? bx + w : bx}" y1="${midY}" x2="${toX}" y2="${midY}" stroke="#89a89c" stroke-width="1.4" stroke-linecap="round"/>`
      + `<circle cx="${toX}" cy="${midY}" r="3.4" fill="#ffffff" stroke="#3e5c54" stroke-width="1.6"/><circle cx="${toX}" cy="${midY}" r="1.2" fill="#123530"/>`;
    return `${leader}<rect x="${bx}" y="${y + 1.5}" width="${w}" height="${h}" rx="10" fill="#123530" fill-opacity="0.06"/>`
      + `<rect x="${bx}" y="${y}" width="${w}" height="${h}" rx="10" fill="#ffffff" fill-opacity="${trunk ? 0.94 : 0.98}" stroke="#cde0d6" stroke-width="1.2"/>`
      + `<text x="${bx + w / 2}" y="${y + 18}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3e5c54">${trunk ? '軀幹（含頭頸）' : segmentNames[k]}</text>`
      + `<text x="${bx + w / 2}" y="${y + 38.5}" text-anchor="middle" font-size="15.5" font-weight="700" fill="#123530">${value(segments[k])}</text>`
      + (fat ? `<text x="${bx + w / 2}" y="${y + 56}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#9a5418">約 ${kg === null ? '—' : kg.toFixed(2)} kg</text>` : '');
  }).join('')
    + (options.mode === 'fat' && options.whole ? `<rect x="4" y="5.5" width="90" height="74" rx="10" fill="#9a5418" fill-opacity="0.08"/>`
      + `<rect x="4" y="4" width="90" height="74" rx="10" fill="#fdf4ea" stroke="#e5c5a2" stroke-width="1.2"/>`
      + `<text x="49" y="21" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8f4c14">全身體脂</text>`
      + `<text x="49" y="43" text-anchor="middle" font-size="15.5" font-weight="700" fill="#123530">${options.whole.fatPct === null ? '—' : options.whole.fatPct.toFixed(1) + ' %'}</text>`
      + `<text x="49" y="64" text-anchor="middle" font-size="15.5" font-weight="700" fill="#123530">${options.whole.fatKg === null ? '—' : options.whole.fatKg.toFixed(1) + ' kg'}</text>` : '');
  const defs = `<defs><linearGradient id="${sheenId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ffffff" stop-opacity="0.24"/><stop offset="45%" stop-color="#ffffff" stop-opacity="0.04"/><stop offset="100%" stop-color="#123530" stop-opacity="0.09"/></linearGradient>`
    + `<linearGradient id="${headId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ffffff" stop-opacity="0.28"/><stop offset="100%" stop-color="#123530" stop-opacity="0.08"/></linearGradient></defs>`;
  return `<svg viewBox="0 0 300 440" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${options.mode === 'muscle' ? '部位肌肉量' : '部位體脂率'}人形圖" font-family="'Noto Sans TC','Microsoft JhengHei','PingFang TC',sans-serif">${defs}`
    + `<g transform="translate(50 0)"><ellipse cx="100" cy="427" rx="46" ry="5" fill="#123530" opacity="0.07"/>`
    + `<path d="${headPath}" fill="${c.skin}"/><path d="${headPath}" fill="url(#${headId})" stroke="#ffffff" stroke-width="2.5" stroke-linejoin="round" pointer-events="none"/>`
    + `${body}</g>${labels}</svg>`;
}

export function figureLegend(mode: 'muscle' | 'fat'): string {
  return mode === 'muscle'
    ? `<span><i style="background:${palette.above}"></i>肌肉評分 +</span><span><i style="background:${palette.standard}"></i>0</span><span><i style="background:${palette.below}"></i>−</span>`
    : '<span>部位體脂率沒有公開的標準範圍，只標示數值；部位脂肪重（約 kg）由部位肌肉量與體脂率推算，並調整為加總等於全身體脂肪重，為估計值</span>';
}
