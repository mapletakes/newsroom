import { describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import { injectReaderTools, READER_SCRIPT, READER_SCRIPT_HASH } from './archive-reader.mjs';

describe('injectReaderTools', () => {
  it('puts the script just before </body>, and at the end when there is none', () => {
    const out = injectReaderTools('<html><body><p>x</p></BODY></html>');
    expect(out).toBe(`<html><body><p>x</p><script>${READER_SCRIPT}</script></BODY></html>`);
    expect(injectReaderTools('<p>x</p>')).toBe(`<p>x</p><script>${READER_SCRIPT}</script>`);
  });

  it('injects exactly the text the CSP hash admits', () => {
    const out = injectReaderTools('<html><body></body></html>');
    const inline = /<script>([\s\S]*)<\/script>/.exec(out)![1];
    expect(`'sha256-${createHash('sha256').update(inline, 'utf8').digest('base64')}'`).toBe(READER_SCRIPT_HASH);
  });

  it('keeps the script safe to embed and to hash', () => {
    expect(READER_SCRIPT).not.toMatch(/<\/script/i);
    expect(() => new Function(READER_SCRIPT)).not.toThrow();
  });
});

describe('snapshot CSP', () => {
  it('admits the reading tools by hash and nothing else', async () => {
    const config = (await import('../next.config.mjs')).default as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
    const rules = await config.headers();
    const csp = rules.find((r) => r.source === '/a/:id')!.headers.find((h) => h.key === 'Content-Security-Policy')!.value;
    expect(csp).toContain(`script-src ${READER_SCRIPT_HASH}`);
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("default-src 'none'");
  });
});
