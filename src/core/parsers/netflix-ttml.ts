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
  unpairedTags: ['br', 'tt:br'],
});

const VTT_TAG_RE = /<\/?(?:c|i|b|u|v|lang|ruby|rt)(?:[.\s][^>]*)?>|<\d{1,2}:\d{2}(?::\d{2})?[.,]\d+>/gi;

export function stripVttTags(raw: string): string {
  return raw.replace(VTT_TAG_RE, '');
}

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

  // Offset formats: "450ms", "12.5s", "2m", "1h", "12f"
  const msMatch = /^(\d+(?:\.\d+)?)ms$/i.exec(s);
  if (msMatch) return Math.round(Number(msMatch[1]));

  const secMatch = /^(\d+(?:\.\d+)?)s$/i.exec(s);
  if (secMatch) return Math.round(Number(secMatch[1]) * 1000);

  const minMatch = /^(\d+(?:\.\d+)?)m$/i.exec(s);
  if (minMatch) return Math.round(Number(minMatch[1]) * 60_000);

  const hourMatch = /^(\d+(?:\.\d+)?)h$/i.exec(s);
  if (hourMatch) return Math.round(Number(hourMatch[1]) * 3_600_000);

  const fps = frameRate > 0 ? frameRate : 24;
  const fMatch = /^(\d+(?:\.\d+)?)f$/i.exec(s);
  if (fMatch) return Math.round((Number(fMatch[1]) / fps) * 1000);

  // Frame-based clock format: "HH:MM:SS:FF" or "HH:MM:SS:FF.sub"
  const frameMatch = /^(\d+):(\d{2}):(\d{2}):(\d{2,3}(?:\.\d+)?)$/.exec(s);
  if (frameMatch) {
    const h = Number(frameMatch[1]);
    const m = Number(frameMatch[2]);
    const sec = Number(frameMatch[3]);
    const frames = Number(frameMatch[4]);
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

  const shortClockMatch = /^(\d{1,2}):(\d{2})(?:[.,](\d+))?$/.exec(s);
  if (shortClockMatch) {
    const m = Number(shortClockMatch[1]);
    const sec = Number(shortClockMatch[2]);
    const frac = shortClockMatch[3] ? Number(`0.${shortClockMatch[3]}`) : 0;
    return Math.round((m * 60 + sec + frac) * 1000);
  }

  return null;
}

interface PendingTtmlCue {
  startMs: number;
  endMs: number | null;
  parentEndMs: number | null;
  text: string;
}

function localTagName(tag: string): string {
  const idx = tag.indexOf(':');
  return (idx >= 0 ? tag.slice(idx + 1) : tag).toLowerCase();
}

function isNonDialogueTag(tagName: string, getAttr: (name: string) => string | undefined): boolean {
  const lower = tagName.toLowerCase();
  const local = localTagName(tagName);
  if (local === 'metadata' || lower.startsWith('ttm:') || local === 'rt' || local === 'rp') {
    return true;
  }
  const ruby = (getAttr('tts:ruby') || getAttr('ruby') || '').toLowerCase();
  return ruby === 'text' || ruby === 'delimiter';
}

function resolveFrameRate(
  rawFpsStr: string | undefined,
  multRaw: string | undefined,
  fallback: number,
): number {
  const rawFps = Number(rawFpsStr);
  if (!Number.isFinite(rawFps) || rawFps <= 0) return fallback;
  if (multRaw) {
    const parts = multRaw.trim().split(/\s+/).map(Number);
    if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
      return rawFps * (parts[0] / parts[1]);
    }
  }
  return rawFps;
}

function finalizePendingCues(pending: PendingTtmlCue[]): RawCue[] {
  pending.sort((a, b) => a.startMs - b.startMs);
  const cues: RawCue[] = [];
  for (let i = 0; i < pending.length; i++) {
    const item = pending[i];
    let endMs = item.endMs;
    if (endMs === null) {
      let nextStart: number | null = null;
      for (let j = i + 1; j < pending.length; j++) {
        if (pending[j].startMs > item.startMs) {
          nextStart = pending[j].startMs;
          break;
        }
      }
      let inferred = nextStart ?? item.parentEndMs ?? item.startMs + 3000;
      if (item.parentEndMs !== null && item.parentEndMs > item.startMs) {
        inferred = Math.min(inferred, item.parentEndMs);
      }
      endMs = inferred;
    }
    if (endMs > item.startMs && item.text) {
      cues.push({ startMs: item.startMs, endMs, text: item.text });
    }
  }
  return cues;
}

function collectDomText(node: Node): string {
  if (node.nodeType === 3 || node.nodeType === 4) {
    return node.nodeValue || '';
  }
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const tag = el.tagName || el.localName || '';
  if (isNonDialogueTag(tag, (name) => el.getAttribute(name) ?? undefined)) {
    return '';
  }
  if (localTagName(tag) === 'br') {
    return ' ';
  }
  let out = '';
  for (let i = 0; i < el.childNodes.length; i++) {
    out += collectDomText(el.childNodes[i]);
  }
  return out;
}

