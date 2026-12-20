// public-web.js
// The droplet reaching out to the open web on someone else's say-so: a link card's
// page, a site a post names. Every address is checked first, and every redirect
// hop again, so a name can't point the droplet at an address of its own.
//
// A leaf: it imports nothing of the droplet's, so weather-posts.js and free-range.js
// can both use it without importing each other through dispatch-drafts.js.

/** Whether a URL is a public https page: never an address on this machine or its network. */
export function publicPage(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.') &&
    !/^[\d.]+$|^\[|^localhost\.?$|\.localhost\.?$|\.local\.?$|\.internal\.?$|\.lan\.?$|\.home\.arpa\.?$/i.test(u.hostname);
}

/**
 * How long a site gets to answer siteOpens, redirects included. Something is always
 * waiting on it: Poe's suggest_post call, or a weather moment before Poe is asked.
 */
const SITE_CHECK_MS = 5000;

/**
 * Whether a site is there: following at most three redirects, each to a public https
 * page, it answers within SITE_CHECK_MS with anything but "not found" or a server
 * error. A bot wall (401, 403, 429) counts, because it proves there's a site and a
 * person gets through it; what this keeps plain is a name with no site behind it.
 */
export async function siteOpens(url, { fetcher = fetch } = {}) {
  const signal = AbortSignal.timeout(SITE_CHECK_MS);
  let at = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!publicPage(at)) return false;
    const res = await fetcher(at, { redirect: 'manual', signal, headers: { accept: 'text/html' } });
    await res.body?.cancel();
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      at = new URL(location, at).href;
      continue;
    }
    return res.status < 400 || [401, 403, 429].includes(res.status);
  }
  return false;
}
