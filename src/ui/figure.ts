import type { BodyComposition, Segment } from '../bluetooth/bodyComposition';

/**
 * Front-facing body silhouette split into the five measured segments (InBody convention: the person faces
 * the viewer, so their right side is on the viewer's left). Returned as SVG markup so the page and the
 * JPG report draw exactly the same figure.
 */
export type SegmentKey = keyof BodyComposition['segments'];
export const segmentNames: Record<SegmentKey, string> = { rightArm: '右手', leftArm: '左手', trunk: '軀幹', rightLeg: '右腳', leftLeg: '左腳' };

const mirror = (d: string) => d.replace(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g, (_, x, y) => `${200 - Number(x)},${y}`);
const rightArm = 'M66,104 C56,109 49,122 43,138 C37,153 33,165 34,173 C35,180 41,184 47,182 C52,180 54,173 56,164 C58,154 60,145 61,136 C62,126 63,115 66,104 Z';
const rightLeg = 'M60,246 C69,257 82,261 94,261 C95,290 94,322 92,354 C91,372 90,388 89,398 C89,406 84,412 75,412 C64,412 56,408 55,402 C54,396 59,391 63,387 C62,368 60,342 59,314 C58,286 58,262 60,246 Z';
const paths: Record<SegmentKey, string> = {
  rightArm, leftArm: mirror(rightArm), rightLeg, leftLeg: mirror(rightLeg),
  trunk: 'M86,94 C77,95 70,98 66,104 C63,115 62,126 61,136 C59,158 56,184 55,210 C55,228 57,239 60,246 C69,257 84,262 100,262 C116,262 131,257 140,246 C143,239 145,228 145,210 C144,184 141,158 139,136 C138,126 137,115 134,104 C130,98 123,95 114,94 Q100,101 86,94 Z',
};
const neckPath = 'M90,84 L90,99 Q100,104 110,99 L110,84 Z';
const headPath = 'M100,20 C76,20 63,34 63,56 C63,76 77,90 100,90 C123,90 137,76 137,56 C137,34 124,20 100,20 Z';

// Label cards beside each segment, and the body-center x where their horizontal leader line anchors (viewBox 300×440, body offset +50).
const callouts: Record<SegmentKey, { box: [number, number]; toX: number }> = {
  rightArm: { box: [4, 98], toX: 104 }, leftArm: { box: [218, 98], toX: 196 },
  trunk: { box: [150, 176], toX: 150 },
  rightLeg: { box: [4, 296], toX: 126 }, leftLeg: { box: [218, 296], toX: 174 },
};