function parseTtmlWithDom(trimmed: string): RawCue[] | null {
  if (typeof DOMParser === 'undefined') return null;
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(trimmed, 'application/xml');
  } catch {
    return null;
  }
  if (doc.getElementsByTagName('parsererror').length > 0 || !doc.documentElement) {
    return null;
  }

  let tickRate = 10_000_000;
  let frameRate = 24;
  const pending: PendingTtmlCue[] = [];

  const getAttr = (el: Element, name: string): string | undefined => {
    const val = el.getAttribute(name);
    return val === null ? undefined : val;
  };

  const walkTimedSpans = (parent: Element, parentOffset: number, parentEndMs: number | null) => {
    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i];
      const tag = child.tagName || child.localName || '';
      if (isNonDialogueTag(tag, (name) => getAttr(child, name))) continue;
      if (localTagName(tag) === 'span') {
        const localBegin = parseTimeExpression(getAttr(child, 'begin'), tickRate, frameRate);
        if (localBegin !== null) {
          const startMs = parentOffset + localBegin;
          let localEnd = parseTimeExpression(getAttr(child, 'end'), tickRate, frameRate);
          if (localEnd === null) {
            const durMs = parseTimeExpression(getAttr(child, 'dur'), tickRate, frameRate);
            if (durMs !== null) localEnd = localBegin + durMs;
          }
          const endMs = localEnd !== null ? parentOffset + localEnd : null;
          const text = cleanCueText(collectDomText(child));
          if (text) pending.push({ startMs, endMs, parentEndMs, text });
          continue;
        }
      }
      walkTimedSpans(child, parentOffset, parentEndMs);
    }
  };

  const walk = (el: Element, parentOffset: number, parentEndMs: number | null) => {
    const tag = el.tagName || el.localName || '';
    if (isNonDialogueTag(tag, (name) => getAttr(el, name))) return;
    const local = localTagName(tag);

    if (local === 'tt') {
      const rawRate = Number(getAttr(el, 'ttp:tickRate') || getAttr(el, 'tickRate'));
      if (Number.isFinite(rawRate) && rawRate > 0) tickRate = rawRate;
      frameRate = resolveFrameRate(
        getAttr(el, 'ttp:frameRate') || getAttr(el, 'frameRate'),
        getAttr(el, 'ttp:frameRateMultiplier') || getAttr(el, 'frameRateMultiplier'),
        frameRate,
      );
      for (let i = 0; i < el.children.length; i++) walk(el.children[i], parentOffset, parentEndMs);
      return;
    }

    if (local === 'body' || local === 'div') {
      const localBegin = parseTimeExpression(getAttr(el, 'begin'), tickRate, frameRate);
      const nextOffset = localBegin !== null ? parentOffset + localBegin : parentOffset;
      let localEnd = parseTimeExpression(getAttr(el, 'end'), tickRate, frameRate);
      if (localEnd === null) {
        const durMs = parseTimeExpression(getAttr(el, 'dur'), tickRate, frameRate);
        if (durMs !== null) localEnd = (localBegin ?? 0) + durMs;
      }
      let nextParentEnd = localEnd !== null ? parentOffset + localEnd : parentEndMs;
      if (parentEndMs !== null && nextParentEnd !== null) {
        nextParentEnd = Math.min(parentEndMs, nextParentEnd);
      }
      for (let i = 0; i < el.children.length; i++) walk(el.children[i], nextOffset, nextParentEnd);
      return;
    }

    if (local === 'p') {
      const localBegin = parseTimeExpression(getAttr(el, 'begin'), tickRate, frameRate);
      if (localBegin !== null) {
        const startMs = parentOffset + localBegin;
        let localEnd = parseTimeExpression(getAttr(el, 'end'), tickRate, frameRate);
        if (localEnd === null) {
          const durMs = parseTimeExpression(getAttr(el, 'dur'), tickRate, frameRate);
          if (durMs !== null) localEnd = localBegin + durMs;
        }
        const endMs = localEnd !== null ? parentOffset + localEnd : null;
        const text = cleanCueText(collectDomText(el));
        if (text) pending.push({ startMs, endMs, parentEndMs, text });
      } else {
        walkTimedSpans(el, parentOffset, parentEndMs);
      }
      return;
    }

    for (let i = 0; i < el.children.length; i++) walk(el.children[i], parentOffset, parentEndMs);
  };

  walk(doc.documentElement, 0, null);
  return finalizePendingCues(pending);
}

