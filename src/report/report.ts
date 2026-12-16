import type { BodyComposition } from '../bluetooth/bodyComposition';
import { barModel, fmt, type BarItem } from '../ui/bodyBars';
import { wholeBodyBars, type Goals, type ReportProfile } from '../ui/bodyFigure';
import { figureSvg } from '../ui/figure';

/** Mobile-first, InBody-style report drawn as a single SVG, then rasterised to lossless PNG for saving or sharing. */
export interface ReportInput {
  name: string; profile: ReportProfile | null; measuredAt: Date; detail: BodyComposition;
  history: { at: Date; weight: number | null; fat: number | null; muscle: number | null }[];
  previous?: BodyComposition | null; goals?: Goals;
}

const W = 900;
const PAD = 44;
const CONTENT_W = W - PAD * 2;
const font = `'Noto Sans TC','Microsoft JhengHei','PingFang TC','Heiti TC',sans-serif`;
const ink = '#123530', muted = '#3d5952', line = '#d4e2db', brand = '#0b5b4b';
const stateColor = { low: '#3b739c', normal: '#177557', high: '#b85d19', plain: '#2a4a43' };
const pillColor = { low: ['#dceaf5', '#2a5a80'], normal: ['#d3ecdf', '#145e46'], high: ['#f7e0c8', '#8f4710'], plain: ['#eaf0ee', '#3d5752'] } as const;
const xml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const taipei = (d: Date, withTime = true) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  return withTime ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` : `${p.year}-${p.month}-${p.day}`;
};

const textWidth = (s: string, size: number) =>
  [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? size * 1.02 : size * 0.58), 0);

function wrapLines(text: string, maxWidth: number, fontSize: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const ch of [...text]) {
    if (cur && textWidth(cur + ch, fontSize) > maxWidth) {
      const cut = Math.max(cur.lastIndexOf('；'), cur.lastIndexOf('，'), cur.lastIndexOf('。'));
      if (cut > Math.floor(cur.length * 0.4)) {
        lines.push(cur.slice(0, cut + 1));
        cur = cur.slice(cut + 1) + ch;
      } else {
        lines.push(cur);
        cur = ch;
      }
    } else {
      cur += ch;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function section(y: number, title: string, rightNote = '') {
  return `<rect x="${PAD}" y="${y}" width="${CONTENT_W}" height="44" rx="8" fill="#e8f2ec"/>`
    + `<text x="${PAD + 18}" y="${y + 30}" font-size="24" font-weight="700" fill="${brand}">${xml(title)}</text>`
    + (rightNote ? `<text x="${W - PAD - 18}" y="${y + 29}" text-anchor="end" font-size="16" font-weight="600" fill="${muted}">${xml(rightNote)}</text>` : '');
}

/** Three full-width stacked trend cards (weight, body fat, muscle) over recent measurements. */
function trends(input: ReportInput, y: number): { svg: string; height: number } {
  const rows = input.history.filter(r => +r.at <= +input.measuredAt).slice(-12);
  const metrics = [
    ['體重', 'kg', 'weight', '#b85d19', input.goals?.weightKg ?? null],
    ['體脂率', '%', 'fat', '#3b739c', input.goals?.bodyFatPct ?? null],
    ['肌肉量', 'kg', 'muscle', '#177557', null],
  ] as const;
  const cardH = 164, gap = 14;
  let out = section(y, '近期趨勢', `最近 ${rows.length} 次`);
  const startY = y + 56;
  metrics.forEach(([label, unit, key, color, goal], i) => {
    const top = startY + i * (cardH + gap);
    const pts = rows.map(r => ({ at: r.at, v: r[key] })).filter((p): p is { at: Date; v: number } => p.v !== null);
    const px = { l: PAD + 26, r: W - PAD - 108, t: top + 54, b: top + cardH - 38 };
    out += `<rect x="${PAD}" y="${top}" width="${CONTENT_W}" height="${cardH}" rx="12" fill="#f7faf8" stroke="#e2ece7"/>`
      + `<text x="${PAD + 20}" y="${top + 32}" font-size="20" font-weight="700" fill="${ink}">${label}<tspan font-size="16" font-weight="500" fill="${muted}"> ${unit}</tspan></text>`;
    if (!pts.length) {
      out += `<text x="${W / 2}" y="${top + cardH / 2 + 12}" text-anchor="middle" font-size="18" fill="${muted}">無資料</text>`;
      return;
    }
    const last = pts[pts.length - 1], first = pts[0], delta = last.v - first.v;
    const deltaText = pts.length > 1
      ? `${taipei(first.at, false).slice(5)} 起 ${delta > 0 ? '▲' : delta < 0 ? '▼' : ''}${Math.abs(delta).toFixed(1)} ${unit}`
      : '量測兩次以上就會顯示變化';
    out += `<text x="${W - PAD - 20}" y="${top + 31}" text-anchor="end" font-size="16" font-weight="600" fill="${muted}">${xml(deltaText)}</text>`;
    const vals = pts.map(p => p.v);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const pad = Math.max((hi - lo) * 0.18, 0.5); lo -= pad; hi += pad;
    const goalShown = goal !== null && goal >= lo && goal <= hi;
    const t0 = +first.at, t1 = +last.at;
    const sx = (at: Date) => t1 === t0 ? (px.l + px.r) / 2 : px.l + 10 + (+at - t0) / (t1 - t0) * (px.r - px.l - 20);
    const sy = (v: number) => px.b - (v - lo) / (hi - lo) * (px.b - px.t);
    if (goal !== null && !goalShown) {
      out += `<text x="${W / 2}" y="${top + cardH - 13}" text-anchor="middle" font-size="15" font-weight="700" fill="${brand}">目標 ${goal} ${unit}（還差 ${Math.abs(last.v - goal).toFixed(1)}）</text>`;
    }
    if (goalShown) {
      const gy = sy(goal);
      const labelY = gy - 6 < px.t + 10 ? gy + 18 : gy - 6;
      out += `<line x1="${px.l}" x2="${px.r}" y1="${gy.toFixed(1)}" y2="${gy.toFixed(1)}" stroke="${brand}" stroke-width="1.8" stroke-dasharray="6 4"/>`
        + `<text x="${px.l + 4}" y="${labelY.toFixed(1)}" font-size="15" font-weight="700" fill="${brand}">目標 ${goal} ${unit}</text>`;
    }
    if (pts.length > 1) {
      out += `<polyline points="${pts.map(p => `${sx(p.at).toFixed(1)},${sy(p.v).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    out += pts.map(p => `<circle cx="${sx(p.at).toFixed(1)}" cy="${sy(p.v).toFixed(1)}" r="${p === last ? 6.5 : 4}" fill="${p === last ? color : '#ffffff'}" stroke="${color}" stroke-width="2.5"/>`).join('')
      + `<text x="${(Math.min(sx(last.at), px.r) + 14).toFixed(1)}" y="${(sy(last.v) + 7).toFixed(1)}" font-size="22" font-weight="700" fill="${ink}">${last.v.toFixed(1)}</text>`
      + (pts.length > 1 ? `<text x="${px.l}" y="${top + cardH - 13}" font-size="15" fill="${muted}">${taipei(first.at, false)}</text>` : '')
      + `<text x="${px.r}" y="${top + cardH - 13}" text-anchor="end" font-size="15" fill="${muted}">${taipei(last.at, false)}</text>`;
  });
  return { svg: out, height: 56 + metrics.length * cardH + (metrics.length - 1) * gap };
}

