// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderGuide } from '../build/guide-markdown.js';
import { applyNewTab, isOffsite, newTab, relTokens } from '../shared/links.js';

// jsdom's URL is not one node:url accepts, so build the path from the file's own.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('shared/links', () => {
  it('treats other hosts as off-site, and atpota.to, paths, fragments and mailto: as on it', () => {
    for (const href of ['https://bsky.app/profile/x', 'http://example.com', '//cdn.example.com/a', 'https://atpota.to.evil.test/']) {
      expect(isOffsite(href), href).toBe(true);
    }
    for (const href of ['https://atpota.to/blog', 'https://www.atpota.to/', 'https://ATPOTA.TO/x', '/garden', 'weather', '#comments', 'mailto:hi@atpota.to', '', 'javascript:void 0']) {
      expect(isOffsite(href), href).toBe(false);
    }
  });

  it('gives off-site links target=_blank with noopener, keeping rel tokens it was given', () => {
    expect(newTab('https://bsky.app')).toEqual({ target: '_blank', rel: 'noopener' });
    expect(newTab('/settings')).toEqual({});
    expect(newTab('/settings', ['nofollow'])).toEqual({ rel: 'nofollow' });
    expect(relTokens('https://x.test', ['ugc nofollow'])).toEqual(['ugc', 'nofollow', 'noopener']);
    // noreferrer already implies noopener
    expect(newTab('https://x.test', ['noreferrer'])).toEqual({ target: '_blank', rel: 'noreferrer' });
  });

  it('marks an existing link after its href is set, and leaves on-site ones alone', () => {
    const out = document.createElement('a');
    out.href = 'https://bsky.app/profile/poe.atpota.to/post/3abc';
    out.rel = 'nofollow';
    applyNewTab(out);
    expect(out.target).toBe('_blank');
    expect(out.rel).toBe('nofollow noopener');
    const home = document.createElement('a');
    home.href = 'https://atpota.to/blog/issue-1';
    applyNewTab(home);
    expect(home.hasAttribute('target')).toBe(false);
    expect(home.hasAttribute('rel')).toBe(false);
  });
});

function htmlFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? htmlFiles(path) : name.endsWith('.html') ? [path] : [];
  });
}

/** Off-site <a> tags without target="_blank" and a noopener/noreferrer rel. */
function unmarked(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('a[href]')]
    .filter((a) => isOffsite(a.getAttribute('href')!))
    .filter((a) => a.getAttribute('target') !== '_blank' || !/\bno(?:opener|referrer)\b/.test(a.getAttribute('rel') ?? ''))
    .map((a) => a.outerHTML.split('>')[0]! + '>');
}

describe('every page opens off-site links in a new tab', () => {
  const files = htmlFiles(root);

  it('finds the pages and partials', () => {
    const names = files.map((f) => relative(root, f));
    expect(names).toEqual(expect.arrayContaining(['index.html', 'about/index.html', 'src/partials/footer.html', 'weather/index.html']));
  });

  it.each(files.map((f) => [relative(root, f), f]))('%s', (_name, file) => {
    expect(unmarked(readFileSync(file, 'utf8'))).toEqual([]);
  });

  it('the rendered guide too', () => {
    const md = readFileSync(join(root, 'public/guides/how-to-use-bluesky-to-grow-your-brand.md'), 'utf8');
    const { html } = renderGuide(md, { publicDir: join(root, 'public') });
    expect(html).toContain('target="_blank"');
    expect(unmarked(html)).toEqual([]);
  });
});
