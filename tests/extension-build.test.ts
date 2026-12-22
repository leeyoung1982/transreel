import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchesHostPattern } from '@/core/storage/host-permissions';
import { PRESETS } from '@/types/settings';
import { ASR_PRESETS } from '@/types/asr';

const OUT_DIR = path.resolve(__dirname, '..', 'dist', 'chrome-mv3');

describe('MV3 build output verification', () => {
  it('emits valid manifest_version 3 with MAIN world document_start interceptors', () => {
    const manifestPath = path.join(OUT_DIR, 'manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      manifest_version: number;
      default_locale?: string;
      name?: string;
      description?: string;
      permissions?: string[];
      host_permissions?: string[];
      optional_host_permissions?: string[];
      icons?: Record<string, string>;
      action?: { default_popup?: string };
      background?: { service_worker?: string };
      options_ui?: { open_in_tab?: boolean; page?: string };
      side_panel?: { default_path?: string };
      content_scripts?: Array<{
        matches: string[];
        js?: string[];
        run_at?: string;
        world?: string;
      }>;
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.default_locale).toBe('en');
    expect(manifest.name).toBe('__MSG_extName__');
    expect(manifest.description).toBe('__MSG_extDescription__');
    expect(manifest.background?.service_worker).toBeTruthy();
    expect(manifest.action?.default_popup).toBeTruthy();
    expect(manifest.options_ui?.open_in_tab).toBe(true);
    expect(manifest.options_ui?.page).toBe('options.html');
    expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
    expect(manifest.permissions).toEqual(
      expect.arrayContaining(['activeTab', 'storage', 'tabs', 'tabCapture', 'offscreen', 'sidePanel']),
    );
    const hosts = manifest.host_permissions || [];
    expect(hosts).not.toContain('<all_urls>');
    expect(hosts).not.toContain('*://*/*');
    expect(hosts).not.toContain('http://*/*');
    expect(hosts).not.toContain('https://*/*');
    expect(manifest.optional_host_permissions).toEqual(['https://*/*', 'http://*/*']);
    for (const preset of Object.values(PRESETS)) {
      expect(
        hosts.some((p) => matchesHostPattern(preset.url, p)),
        `host_permissions missing PRESETS.${preset.id}`,
      ).toBe(true);
    }
    for (const preset of Object.values(ASR_PRESETS)) {
      expect(
        hosts.some((p) => matchesHostPattern(preset.wsUrl, p)),
        `host_permissions missing ASR_PRESETS.${preset.id}`,
      ).toBe(true);
    }
    expect(fs.existsSync(path.join(OUT_DIR, 'offscreen.html'))).toBe(true);
    expect(fs.existsSync(path.join(OUT_DIR, 'pcm-worklet.js'))).toBe(true);

    const cs = manifest.content_scripts || [];
    const ytMain = cs.find(
      (c) => c.matches.some((m) => m.includes('youtube.com')) && c.world === 'MAIN',
    );
    const nfMain = cs.find(
      (c) => c.matches.some((m) => m.includes('netflix.com')) && c.world === 'MAIN',
    );
    expect(ytMain?.run_at).toBe('document_start');
    expect(nfMain?.run_at).toBe('document_start');

    const ytIso = cs.find(
      (c) => c.matches.some((m) => m.includes('youtube.com')) && c.world !== 'MAIN',
    );
    const nfIso = cs.find(
      (c) => c.matches.some((m) => m.includes('netflix.com')) && c.world !== 'MAIN',
    );
    const xMain = cs.find(
      (c) => c.matches.some((m) => m.includes('x.com')) && c.world === 'MAIN',
    );
    const xIso = cs.find(
      (c) => c.matches.some((m) => m.includes('x.com')) && c.world !== 'MAIN',
    );
    expect(ytIso).toBeTruthy();
    expect(nfIso).toBeTruthy();
    expect(xMain?.run_at).toBe('document_start');
    expect(xIso).toBeTruthy();
  });

  it('ships valid Chrome _locales messages for all 6 UI languages within description limits', () => {
    for (const loc of ['en', 'zh_CN', 'zh_TW', 'ja', 'ko', 'th']) {
      const file = path.join(OUT_DIR, '_locales', loc, 'messages.json');
      expect(fs.existsSync(file), `missing _locales/${loc}/messages.json`).toBe(true);
      const msgs = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { message?: string }>;
      for (const key of ['extName', 'extDescription', 'cmdToggleSubtitles', 'cmdToggleSidebar']) {
        expect(typeof msgs[key]?.message, `${loc}.${key}`).toBe('string');
        expect((msgs[key]?.message || '').length, `${loc}.${key} empty`).toBeGreaterThan(0);
      }
      expect((msgs.extName?.message || '').length, `${loc}.extName length`).toBeLessThanOrEqual(75);
      expect((msgs.extDescription?.message || '').length, `${loc}.extDescription length`).toBeLessThanOrEqual(132);
    }
  });

  it('ships all 4 PNG icons at exact declared pixel dimensions', () => {
    for (const size of [16, 32, 48, 128]) {
      const file = path.join(OUT_DIR, 'icons', `icon${size}.png`);
      expect(fs.existsSync(file)).toBe(true);
      const buf = fs.readFileSync(file);
      expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
      expect(buf.readUInt32BE(16)).toBe(size);
      expect(buf.readUInt32BE(20)).toBe(size);
    }
  });

  it('contains no remote CDN script URLs in popup or options HTML', () => {
    for (const htmlName of ['popup.html', 'options.html']) {
      const file = path.join(OUT_DIR, htmlName);
      if (!fs.existsSync(file)) continue;
      const html = fs.readFileSync(file, 'utf8');
      expect(html).not.toMatch(/https?:\/\/(cdn\.|unpkg\.|jsdelivr\.)/i);
    }
  });

  it('ships Chromium-valid UTF-8 JS without Unicode noncharacters or surrogates', () => {
    const jsFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) jsFiles.push(full);
      }
    };
    walk(OUT_DIR);
    expect(jsFiles.length).toBeGreaterThan(0);

    const decoder = new TextDecoder('utf-8', { fatal: true });
    const issues: string[] = [];
    for (const file of jsFiles) {
      const buf = fs.readFileSync(file);
      const text = decoder.decode(buf);
      const rel = path.relative(OUT_DIR, file);
      for (let i = 0; i < text.length; i++) {
        const cp = text.codePointAt(i)!;
        if (cp > 0xffff) i++;
        if ((cp >= 0xfdd0 && cp <= 0xfdef) || (cp & 0xfffe) === 0xfffe) {
          issues.push(`${rel} contains Unicode noncharacter U+${cp.toString(16).toUpperCase()}`);
        } else if (cp >= 0xd800 && cp <= 0xdfff) {
          issues.push(`${rel} contains lone surrogate U+${cp.toString(16).toUpperCase()}`);
        } else if (cp === 0) {
          issues.push(`${rel} contains NUL byte`);
        }
      }
    }
    expect(issues).toEqual([]);
  });

  it('contains no unsafe DOM injection or dynamic code execution in src/', () => {
    const srcDir = path.resolve(__dirname, '..', 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) files.push(full);
      }
    };
    walk(srcDir);
    const forbidden =
      /\b(innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML)\b|\beval\s*\(|\bnew\s+Function\s*\(|\bdocument\.write\s*\(/;
    const hits: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (forbidden.test(content)) {
        hits.push(path.relative(srcDir, file));
      }
    }
    expect(hits).toEqual([]);
  });

  it('excludes non-runtime dev and documentation files from dist/chrome-mv3', () => {
    const entries: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else entries.push(path.relative(OUT_DIR, full));
      }
    };
    walk(OUT_DIR);
    const forbidden = entries.filter(
      (rel) =>
        rel.endsWith('.map') ||
        rel.endsWith('.jpg') ||
        rel.startsWith('store/') ||
        path.basename(rel).startsWith('.env') ||
        path.basename(rel) === '.DS_Store' ||
        ['CHROMEWEBSTORE.md', 'PRIVACY.md', 'README.md'].includes(path.basename(rel)),
    );
    expect(forbidden).toEqual([]);
  });
});
