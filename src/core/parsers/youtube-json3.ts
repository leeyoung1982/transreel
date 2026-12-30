import { XMLParser } from 'fast-xml-parser';
import type { RawCue } from '@/types/subtitle';

export function isYouTubeShortsPath(pathname: string): boolean {
  return /^\/shorts\/[A-Za-z0-9_-]{6,}/.test(pathname || '');
}

export function extractYouTubeVideoId(search: string, pathname: string): string {
  const fromQuery = new URLSearchParams(search || '').get('v');
  if (fromQuery) return fromQuery;
  const match = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,})/.exec(pathname || '');
  return match ? match[1] : '';
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&(?:lrm|rlm);/gi, '')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/gi, (m, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d+);/g, (m, dec: string) => {
      const cp = parseInt(dec, 10);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&amp;/gi, '&');
}

function normalizeText(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/\u200b|\ufeff/g, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

interface Json3Seg {
  utf8?: string;
}

interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  aAppend?: number;
  segs?: Json3Seg[];
}

interface Json3Payload {
  events?: Json3Event[];
}

export function parseYouTubeJson3(input: string | Json3Payload): RawCue[] {
  let payload: Json3Payload;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return [];
    payload = JSON.parse(trimmed) as Json3Payload;
  } else {
    payload = input;
  }

  const events = payload?.events;
  if (!Array.isArray(events)) return [];

  const cues: RawCue[] = [];
  for (const ev of events) {
    if (!Array.isArray(ev.segs) || ev.segs.length === 0) continue;
    const rawText = ev.segs.map((s) => s.utf8 || '').join('');
    const text = normalizeText(rawText);
    if (!text) continue;

    const startMs = Math.max(0, Math.round(Number(ev.tStartMs) || 0));
    const dur = Math.round(Number(ev.dDurationMs) || 0);
    const endMs = dur > 0 ? startMs + dur : startMs + 2500;

    // YouTube ASR often emits trailing newline spacer events (aAppend: 1) with duplicated text.
    const prev = cues[cues.length - 1];
    if (prev && ev.aAppend === 1 && prev.text === text) {
      prev.endMs = Math.max(prev.endMs, endMs);
      continue;
    }

    // Merge simultaneous / near-simultaneous overlapping events so neither speaker/line is clamped away.
    if (prev && startMs >= prev.startMs && startMs - prev.startMs <= 250 && startMs < prev.endMs) {
      if (prev.text !== text) {
        prev.text = `${prev.text} ${text}`;
      }
      prev.endMs = Math.max(prev.endMs, endMs);
      continue;
    }

    cues.push({ startMs, endMs, text });
  }

  // Clamp ASR rolling overlaps so each cue cleanly hands off to the next
  for (let i = 0; i < cues.length - 1; i++) {
    const cur = cues[i];
    const next = cues[i + 1];
    if (cur.endMs > next.startMs && next.startMs > cur.startMs + 250) {
      cur.endMs = next.startMs;
    }
  }

  return cues;
}

type OrderedXmlNode = Record<string, unknown> & { ':@'?: Record<string, string> };

const orderedXmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  textNodeName: '#text',
  parseTagValue: false,
  trimValues: false,
  unpairedTags: ['br'],
});

function collectDomNodeText(node: Node): string {
  if (node.nodeType === 3 || node.nodeType === 4) {
    return node.nodeValue || '';
  }
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const local = (el.localName || el.tagName || '').toLowerCase();
  if (local === 'br') return ' ';
  let out = '';
  for (let i = 0; i < el.childNodes.length; i++) {
    out += collectDomNodeText(el.childNodes[i]);
  }
  return out;
}

