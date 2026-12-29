// shape.js
// A post with its content taken out, so two posts built alike read alike.
//
// mentions/src/voice-tells.js counts habits somebody has already named: a
// contrast, a question on the end, "my kind of". That works on what it names,
// and by December 2026 every named habit sat near zero while the posts still
// read as templated, because the next-nearest shape had taken each one's place.
// The lab measures shape itself. Nothing in this file knows what a cliche is.
//
// A shape keeps what carries a writer's habits (function words, punctuation,
// line breaks, where a number or a name falls) and blanks what carries the
// subject (every other word). "somebody dimmed the lights: 48 accounts wrote
// about 14,300 thepicture.show records" and "the film crowd's busy: 81 accounts
// wrote about 13,600 @popfeed.social records" come out nearly identical, which
// is the point: they are the same sentence.
//
// The one list here is English function words. It describes the language, not
// any model's habits, and it does not need updating when a new tic appears.
//
// Pure: no network, no files.

export const FUNCTION_WORDS = new Set(`
a an the this that these those
i me my mine myself you your yours yourself he him his she her hers it its itself
we us our ours they them their theirs themselves one ones
who whom whose what which when where why how whatever whenever wherever
and or but nor so yet if because though although unless whether while than as
of in on at to from by with without for about around into onto over under up down out off
between among through during before after above below behind past near across against
toward towards within per via like plus
be am is are was were been being have has had having do does did doing done
will would shall should can could may might must
get gets got getting go goes going went make makes made say says said
not no yes yep nope ok okay
all any some none every each both either neither few many much more most less least
several enough only just even also too very quite rather such still already again
ever never always often sometimes now then here there today tonight yesterday tomorrow
ago since until once
other another same own last next first new whole
thing things something anything nothing everything
someone somebody anyone anybody everyone everybody nobody
way lot lots bit kind sort
really actually maybe probably perhaps mostly mainly especially exactly simply
basically definitely certainly anyway instead otherwise meanwhile however
oh ooh aww ah hi hey hello thanks thank please sorry well
i'm i've i'd i'll it's that's there's here's what's who's let's
you're you've you'd you'll they're they've they'd they'll we're we've we'd we'll
he's she's isn't aren't wasn't weren't don't doesn't didn't can't won't wouldn't
couldn't shouldn't haven't hasn't hadn't
`.trim().split(/\s+/));

const NUMBER_WORDS = new Set(`
zero two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty
hundred thousand million billion half twice double triple dozen
`.trim().split(/\s+/));

