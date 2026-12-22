import { XMLParser } from 'fast-xml-parser';
import type { RawCue } from '@/types/subtitle';
import { decodeHtmlEntities } from './youtube-json3';

type OrderedNode = Record<string, unknown> & { ':@'?: Record<string, string> };

const orderedParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  textNodeName: '#text',
  parseTagValue: false,
  trimValues: false,
});

function parseTimeExpression(
  expr: string | undefined,
  tickRate: number,
  frameRate = 24,
): number | null {
  if (!expr) return null;
  const s = expr.trim();
  if (!s) return null;

  // Netflix tick format: e.g. "123456789t"
  const tickMatch = /^(\d+(?:\.\d+)?)t$/i.exec(s);
  if (tickMatch) {
    return Math.round((Number(tickMatch[1]) / tickRate) * 1000);
  }

  // Offset seconds / ms format: "12.5s", "450ms"
  const msMatch = /^(\d+(?:\.\d+)?)ms$/i.exec(s);
  if (msMatch) return Math.round(Number(msMatch[1]));

  const secMatch = /^(\d+(?:\.\d+)?)s$/i.exec(s);
  if (secMatch) return Math.round(Number(secMatch[1]) * 1000);

  // Frame-based clock format: "HH:MM:SS:FF"
  const frameMatch = /^(\d+):(\d{2}):(\d{2}):(\d{2,3})$/.exec(s);
  if (frameMatch) {
    const h = Number(frameMatch[1]);
    const m = Number(frameMatch[2]);
    const sec = Number(frameMatch[3]);
    const frames = Number(frameMatch[4]);
    const fps = frameRate > 0 ? frameRate : 24;
    return Math.round((h * 3600 + m * 60 + sec + frames / fps) * 1000);
  }

  // Clock time format: "HH:MM:SS.mmm"
  const clockMatch = /^(\d+):(\d{2}):(\d{2})(?:[.,](\d+))?$/.exec(s);
  if (clockMatch) {
    const h = Number(clockMatch[1]);
    const m = Number(clockMatch[2]);
    const sec = Number(clockMatch[3]);
    const frac = clockMatch[4] ? Number(`0.${clockMatch[4]}`) : 0;
    return Math.round((h * 3600 + m * 60 + sec + frac) * 1000);
  }

  const shortClockMatch = /^(\d+):(\d{2})(?:[.,](\d+))?$/.exec(s);
  if (shortClockMatch) {
    const m = Number(shortClockMatch[1]);
    const sec = Number(shortClockMatch[2]);
    const frac = shortClockMatch[3] ? Number(`0.${shortClockMatch[3]}`) : 0;
    return Math.round((m * 60 + sec + frac) * 1000);
  }

  return null;
}

function collectOrderedText(nodes: OrderedNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    for (const key of Object.keys(node)) {
      if (key === ':@') continue;
      if (key === '#text') {
        parts.push(String(node[key]));
      } else if (key === 'br' || key.endsWith(':br')) {
        parts.push(' ');
      } else if (Array.isArray(node[key])) {
        parts.push(collectOrderedText(node[key] as OrderedNode[]));
      }
    }
  }
  return parts.join('');
}

function cleanCueText(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/\u200b|\ufeff/g, '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function parseNetflixTtml(xml: string): RawCue[] {
  const trimmed = xml.replace(/^\ufeff/, '').trim();
  if (!trimmed) return [];
  const doc = orderedParser.parse(trimmed) as OrderedNode[];

  let tickRate = 10_000_000;
  let frameRate = 24;
  const cues: RawCue[] = [];

  const walk = (nodes: OrderedNode[]) => {
    for (const node of nodes) {
      const attrs = node[':@'] || {};
      for (const key of Object.keys(node)) {
        if (key === ':@' || key === '#text' || key === '?xml') continue;
        const children = node[key];
        if (!Array.isArray(children)) continue;

        if (key === 'tt' || key.endsWith(':tt')) {
          const rawRate = Number(attrs['ttp:tickRate'] || attrs.tickRate);
          if (Number.isFinite(rawRate) && rawRate > 0) tickRate = rawRate;
          const rawFps = Number(attrs['ttp:frameRate'] || attrs.frameRate);
          if (Number.isFinite(rawFps) && rawFps > 0) {
            const multRaw = attrs['ttp:frameRateMultiplier'] || attrs.frameRateMultiplier;
            if (multRaw) {
              const parts = multRaw.trim().split(/\s+/).map(Number);
              if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
                frameRate = rawFps * (parts[0] / parts[1]);
              } else {
                frameRate = rawFps;
              }
            } else {
              frameRate = rawFps;
            }
          }
          walk(children as OrderedNode[]);
          continue;
        }

        if (key === 'p' || key.endsWith(':p')) {
          const startMs = parseTimeExpression(attrs.begin, tickRate, frameRate);
          let endMs = parseTimeExpression(attrs.end, tickRate, frameRate);
          if (endMs === null && startMs !== null && attrs.dur) {
            const durMs = parseTimeExpression(attrs.dur, tickRate, frameRate);
            if (durMs !== null) endMs = startMs + durMs;
          }
          const text = cleanCueText(collectOrderedText(children as OrderedNode[]));
          if (startMs !== null && endMs !== null && endMs > startMs && text) {
            cues.push({ startMs, endMs, text });
          }
          continue;
        }

        walk(children as OrderedNode[]);
      }
    }
  };

  walk(doc);
  cues.sort((a, b) => a.startMs - b.startMs);
  return cues;
}

export function parseWebVtt(vtt: string): RawCue[] {
  const lines = vtt.replace(/^\ufeff/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const cues: RawCue[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line || line === 'WEBVTT' || line.startsWith('NOTE') || line.startsWith('STYLE')) {
      i++;
      continue;
    }

    const timeMatch = /^((?:\d+:)?\d{2}:\d{2}[.,]\d+)\s*-->\s*((?:\d+:)?\d{2}:\d{2}[.,]\d+)/.exec(line);
    if (!timeMatch) {
      i++;
      continue;
    }

    const startMs = parseTimeExpression(timeMatch[1], 10_000_000);
    const endMs = parseTimeExpression(timeMatch[2], 10_000_000);
    i++;

    const textLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== '') {
      const stripped = lines[i].replace(/<[^>]+>/g, '').trim();
      if (stripped) textLines.push(stripped);
      i++;
    }

    const text = cleanCueText(textLines.join(' '));
    if (startMs !== null && endMs !== null && endMs > startMs && text) {
      cues.push({ startMs, endMs, text });
    }
  }

  return cues;
}

export function parseNetflixSubtitle(raw: string, format?: 'ttml' | 'webvtt'): RawCue[] {
  const trimmed = raw.replace(/^\ufeff/, '').trim();
  if (!trimmed) return [];
  if (format === 'webvtt' || trimmed.startsWith('WEBVTT')) return parseWebVtt(trimmed);
  return parseNetflixTtml(trimmed);
}