export interface FigureOptions {
  mode: 'muscle' | 'fat';
  /** Inline style values so the markup also renders standalone (in the JPG report) without page CSS. */
  /** Whole-body body fat shown in the corner of the fat figure. */
  whole?: { fatPct: number | null; fatKg: number | null };
  colors?: Partial<Record<'above' | 'standard' | 'below' | 'unknown' | 'fat' | 'skin', string>>;
}
const palette = { above: '#2f8f6f', standard: '#8fbfaa', below: '#e0a35a', unknown: '#d5ddd9', fat: '#d9a77c', skin: '#f5ebe0' };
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
    + `<path d="${paths[k]}" fill="url(#${sheenId})" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" pointer-events="none"/>`).join('');
  const head = `<circle cx="63" cy="57" r="6.5" fill="${c.skin}" stroke="#d8cfc4" stroke-width="1.8"/>`
    + `<circle cx="137" cy="57" r="6.5" fill="${c.skin}" stroke="#d8cfc4" stroke-width="1.8"/>`
    + `<path d="${headPath}" fill="${c.skin}"/><path d="${headPath}" fill="url(#${headId})" stroke="#d8cfc4" stroke-width="1.8" stroke-linejoin="round" pointer-events="none"/>`;
  const fatKgs = segmentFatKgs(segments, options.whole?.fatKg ?? null);
  const labels = keys.map(k => {
    const fat = options.mode === 'fat', kg = fat ? fatKgs[k] : null, trunk = k === 'trunk';
    const { box: [x, baseY], toX } = callouts[k], w = trunk ? 96 : 78, h = fat ? 68 : 52;
    const y = trunk && !fat ? baseY + 4 : baseY;
    const bx = trunk ? x - w / 2 : x, midY = y + h / 2;
    const leader = trunk ? '' : `<line x1="${k.startsWith('right') ? bx + w : bx}" y1="${midY}" x2="${toX}" y2="${midY}" stroke="#89a89c" stroke-width="1.5" stroke-linecap="round"/>`
      + `<circle cx="${toX}" cy="${midY}" r="3.6" fill="#ffffff" stroke="#3e5c54" stroke-width="1.6"/><circle cx="${toX}" cy="${midY}" r="1.3" fill="#123530"/>`;
    return `${leader}<rect x="${bx}" y="${y + 1.5}" width="${w}" height="${h}" rx="12" fill="#123530" fill-opacity="0.06"/>`
      + `<rect x="${bx}" y="${y}" width="${w}" height="${h}" rx="12" fill="#ffffff" fill-opacity="${trunk ? 0.95 : 0.98}" stroke="#cde0d6" stroke-width="1.2"/>`
      + `<text x="${bx + w / 2}" y="${y + 18.5}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3e5c54">${trunk ? '軀幹（含頭頸）' : segmentNames[k]}</text>`
      + `<text x="${bx + w / 2}" y="${y + 39.5}" text-anchor="middle" font-size="16" font-weight="700" fill="#123530">${value(segments[k])}</text>`
      + (fat ? `<text x="${bx + w / 2}" y="${y + 57.5}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#9a5418">約 ${kg === null ? '—' : kg.toFixed(2)} kg</text>` : '');
  }).join('')
    + (options.mode === 'fat' && options.whole ? `<rect x="4" y="5.5" width="90" height="76" rx="12" fill="#9a5418" fill-opacity="0.08"/>`
      + `<rect x="4" y="4" width="90" height="76" rx="12" fill="#fdf4ea" stroke="#e5c5a2" stroke-width="1.2"/>`
      + `<text x="49" y="21.5" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8f4c14">全身體脂</text>`
      + `<text x="49" y="44" text-anchor="middle" font-size="16" font-weight="700" fill="#123530">${options.whole.fatPct === null ? '—' : options.whole.fatPct.toFixed(1) + ' %'}</text>`
      + `<text x="49" y="65.5" text-anchor="middle" font-size="16" font-weight="700" fill="#123530">${options.whole.fatKg === null ? '—' : options.whole.fatKg.toFixed(1) + ' kg'}</text>` : '');
  const defs = `<defs><linearGradient id="${sheenId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ffffff" stop-opacity="0.24"/><stop offset="45%" stop-color="#ffffff" stop-opacity="0.04"/><stop offset="100%" stop-color="#123530" stop-opacity="0.08"/></linearGradient>`
    + `<linearGradient id="${headId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ffffff" stop-opacity="0.32"/><stop offset="100%" stop-color="#c9a88c" stop-opacity="0.1"/></linearGradient></defs>`;
  return `<svg viewBox="0 0 300 440" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${options.mode === 'muscle' ? '部位肌肉量' : '部位體脂率'}人形圖" font-family="'Noto Sans TC','Microsoft JhengHei','PingFang TC',sans-serif">${defs}`
    + `<g transform="translate(50 0)"><ellipse cx="100" cy="417" rx="54" ry="7" fill="#123530" opacity="0.06"/>`
    + `<path d="${neckPath}" fill="${c.skin}" stroke="#d8cfc4" stroke-width="1.4" stroke-linejoin="round"/>`
    + `${body}${head}</g>${labels}</svg>`;
}

export function figureLegend(mode: 'muscle' | 'fat'): string {
  return mode === 'muscle'
    ? `<span><i style="background:${palette.above}"></i>肌肉評分 +</span><span><i style="background:${palette.standard}"></i>0</span><span><i style="background:${palette.below}"></i>−</span>`
    : '<span>部位體脂率沒有公開的標準範圍，只標示數值；部位脂肪重（約 kg）由部位肌肉量與體脂率推算，並調整為加總等於全身體脂肪重，為估計值</span>';
}
