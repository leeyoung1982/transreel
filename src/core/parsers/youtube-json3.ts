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
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)));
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
    cues.push({ startMs, endMs, text });
  }

  // Clamp ASR rolling overlaps so each cue cleanly hands off to the next
  for (let i = 0; i < cues.length - 1; i++) {
    const cur = cues[i];
    const next = cues[i + 1];
    if (cur.endMs > next.startMs && next.startMs > cur.startMs) {
      cur.endMs = next.startMs;
    }
  }

  return cues;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  trimValues: false,
});

function extractText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join(' ');
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj['#text'] === 'string') return obj['#text'];
    if (Array.isArray(obj.s)) return obj.s.map(extractText).join('');
    if (obj.s) return extractText(obj.s);
  }
  return '';
}

export function parseYouTubeXml(xml: string): RawCue[] {
  const trimmed = xml.trim();
  if (!trimmed) return [];
  const doc = xmlParser.parse(trimmed) as {
    transcript?: { text?: unknown };
    timedtext?: { body?: { p?: unknown } };
  };

  const cues: RawCue[] = [];

  // Legacy format: <transcript><text start="1.23" dur="2.5">...</text></transcript>
  const textNodes = doc.transcript?.text;
  if (textNodes) {
    const list = Array.isArray(textNodes) ? textNodes : [textNodes];
    for (const node of list) {
      const rec = node as Record<string, unknown>;
      const startSec = Number(rec['@_start']) || 0;
      const durSec = Number(rec['@_dur']) || 2.5;
      const text = normalizeText(extractText(node));
      if (!text) continue;
      cues.push({
        startMs: Math.max(0, Math.round(startSec * 1000)),
        endMs: Math.max(0, Math.round((startSec + Math.max(0.2, durSec)) * 1000)),
        text,
      });
    }
    return cues;
  }

  // srv3 format: <timedtext><body><p t="1230" d="2500"><s>...</s></p></body></timedtext>
  const pNodes = doc.timedtext?.body?.p;
  if (pNodes) {
    const list = Array.isArray(pNodes) ? pNodes : [pNodes];
    for (const node of list) {
      const rec = node as Record<string, unknown>;
      const startMs = Math.max(0, Math.round(Number(rec['@_t']) || 0));
      const durMs = Math.max(200, Math.round(Number(rec['@_d']) || 2500));
      const text = normalizeText(extractText(node));
      if (!text) continue;
      cues.push({ startMs, endMs: startMs + durMs, text });
    }
  }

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
