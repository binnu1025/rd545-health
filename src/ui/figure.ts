import type { BodyComposition, Segment } from '../bluetooth/bodyComposition';

/**
 * Front-facing body silhouette split into the five measured segments (InBody convention: the person faces
 * the viewer, so their right side is on the viewer's left). Returned as SVG markup so the page and the
 * JPG report draw exactly the same figure.
 */
export type SegmentKey = keyof BodyComposition['segments'];
export const segmentNames: Record<SegmentKey, string> = { rightArm: '右手', leftArm: '左手', trunk: '軀幹', rightLeg: '右腳', leftLeg: '左腳' };

const CX = 150;
const mirror = (d: string) => d.replace(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g, (_, x, y) => `${+(CX * 2 - Number(x)).toFixed(2)},${y}`);

// Viewer's-left half of the continuous standing silhouette (~6.9 heads tall, centered at x=150, y=18..420):
// neck -> shoulder -> outer arm -> hand (fingers + inward thumb) -> inner arm -> armpit -> torso -> leg -> outward foot -> crotch.
const neckStart: [number, number] = [141, 71];
const leftHalfCurves: [number, number, number, number, number, number][] = [
  // Neck & trapezius
  [141, 80, 138, 86, 127, 88],
  // Poised rounded shoulder cap
  [115, 90, 105, 92, 103.5, 106],
  // Outer upper arm -> elbow -> forearm -> wrist
  [102.5, 121, 103, 137, 101.5, 154],
  [100.5, 168, 99.5, 182, 100, 196],
  [100.5, 203, 101, 208, 101, 213],
  // Outer hand -> rounded fingers -> thumb web -> inward thumb -> inner wrist
  [99, 221, 99, 231, 101, 241],
  [102, 246, 103.5, 250, 105.5, 250],
  [107.5, 250, 108, 245, 108, 238],
  [108, 233, 109, 231, 110, 233],
  [111, 235, 111.5, 239, 113.3, 239],
  [114.8, 239, 115.1, 236, 114.6, 231],
  [114, 225, 113, 219, 111.5, 213],
  // Inner forearm -> inner upper arm -> clean rounded armpit turn
  [112.5, 200, 114.8, 184, 116.2, 168],
  [117.6, 154, 118, 139, 118.4, 127],
  [118.6, 124.2, 121.2, 124.2, 121.4, 127],
  // Torso: ribcage -> gentle waist -> natural hip
  [121.8, 143, 122.6, 160, 123, 174],
  [123.5, 188, 120, 200, 119.5, 214],
  // Outer thigh -> knee -> calf -> ankle
  [119, 236, 121.5, 268, 123.5, 296],
  [124.5, 310, 124, 328, 125, 346],
  [126, 364, 128.5, 378, 129, 390],
  // Outward-angled smooth foot -> inner heel
  [128.5, 398, 121, 406, 113, 413],
  [110, 415.5, 110.5, 419, 115, 419.5],
  [123, 420.5, 133, 419.5, 138, 415],
  [141.5, 412, 142.5, 407, 142, 400],
  // Inner ankle -> inner calf -> inner thigh -> crotch arch
  [141.5, 382, 142.5, 356, 143, 328],
  [143.5, 298, 144, 264, 145.5, 232],
  [146, 226, 147.5, 224, 150, 224],
];

const bodyOutline = (() => {
  const m = (x: number) => +(CX * 2 - x).toFixed(2);
  const fwd = leftHalfCurves.map(([c1x, c1y, c2x, c2y, x, y]) => `C${c1x},${c1y} ${c2x},${c2y} ${x},${y}`);
  const rev = [...leftHalfCurves].reverse().map(([c1x, c1y, c2x, c2y], idx, arr) => {
    const prev = idx === arr.length - 1 ? neckStart : [arr[idx + 1][4], arr[idx + 1][5]];
    return `C${m(c2x)},${c2y} ${m(c1x)},${c1y} ${m(prev[0])},${prev[1]}`;
  });
  return `M${neckStart[0]},${neckStart[1]} ${fwd.join(' ')} ${rev.join(' ')} Z`;
})();