/** Two-tier mobile-sharp bar rows: label + value/verdict above, full-width track + ticks + gap/change below. */
function bars(items: BarItem[], y: number): { svg: string; height: number } {
  const trackX = PAD + 8, trackW = CONTENT_W - 16, rightX = W - PAD - 8;
  let top = y;
  const parts: string[] = [];
  for (const item of items) {
    const m = barModel(item);
    const label = `<text x="${trackX}" y="${top + 27}" font-size="22" font-weight="700" fill="${ink}">${xml(item.label)}<tspan font-size="16" font-weight="500" fill="${muted}"> ${xml(item.unit)}</tspan></text>`;
    if (!m) {
      const h = 72;
      parts.push(
        `${label}<text x="${rightX}" y="${top + 28}" text-anchor="end" font-size="26" font-weight="700" fill="${muted}">—</text>`
        + `<rect x="${trackX}" y="${top + 40}" width="${trackW}" height="18" rx="4" fill="#f1f4f2"/>`
        + `<line x1="${PAD}" x2="${W - PAD}" y1="${top + h - 1}" y2="${top + h - 1}" stroke="#e3ece7"/>`,
      );
      top += h;
      continue;
    }
    const px = (pct: number) => trackX + trackW * pct / 100;
    const trackY = top + (m.goalAt !== null ? 56 : 40);
    const zones = m.zones
      ? `<rect x="${trackX}" y="${trackY}" width="${(trackW * m.zones.low / 100).toFixed(1)}" height="18" rx="4" fill="#eaefed"/>`
        + `<rect x="${px(m.zones.low).toFixed(1)}" y="${trackY}" width="${(trackW * (m.zones.high - m.zones.low) / 100).toFixed(1)}" height="18" fill="#cae4d6"/>`
        + `<rect x="${px(m.zones.high).toFixed(1)}" y="${trackY}" width="${(trackW * (100 - m.zones.high) / 100).toFixed(1)}" height="18" rx="4" fill="#f6e3ce"/>`
      : '';
    const goalLabelX = m.goalAt !== null ? Math.max(trackX + 46, Math.min(rightX - 46, px(m.goalAt))) : 0;
    const lines = [m.markerAt, m.zeroAt].filter((v): v is number => v !== null)
      .map(at => `<rect x="${(px(at) - 1.25).toFixed(1)}" y="${trackY - 4}" width="2.5" height="26" fill="${ink}" opacity="0.75"/>`).join('')
      + (m.goalAt !== null
        ? `<rect x="${(px(m.goalAt) - 1.5).toFixed(1)}" y="${trackY - 6}" width="3" height="30" fill="${brand}"/>`
          + `<text x="${goalLabelX.toFixed(1)}" y="${trackY - 10}" text-anchor="middle" font-size="15" font-weight="700" fill="${brand}">目標 ${fmt(item.goal!, item.digits)}</text>`
        : '');
    const ticks = m.ticks.map(t => {
      const anchor = t.at < 6 ? 'start' : t.at > 94 ? 'end' : 'middle';
      return `<text x="${px(t.at).toFixed(1)}" y="${trackY + 36}" text-anchor="${anchor}" font-size="${t.strong ? 16 : 15}" fill="${t.strong ? ink : muted}" font-weight="${t.strong ? 700 : 500}">${xml(t.label)}</text>`;
    }).join('');
    const fill = `<rect x="${px(m.fillFrom).toFixed(1)}" y="${trackY + 4}" width="${Math.max(4, trackW * m.fillWidth / 100).toFixed(1)}" height="10" rx="5" fill="${stateColor[m.state]}"/>`;
    const [pillBg, pillInk] = pillColor[m.state];
    const pillW = Math.ceil(textWidth(m.verdict, 16) + 28);
    const pillX = rightX - pillW;
    const result = `<text x="${pillX - 14}" y="${top + 29}" text-anchor="end" font-size="28" font-weight="700" fill="${ink}">${fmt(m.value, item.digits)}</text>`
      + `<rect x="${pillX}" y="${top + 4}" width="${pillW}" height="30" rx="15" fill="${pillBg}"/>`
      + `<text x="${pillX + pillW / 2}" y="${top + 25}" text-anchor="middle" font-size="16" font-weight="700" fill="${pillInk}">${xml(m.verdict)}</text>`;

    let curY = trackY + (m.ticks.length ? 42 : 24);
    const metaLeft = [m.gap, m.goalText].filter(Boolean).join('　・　');
    let metaSvg = '';
    if (metaLeft || m.change) {
      curY += 18;
      metaSvg = (metaLeft ? `<text x="${trackX}" y="${curY}" font-size="16" fill="${muted}">${xml(metaLeft)}</text>` : '')
        + (m.change ? `<text x="${rightX}" y="${curY}" text-anchor="end" font-size="16" font-weight="600" fill="${ink}">${xml(m.change)}</text>` : '');
      curY += 8;
    }

    let formulaSvg = '';
    if (item.formula) {
      const fLines = item.formula.includes('；')
        ? item.formula.split('；').flatMap((part, idx, arr) => wrapLines(idx < arr.length - 1 ? `${part}；` : part, trackW - 28, 15))
        : wrapLines(item.formula, trackW - 28, 15);
      const boxY = curY + 4, boxH = 14 + fLines.length * 22;
      formulaSvg = `<rect x="${trackX}" y="${boxY}" width="${trackW}" height="${boxH}" rx="6" fill="#f1f6f3"/>`
        + fLines.map((ln, idx) => `<text x="${trackX + 14}" y="${boxY + 22 + idx * 22}" font-size="15" fill="${ink}">${xml(ln)}</text>`).join('');
      curY = boxY + boxH + 6;
    }

    const rowBottom = curY + 10;
    parts.push(
      `${label}<rect x="${trackX}" y="${trackY}" width="${trackW}" height="18" rx="4" fill="#f2f6f4"/>${zones}${lines}${fill}${ticks}${result}${metaSvg}${formulaSvg}`
      + `<line x1="${PAD}" x2="${W - PAD}" y1="${rowBottom - 1}" y2="${rowBottom - 1}" stroke="#e3ece7"/>`,
    );
    top = rowBottom;
  }
  return { svg: parts.join(''), height: top - y };
}

