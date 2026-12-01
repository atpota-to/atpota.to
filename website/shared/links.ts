/**
 * Links that leave atpota.to open in a new tab, so a reader keeps their place here.
 * Links on the site (relative paths, https://atpota.to/..., www.atpota.to), #fragments and
 * mailto: stay in the same tab.
 *
 * Used by the server-rendered pages (server/blog/html.ts linkAttrs), the client scripts
 * that build links (newTab), and the guide renderer (build/guide-markdown.ts). Static
 * pages write the attributes out by hand; tests/external-links.test.ts checks them.
 */

export const SITE_HOST = 'atpota.to';

/** The rel every new-tab link carries. */
export const NEW_TAB_REL = 'noopener';

/** An absolute http(s) URL (or a //host one) whose host is not atpota.to. */
export function isOffsite(href: string): boolean {
  const value = href.trim();
  if (!/^(?:https?:)?\/\//i.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value, `https://${SITE_HOST}/`);
  } catch {
    return false;
  }
  return url.hostname.replace(/^www\./, '') !== SITE_HOST;
}

/** rel tokens for a link: `rel` plus noopener for an off-site one (once, in order). */
export function relTokens(href: string, rel: readonly string[] = []): string[] {
  const tokens = rel.flatMap((r) => r.split(/\s+/)).filter(Boolean);
  if (isOffsite(href) && !tokens.includes(NEW_TAB_REL) && !tokens.includes('noreferrer')) tokens.push(NEW_TAB_REL);
  return [...new Set(tokens)];
}

/**
 * Attributes to spread into a link built in the browser:
 *   el(doc, 'a', { class: 'x', href, ...newTab(href) })
 * Off-site: { target: '_blank', rel }. On the site: { rel } when `rel` is given, else {}.
 */
export function newTab(href: string, rel: readonly string[] = []): { target?: '_blank'; rel?: string } {
  const tokens = relTokens(href, rel);
  const out: { target?: '_blank'; rel?: string } = {};
  if (isOffsite(href)) out.target = '_blank';
  if (tokens.length) out.rel = tokens.join(' ');
  return out;
}

/** The same for a link that already exists, after a script set its href. Only adds. */
export function applyNewTab(link: HTMLAnchorElement): void {
  const href = link.getAttribute('href') ?? '';
  if (!isOffsite(href)) return;
  link.target = '_blank';
  link.rel = relTokens(href, [link.rel]).join(' ');
}
