import { describe, expect, it } from 'vitest';
import { isSignInWall, renderableUrl } from './archive-sources';

const ID = '1kQ0ICqrD8ZbyAEnavB4F2iUDZ8XOBAskhVJGlqDT1ao';

describe('renderableUrl', () => {
  it('maps any Google Docs editor or preview link to its plain view', () => {
    const plain = `https://docs.google.com/document/d/${ID}/mobilebasic`;
    expect(renderableUrl(`https://docs.google.com/document/d/${ID}/edit?usp=sharing`)).toBe(plain);
    expect(renderableUrl(`https://docs.google.com/document/d/${ID}/preview?pru=AAAB*x&tab=t.0#`)).toBe(plain);
    expect(renderableUrl(`https://docs.google.com/document/u/1/d/${ID}/edit`)).toBe(plain);
    expect(renderableUrl(`https://docs.google.com/document/d/${ID}`)).toBe(plain);
  });

  it('maps Sheets to their HTML view', () => {
    expect(renderableUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/htmlview`,
    );
  });

  it('leaves published docs and everything else alone', () => {
    expect(renderableUrl('https://docs.google.com/document/d/e/2PACX-1vRabcdefghijklmnopqrstuvwxyz/pub')).toBeNull();
    expect(renderableUrl('https://example.com/document/d/' + ID)).toBeNull();
    expect(renderableUrl('not a url')).toBeNull();
  });
});

describe('isSignInWall', () => {
  it('recognises Google sign-in redirects', () => {
    expect(isSignInWall('https://accounts.google.com/v3/signin/identifier?continue=x')).toBe(true);
    expect(isSignInWall(`https://docs.google.com/document/d/${ID}/mobilebasic`)).toBe(false);
  });
});