function collectOrderedText(nodes: OrderedNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    const attrs = node[':@'] || {};
    for (const key of Object.keys(node)) {
      if (key === ':@') continue;
      if (key === '#text') {
        parts.push(String(node[key]));
        continue;
      }
      if (isNonDialogueTag(key, (name) => attrs[name])) continue;
      if (localTagName(key) === 'br') {
        parts.push(' ');
        if (Array.isArray(node[key]) && (node[key] as OrderedNode[]).length > 0) {
          parts.push(collectOrderedText(node[key] as OrderedNode[]));
        }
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

  const domResult = parseTtmlWithDom(trimmed);
  if (domResult) return domResult;

  const doc = orderedParser.parse(trimmed) as OrderedNode[];

  let tickRate = 10_000_000;
  let frameRate = 24;
  const pending: PendingTtmlCue[] = [];

  const walkTimedSpans = (nodes: OrderedNode[], parentOffset: number, parentEndMs: number | null) => {
    for (const node of nodes) {
      const attrs = node[':@'] || {};
      for (const key of Object.keys(node)) {
        if (key === ':@' || key === '#text' || key === '?xml') continue;
        const children = node[key];
        if (!Array.isArray(children) || isNonDialogueTag(key, (name) => attrs[name])) continue;
        if (localTagName(key) === 'span') {
          const localBegin = parseTimeExpression(attrs.begin, tickRate, frameRate);
          if (localBegin !== null) {
            const startMs = parentOffset + localBegin;
            let localEnd = parseTimeExpression(attrs.end, tickRate, frameRate);
            if (localEnd === null && attrs.dur) {
              const durMs = parseTimeExpression(attrs.dur, tickRate, frameRate);
              if (durMs !== null) localEnd = localBegin + durMs;
            }
            const endMs = localEnd !== null ? parentOffset + localEnd : null;
            const text = cleanCueText(collectOrderedText(children as OrderedNode[]));
            if (text) pending.push({ startMs, endMs, parentEndMs, text });
            continue;
          }
        }
        walkTimedSpans(children as OrderedNode[], parentOffset, parentEndMs);
      }
    }
  };

  const walk = (nodes: OrderedNode[], parentOffset: number, parentEndMs: number | null) => {
    for (const node of nodes) {
      const attrs = node[':@'] || {};
      for (const key of Object.keys(node)) {
        if (key === ':@' || key === '#text' || key === '?xml') continue;
        const children = node[key];
        if (!Array.isArray(children)) continue;
        if (isNonDialogueTag(key, (name) => attrs[name])) continue;
        const local = localTagName(key);

        if (local === 'tt') {
          const rawRate = Number(attrs['ttp:tickRate'] || attrs.tickRate);
          if (Number.isFinite(rawRate) && rawRate > 0) tickRate = rawRate;
          frameRate = resolveFrameRate(
            attrs['ttp:frameRate'] || attrs.frameRate,
            attrs['ttp:frameRateMultiplier'] || attrs.frameRateMultiplier,
            frameRate,
          );
          walk(children as OrderedNode[], parentOffset, parentEndMs);
          continue;
        }

        if (local === 'body' || local === 'div') {
          const localBegin = parseTimeExpression(attrs.begin, tickRate, frameRate);
          const nextOffset = localBegin !== null ? parentOffset + localBegin : parentOffset;
          let localEnd = parseTimeExpression(attrs.end, tickRate, frameRate);
          if (localEnd === null && attrs.dur) {
            const durMs = parseTimeExpression(attrs.dur, tickRate, frameRate);
            if (durMs !== null) localEnd = (localBegin ?? 0) + durMs;
          }
          let nextParentEnd = localEnd !== null ? parentOffset + localEnd : parentEndMs;
          if (parentEndMs !== null && nextParentEnd !== null) {
            nextParentEnd = Math.min(parentEndMs, nextParentEnd);
          }
          walk(children as OrderedNode[], nextOffset, nextParentEnd);
          continue;
        }

        if (local === 'p') {
          const localBegin = parseTimeExpression(attrs.begin, tickRate, frameRate);
          if (localBegin !== null) {
            const startMs = parentOffset + localBegin;
            let localEnd = parseTimeExpression(attrs.end, tickRate, frameRate);
            if (localEnd === null && attrs.dur) {
              const durMs = parseTimeExpression(attrs.dur, tickRate, frameRate);
              if (durMs !== null) localEnd = localBegin + durMs;
            }
            const endMs = localEnd !== null ? parentOffset + localEnd : null;
            const text = cleanCueText(collectOrderedText(children as OrderedNode[]));
            if (text) pending.push({ startMs, endMs, parentEndMs, text });
          } else {
            walkTimedSpans(children as OrderedNode[], parentOffset, parentEndMs);
          }
          continue;
        }

        walk(children as OrderedNode[], parentOffset, parentEndMs);
      }
    }
  };

  walk(doc, 0, null);
  return finalizePendingCues(pending);
}

export function parseWebVtt(vtt: string): RawCue[] {
  const lines = vtt.replace(/^\ufeff/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const cues: RawCue[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line || line.startsWith('WEBVTT')) {
      i++;
      continue;
    }

    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(line)) {
      i++;
      while (i < lines.length && lines[i].trim() !== '') {
        i++;
      }
      continue;
    }

    const timeMatch = /^((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d+)\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d+)/.exec(line);
    if (!timeMatch) {
      i++;
      continue;
    }

    const startMs = parseTimeExpression(timeMatch[1], 10_000_000);
    const endMs = parseTimeExpression(timeMatch[2], 10_000_000);
    i++;

    const textLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== '') {
      const stripped = stripVttTags(lines[i]).trim();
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
