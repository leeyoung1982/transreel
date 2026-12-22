import type { LiveSegment } from '@/types/asr';
import { t } from '@/core/i18n';

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatSrtTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3_600_000);
  const m = Math.floor((clamped % 3_600_000) / 60_000);
  const s = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(millis, 3)}`;
}

export function exportSegmentsToMarkdown(title: string, segments: LiveSegment[]): string {
  const header = `# ${title || t('spExportEmptyTitle')}\n\n`;
  if (!segments.length) return `${header}${t('spExportEmptyBody')}\n`;
  const lines = segments.map((seg) => {
    const time = formatClock(seg.startMs);
    const body = seg.translation ? `${seg.original}\n\n> ${seg.translation}` : seg.original;
    return `**[${time}]**\n\n${body}`;
  });
  return `${header}${lines.join('\n\n---\n\n')}\n`;
}

export function exportSegmentsToSrt(segments: LiveSegment[]): string {
  if (!segments.length) return '';
  return segments
    .map((seg, idx) => {
      const next = segments[idx + 1];
      const startMs = Math.max(0, Math.round(seg.startMs));
      const fallbackEnd = next ? Math.max(startMs + 500, next.startMs - 50) : startMs + 3000;
      const endMs = seg.endMs && seg.endMs > startMs ? seg.endMs : fallbackEnd;
      const text = seg.translation ? `${seg.original}\n${seg.translation}` : seg.original;
      return `${idx + 1}\n${formatSrtTime(startMs)} --> ${formatSrtTime(endMs)}\n${text}`;
    })
    .join('\n\n')
    .concat('\n');
}