// Tried in this order at each position; the first that matches there wins.
const RULES = [
  ['<link>', /https?:\/\/\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/yiu],
  // A kaomoji: brackets around a few symbols, with whatever hugs them. "(utc)"
  // and "(73,173)" hold letters or digits, so they are not faces.
  ['<face>', /[^\sA-Za-z0-9(（.,!?:;"']{0,3}[(（][^()（）A-Za-z0-9\n]{1,16}[)）][^\sA-Za-z0-9.,!?:;"']*/yu],
  ['<at>', /@[a-z0-9-]+(?:\.[a-z0-9-]+)+/yiu],
  // An app named by its domain, or an NSID. The last label is letters, so 6.1 is a number.
  ['<app>', /[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?![a-z0-9-])/yiu],
  ['#', /\d[\d,.:]*\d%?|\d%?/yu],
  ['<e>', /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]+/yu],
  ['¶¶', /\n[ \t]*\n\s*/yu],
  ['¶', /\n/yu],
];
const WORD = /\p{L}[\p{L}'’-]*/yu;
const PUNCT = /[.,:;!?"“”()—–…]/yu;

function matchAt(re, text, i) {
  re.lastIndex = i;
  return re.exec(text);
}

/**
 * The post as shape tokens, each with the span of the text it stands for:
 * [{ t, s, e }]. Opens with "<s>" and closes with "</s>". Consecutive content
 * words are one "_", so the shape does not change with how many words a subject
 * takes.
 */
export function shapeSpans(text) {
  const src = String(text ?? '').trim();
  const out = [{ t: '<s>', s: 0, e: 0 }];
  const push = (t, s, e) => {
    const last = out.at(-1);
    if (t === '_' && last.t === '_') last.e = e;
    else out.push({ t, s, e });
  };
  let i = 0;
  scan: while (i < src.length) {
    // A domain or a handle only starts where a word could.
    const wordStart = i === 0 || !/[\p{L}\p{N}]/u.test(src[i - 1]);
    for (const [token, re] of RULES) {
      if ((token === '<app>' || token === '<link>') && !wordStart) continue;
      const m = matchAt(re, src, i);
      if (m && m[0].length) {
        push(token, i, i + m[0].length);
        i += m[0].length;
        continue scan;
      }
    }
    const w = matchAt(WORD, src, i);
    if (w) {
      const word = w[0].toLowerCase().replace(/’/g, "'").replace(/^'+|'+$/g, '');
      const token = NUMBER_WORDS.has(word) ? '#' : FUNCTION_WORDS.has(word) ? word : '_';
      push(token, i, i + w[0].length);
      i += w[0].length;
      continue;
    }
    const p = matchAt(PUNCT, src, i);
    if (p) push(p[0] === '“' || p[0] === '”' ? '"' : p[0], i, i + 1);
    i += 1;
  }
  out.push({ t: '</s>', s: src.length, e: src.length });
  return out;
}

/** The shape tokens alone. */
export function shape(text) {
  return shapeSpans(text).map((x) => x.t);
}

/** The shape as one string, for reading and for comparing two posts. */
export function skeleton(text) {
  return shape(text).slice(1, -1).join(' ');
}

/** Every run of n tokens, as strings. */
export function ngrams(tokens, n) {
  const out = [];
  for (let i = 0; i + n <= tokens.length; i++) out.push(tokens.slice(i, i + n).join(' '));
  return out;
}

const TRAILER = new Set(['<face>', '<e>', '<link>', '¶', '¶¶']);

/** How the post opens: its first k shape tokens. */
export function opening(text, k = 4) {
  return shape(text).slice(1, -1).slice(0, k).join(' ');
}

/** How the post ends: its last k shape tokens, before any face, emoji or link. */
export function closing(text, k = 4) {
  const tokens = shape(text).slice(1, -1);
  while (tokens.length && TRAILER.has(tokens.at(-1))) tokens.pop();
  return tokens.slice(-k).join(' ');
}

/**
 * The words themselves, lowercased, with numbers, names and faces masked. Where
 * a shape shows how a sentence is built, this shows which words it reaches for:
 * "in the last # hours" is a phrase, not a structure.
 */
export function words(text) {
  const src = String(text ?? '').trim();
  return shapeSpans(src).flatMap(({ t, s, e }) => {
    if (t === '<s>' || t === '</s>') return [];
    if (t !== '_') return [t];
    return (src.slice(s, e).toLowerCase().match(/\p{L}[\p{L}'’-]*/gu) ?? []).map((w) => w.replace(/’/g, "'"));
  });
}

/** Characters as a reader counts them, the way a post's length limit does. */
export function graphemes(text) {
  return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(String(text ?? ''))].length;
}

/**
 * The stretch of text a run of shape tokens came from, for showing a reader the
 * line behind a number. `gram` is a string from ngrams(shape(text), n). Null
 * when the post does not hold it.
 */
export function excerpt(text, gram) {
  const src = String(text ?? '').trim();
  const spans = shapeSpans(src);
  const want = gram.split(' ');
  for (let i = 0; i + want.length <= spans.length; i++) {
    if (!want.every((t, j) => spans[i + j].t === t)) continue;
    const first = spans[i].t === '<s>' ? spans[i + 1] ?? spans[i] : spans[i];
    const last = spans[i + want.length - 1].t === '</s>' ? spans[i + want.length - 2] ?? spans.at(-1) : spans[i + want.length - 1];
    return src.slice(first.s, last.e).replace(/\s+/g, ' ');
  }
  return null;
}