// Clean smooth egg-shaped oval head sitting seamlessly above the neck.
const headOutline = 'M150,18 C136,18 129,28 129,43 C129,59 138,75 150,75 C162,75 171,59 171,43 C171,28 164,18 150,18 Z';

// Five segment fill regions tiled seamlessly inside the clipped bodyOutline.
const rightArmRegion = 'M80,85 L117.5,85 L117.5,89 Q120,107 119.9,125 L119.5,160 L116.5,200 L117,235 L116,260 L80,260 Z';
const rightLegRegion = 'M116.5,200 Q133,217 150,224 L150,430 L95,430 L116,260 L117,235 Z';
const segmentRegions: Record<SegmentKey, string> = {
  rightArm: rightArmRegion,
  leftArm: mirror(rightArmRegion),
  rightLeg: rightLegRegion,
  leftLeg: mirror(rightLegRegion),
  trunk: 'M117.5,65 L182.5,65 L182.5,89 Q180,107 180.1,125 L180.5,160 L183.5,200 Q167,217 150,224 Q133,217 116.5,200 L119.5,160 L119.9,125 Q120,107 117.5,89 Z',
};
const jointSeams = [
  'M117.5,89 Q120,107 119.9,125',
  'M182.5,89 Q180,107 180.1,125',
  'M116.5,200 Q133,217 150,224 Q167,217 183.5,200',
];

