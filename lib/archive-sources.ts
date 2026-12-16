// Pages that draw themselves with scripts have nothing in their HTML for the
// freezer to keep: Google Docs' editor and /preview answer a script-less
// fetch with "JavaScript isn't enabled", and in a browser they paint text
// onto <canvas> tiles, so even the extension's DOM capture comes out blank.
// Some of these apps also serve a plain server-rendered view of the same
// document; this maps a link to that view, which is what gets frozen. The
// snapshot still names, and links to, the URL that was shared.
//
// extension/capture.js keeps its own copy of the Docs rule (it can't import
// this file); keep the two in step.

/** The server-rendered view of `url` when it's a script-only app we know,
 *  else null. */
export function renderableUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== 'docs.google.com') return null;
  // /document/d/<id>/… and the multi-account form /document/u/1/d/<id>/….
  // Published docs (/document/d/e/<id>/pub) are already plain HTML.
  const m = /^\/(document|spreadsheets)(\/u\/\d+)?\/d\/([A-Za-z0-9_-]{20,})(\/|$)/.exec(u.pathname);
  if (!m) return null;
  const [, app, , id] = m;
  if (app === 'document') return `https://docs.google.com/document/d/${id}/mobilebasic`;
  // Sheets: every tab, as HTML tables.
  return `https://docs.google.com/spreadsheets/d/${id}/htmlview`;
}

/** Google answers a doc the requester can't open by redirecting to its
 *  sign-in page — a 200, so this is how that's told apart from the doc. */
export function isSignInWall(finalUrl: string): boolean {
  try {
    const u = new URL(finalUrl);
    return u.hostname === 'accounts.google.com' || (u.hostname === 'docs.google.com' && /\/ServiceLogin|\/signin/i.test(u.pathname));
  } catch {
    return false;
  }
}