function renderReport(input: ReportInput, scale = 1): { svg: string; width: number; height: number } {
  const { detail: d, profile } = input;
  const all = wholeBodyBars(d, profile, input.previous ?? null, input.goals ?? {});
  const pick = (...labels: string[]) => labels.map(l => all.find(b => b.label === l)!).filter(Boolean);
  const info: [string, string, number][] = [
    ['性別', profile ? (profile.sex === 'male' ? '男' : '女') : '—', 0],
    ['年齡', profile ? `${profile.age} 歲` : '—', 136],
    ['身高', profile ? `${profile.heightCm.toFixed(1)} cm` : d.heightCm ? `${d.heightCm.toFixed(1)} cm` : '—', 292],
    ['量測時間', taipei(input.measuredAt), 500],
  ];

  const header = `<rect width="${W}" height="136" fill="${brand}"/>`
    + `<text x="${PAD}" y="68" font-size="38" font-weight="800" fill="#ffffff">身體組成分析報告</text>`
    + `<text x="${PAD + 2}" y="106" font-size="18" fill="#d8efe3">Body Composition Report・RD-545</text>`
    + `<text x="${W - PAD}" y="68" text-anchor="end" font-size="22" font-weight="600" fill="#ffffff">${xml(taipei(input.measuredAt))}</text>`
    + `<text x="${W - PAD}" y="104" text-anchor="end" font-size="16" fill="#d8efe3">台北時間</text>`;

  const nameChars = Math.max(1, [...input.name].length);
  const nameSize = Math.max(24, Math.min(44, Math.floor(CONTENT_W / nameChars * 0.92)));
  let y = 156, out = '';
  out += `<text x="${PAD}" y="${y + 40}" font-size="${nameSize}" font-weight="800" fill="${ink}">${xml(input.name)}</text>`;
  const infoY = y + 58;
  out += `<rect x="${PAD}" y="${infoY}" width="${CONTENT_W}" height="74" rx="10" fill="#f4f8f6" stroke="#e2ece7"/>`
    + info.map(([k, v, dx]) =>
      `<text x="${PAD + 22 + dx}" y="${infoY + 26}" font-size="15" font-weight="600" fill="${muted}">${k}</text>`
      + `<text x="${PAD + 22 + dx}" y="${infoY + 58}" font-size="${k === '量測時間' ? 22 : 24}" font-weight="700" fill="${ink}">${xml(v)}</text>`,
    ).join('');
  y = infoY + 94;

  for (const [title, labels] of [
    ['肌肉脂肪分析', ['體重', '四肢肌肉指數']],
    ['肥胖分析', ['BMI', '體脂率', '體脂肪重', '內臟脂肪']],
    ['其他指標', ['體水分率', '肌肉品質', '代謝年齡', '肌肉評分']],
  ] as const) {
    out += section(y, title); y += 54;
    const b = bars(pick(...labels), y); out += b.svg; y += b.height + 16;
  }

  out += section(y, '部位分析'); y += 56;
  const figCardGap = 20, figCardW = (CONTENT_W - figCardGap) / 2;
  const figW = 390, figH = 572, figCardH = 44 + figH + 14;
  const leftCardX = PAD, rightCardX = PAD + figCardW + figCardGap;
  const wholeFatKg = d.weightKg !== null && d.bodyFatPct !== null ? d.weightKg * d.bodyFatPct / 100 : null;
  out += `<rect x="${leftCardX}" y="${y}" width="${figCardW}" height="${figCardH}" rx="12" fill="#f7faf8" stroke="#e2ece7"/>`
    + `<text x="${leftCardX + figCardW / 2}" y="${y + 32}" text-anchor="middle" font-size="20" font-weight="700" fill="${brand}">部位肌肉量</text>`
    + `<svg x="${leftCardX + (figCardW - figW) / 2}" y="${y + 44}" width="${figW}" height="${figH}">${figureSvg(d.segments, { mode: 'muscle' })}</svg>`
    + `<rect x="${rightCardX}" y="${y}" width="${figCardW}" height="${figCardH}" rx="12" fill="#f7faf8" stroke="#e2ece7"/>`
    + `<text x="${rightCardX + figCardW / 2}" y="${y + 32}" text-anchor="middle" font-size="20" font-weight="700" fill="${brand}">部位體脂率・脂肪重</text>`
    + `<svg x="${rightCardX + (figCardW - figW) / 2}" y="${y + 44}" width="${figW}" height="${figH}">${figureSvg(d.segments, { mode: 'fat', whole: { fatPct: d.bodyFatPct, fatKg: wholeFatKg } })}</svg>`;
  y += figCardH + 24;

  const history = trends(input, y);
  out += history.svg;
  y += history.height + 24;

  const sources = [...new Set(all.map(b => b.range?.source).filter(Boolean))].join('；');
  const sourceLines = wrapLines(`標準出處：${sources || '—'}`, CONTENT_W, 15);
  const disclaimerLines = wrapLines('本報告依 TANITA RD-545 量測結果產生，僅供健康管理參考，不能取代醫療診斷；四肢肌肉指數與部位脂肪重（約）為推算值，僅供參考。', CONTENT_W, 15);
  let footerY = y;
  let footer = `<line x1="${PAD}" x2="${W - PAD}" y1="${footerY}" y2="${footerY}" stroke="${line}"/>`;
  footerY += 28;
  for (const ln of sourceLines) {
    footer += `<text x="${PAD}" y="${footerY}" font-size="15" fill="${muted}">${xml(ln)}</text>`;
    footerY += 23;
  }
  footerY += 6;
  for (const ln of disclaimerLines) {
    footer += `<text x="${PAD}" y="${footerY}" font-size="15" fill="${muted}">${xml(ln)}</text>`;
    footerY += 23;
  }

  const H = Math.ceil(footerY + 14);
  const width = Math.round(W * scale), height = Math.round(H * scale);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${W} ${H}" font-family="${font}"><rect width="${W}" height="${H}" fill="#ffffff"/>${header}${out}${footer}</svg>`;
  return { svg, width, height };
}

export function buildReportSvg(input: ReportInput, scale = 1): string {
  return renderReport(input, scale).svg;
}

/**
 * Renders the report as a mobile-sharp 1800px-wide lossless PNG (2× of the 900px logical layout) and downloads
 * the original file. Staying around ~10–11 MP avoids aggressive mobile gallery / chat downsampling and stays well
 * under iPhone's 16.7-megapixel canvas limit.
 */
export async function exportReport(input: ReportInput): Promise<{ name: string; width: number; height: number; bytes: number }> {
  const scale = 2;
  const { svg, width, height } = renderReport(input, scale);
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(Error('無法產生圖片')), 'image/png'));
  const name = `體組成報告-${input.name}-${taipei(input.measuredAt, false)}.png`.replace(/[\/:*?"<>|]/g, '_');
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { name, width, height, bytes: blob.size };
}