// Label cards beside each segment in viewBox 300×440 with clear separation from the silhouette.
const callouts: Record<SegmentKey, { box: [number, number]; toX: number; toY?: number }> = {
  rightArm: { box: [4, 122], toX: 109 },
  leftArm: { box: [218, 122], toX: 191 },
  trunk: { box: [202, 6], toX: 160, toY: 124 },
  rightLeg: { box: [4, 290], toX: 133 },
  leftLeg: { box: [218, 290], toX: 167 },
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
  const fat = options.mode === 'fat';
  const keys = Object.keys(segmentRegions) as SegmentKey[];
  const clipId = `fig-${options.mode}-clip`, sheenId = `fig-${options.mode}-sheen`;
  const outlineColor = fat ? '#c28858' : '#2c8a78';
  const headFill = fat ? '#fbf3eb' : '#edf6f3';
  const leaderColor = fat ? '#c49a74' : '#8aa99e';
  const cardStroke = fat ? '#e6d2bf' : '#cde0d6';
  const value = (s: Segment) => !fat ? (s.muscleKg === null ? '—' : `${s.muscleKg.toFixed(2)} kg`) : (s.fatPct === null ? '—' : `${s.fatPct.toFixed(1)} %`);
  const fill = (k: SegmentKey) => fat ? c.fat : c[scoreTone(segments[k].muscleScore)];
  const order: SegmentKey[] = ['trunk', 'rightArm', 'leftArm', 'rightLeg', 'leftLeg'];
  const filledSegments = order.map(k =>
    `<path d="${segmentRegions[k]}" fill="${fill(k)}"><title>${segmentNames[k]}：${value(segments[k])}</title></path>`,
  ).join('');
  const seams = jointSeams.map(d =>
    `<path d="${d}" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" pointer-events="none"/>`,
  ).join('');
  const silhouette = `<ellipse cx="150" cy="422" rx="46" ry="5" fill="#123530" opacity="0.06"/>`
    + `<g clip-path="url(#${clipId})">${filledSegments}<rect x="80" y="65" width="140" height="365" fill="url(#${sheenId})" pointer-events="none"/>${seams}</g>`
    + `<path d="${bodyOutline}" fill="none" stroke="${outlineColor}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" pointer-events="none"/>`
    + `<path d="${headOutline}" fill="${headFill}" stroke="${outlineColor}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`;
  const fatKgs = segmentFatKgs(segments, options.whole?.fatKg ?? null);
  const labels = keys.map(k => {
    const kg = fat ? fatKgs[k] : null, trunk = k === 'trunk';
    const { box: [bx, baseY], toX, toY } = callouts[k], w = trunk ? 94 : 78, h = fat ? 68 : 52;
    const y = trunk ? baseY : (fat ? baseY - 4 : baseY + 4);
    const midY = y + h / 2;
    const anchorY = toY ?? midY;
    const leaderPath = trunk
      ? `<polyline points="${bx},${y + 38} ${bx - 12},${y + 38} ${toX},${anchorY}" fill="none" stroke="${leaderColor}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<line x1="${k.startsWith('right') ? bx + w : bx}" y1="${midY}" x2="${toX}" y2="${anchorY}" stroke="${leaderColor}" stroke-width="1.4" stroke-linecap="round"/>`;
    const leader = `${leaderPath}<circle cx="${toX}" cy="${anchorY}" r="3.2" fill="#ffffff" stroke="${outlineColor}" stroke-width="1.5"/><circle cx="${toX}" cy="${anchorY}" r="1.1" fill="${outlineColor}"/>`;
    return `${leader}<rect x="${bx}" y="${y + 1.5}" width="${w}" height="${h}" rx="12" fill="#123530" fill-opacity="0.06"/>`
      + `<rect x="${bx}" y="${y}" width="${w}" height="${h}" rx="12" fill="#ffffff" fill-opacity="0.97" stroke="${cardStroke}" stroke-width="1.2"/>`
      + `<text x="${bx + w / 2}" y="${y + 18.5}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3e5c54">${trunk ? '軀幹（含頭頸）' : segmentNames[k]}</text>`
      + `<text x="${bx + w / 2}" y="${y + 39.5}" text-anchor="middle" font-size="16" font-weight="700" fill="#123530">${value(segments[k])}</text>`
      + (fat ? `<text x="${bx + w / 2}" y="${y + 57.5}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#9a5418">約 ${kg === null ? '—' : kg.toFixed(2)} kg</text>` : '');
  }).join('')
    + (fat && options.whole ? `<rect x="4" y="7.5" width="90" height="76" rx="12" fill="#9a5418" fill-opacity="0.08"/>`
      + `<rect x="4" y="6" width="90" height="76" rx="12" fill="#fdf4ea" stroke="#e5c5a2" stroke-width="1.2"/>`
      + `<text x="49" y="23.5" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8f4c14">全身體脂</text>`
      + `<text x="49" y="46" text-anchor="middle" font-size="16" font-weight="700" fill="#123530">${options.whole.fatPct === null ? '—' : options.whole.fatPct.toFixed(1) + ' %'}</text>`
      + `<text x="49" y="67.5" text-anchor="middle" font-size="16" font-weight="700" fill="#123530">${options.whole.fatKg === null ? '—' : options.whole.fatKg.toFixed(1) + ' kg'}</text>` : '');
  const defs = `<defs><clipPath id="${clipId}"><path d="${bodyOutline}"/></clipPath>`
    + `<linearGradient id="${sheenId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ffffff" stop-opacity="0.34"/><stop offset="48%" stop-color="#ffffff" stop-opacity="0.08"/><stop offset="100%" stop-color="#123530" stop-opacity="0.07"/></linearGradient></defs>`;
  return `<svg viewBox="0 0 300 440" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${!fat ? '部位肌肉量' : '部位體脂率'}人形圖" font-family="'Noto Sans TC','Microsoft JhengHei','PingFang TC',sans-serif">${defs}${silhouette}${labels}</svg>`;
}

export function figureLegend(mode: 'muscle' | 'fat'): string {
  return mode === 'muscle'
    ? `<span><i style="background:${palette.above}"></i>肌肉評分 +</span><span><i style="background:${palette.standard}"></i>0</span><span><i style="background:${palette.below}"></i>−</span>`
    : '<span>部位體脂率沒有公開的標準範圍，只標示數值；部位脂肪重（約 kg）由部位肌肉量與體脂率推算，並調整為加總等於全身體脂肪重，為估計值</span>';
}