function parseYouTubeXmlWithDom(trimmed: string): RawCue[] | null {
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

  const cues: RawCue[] = [];
  const textEls = doc.getElementsByTagName('text');
  if (doc.documentElement.localName === 'transcript' && textEls.length > 0) {
    for (let i = 0; i < textEls.length; i++) {
      const el = textEls[i];
      const startSec = Number(el.getAttribute('start')) || 0;
      const durSec = Number(el.getAttribute('dur')) || 2.5;
      const text = normalizeText(collectDomNodeText(el));
      if (!text) continue;
      cues.push({
        startMs: Math.max(0, Math.round(startSec * 1000)),
        endMs: Math.max(0, Math.round((startSec + Math.max(0.2, durSec)) * 1000)),
        text,
      });
    }
    return cues;
  }

  const pEls = doc.getElementsByTagName('p');
  for (let i = 0; i < pEls.length; i++) {
    const el = pEls[i];
    const startMs = Math.max(0, Math.round(Number(el.getAttribute('t')) || 0));
    const durMs = Math.max(200, Math.round(Number(el.getAttribute('d')) || 2500));
    const text = normalizeText(collectDomNodeText(el));
    if (!text) continue;
    cues.push({ startMs, endMs: startMs + durMs, text });
  }
  return cues;
}

function collectOrderedXmlText(nodes: OrderedXmlNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    for (const key of Object.keys(node)) {
      if (key === ':@') continue;
      if (key === '#text') {
        parts.push(String(node[key]));
      } else if (key.toLowerCase() === 'br') {
        parts.push(' ');
        if (Array.isArray(node[key]) && (node[key] as OrderedXmlNode[]).length > 0) {
          parts.push(collectOrderedXmlText(node[key] as OrderedXmlNode[]));
        }
      } else if (Array.isArray(node[key])) {
        parts.push(collectOrderedXmlText(node[key] as OrderedXmlNode[]));
      }
    }
  }
  return parts.join('');
}

export function parseYouTubeXml(xml: string): RawCue[] {
  const trimmed = xml.trim();
  if (!trimmed) return [];

  const domResult = parseYouTubeXmlWithDom(trimmed);
  if (domResult) return domResult;

  const doc = orderedXmlParser.parse(trimmed) as OrderedXmlNode[];
  const cues: RawCue[] = [];

  const walk = (nodes: OrderedXmlNode[], mode: 'root' | 'transcript' | 'timedtext') => {
    for (const node of nodes) {
      const attrs = node[':@'] || {};
      for (const key of Object.keys(node)) {
        if (key === ':@' || key === '#text' || key === '?xml') continue;
        const children = node[key];
        if (!Array.isArray(children)) continue;
        const lower = key.toLowerCase();

        if (lower === 'transcript') {
          walk(children as OrderedXmlNode[], 'transcript');
          continue;
        }
        if (lower === 'timedtext') {
          walk(children as OrderedXmlNode[], 'timedtext');
          continue;
        }
        if (mode === 'transcript' && lower === 'text') {
          const startSec = Number(attrs.start) || 0;
          const durSec = Number(attrs.dur) || 2.5;
          const text = normalizeText(collectOrderedXmlText(children as OrderedXmlNode[]));
          if (!text) continue;
          cues.push({
            startMs: Math.max(0, Math.round(startSec * 1000)),
            endMs: Math.max(0, Math.round((startSec + Math.max(0.2, durSec)) * 1000)),
            text,
          });
          continue;
        }
        if (mode === 'timedtext' && lower === 'p') {
          const startMs = Math.max(0, Math.round(Number(attrs.t) || 0));
          const durMs = Math.max(200, Math.round(Number(attrs.d) || 2500));
          const text = normalizeText(collectOrderedXmlText(children as OrderedXmlNode[]));
          if (!text) continue;
          cues.push({ startMs, endMs: startMs + durMs, text });
          continue;
        }
        walk(children as OrderedXmlNode[], mode);
      }
    }
  };

  walk(doc, 'root');
  return cues;
}

export function parseYouTubePayload(body: string): RawCue[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseYouTubeJson3(trimmed);
  }
  if (trimmed.startsWith('<')) {
    return parseYouTubeXml(trimmed);
  }
  return [];
}
