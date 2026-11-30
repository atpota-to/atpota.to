/**
 * Every visible string the widget owns. Lowercase brand voice, no em dashes, no
 * emoji. Mock copy (H-Desktop, H-Mobile, H-Poe-*) is reused verbatim.
 */

import type { Topic, TopicSlug } from '../scripts/weather-topics';
import type { NoteCode } from './storage';

export const COPY = {
  askPoe: 'ask poe',
  title: 'poe',
  subtitle: 'a potato who reads the atmosphere for you',
  close: 'close poe',
  greeting: "hi! i'm poe. paste an at:// link or a handle, or ask me anything about atproto, bluesky or the atmosphere's weather. sign in and i'll remember you next time.",
  placeholder: 'ask poe something',
  placeholderFollowUp: 'ask a follow-up',
  inputLabel: 'ask poe',
  send: 'send',
  footnoteLead: 'poe can get things wrong, so it shows where it looked.',
  // The "/" hint only shows where there is a keyboard (.only-hover).
  footnoteBefore: ' press ',
  footnoteAfter: ' on any page to open it.',
  newChat: 'new chat',
  dismissNudge: 'dismiss tip',
  dismissSay: 'dismiss message',
  conversation: 'conversation with poe',
  suggestions: 'suggestions',
  you: 'you said:',
  youAbout: 'you asked about',
  poeSaid: 'poe said:',
  digging: 'digging',
  pill: 'ask poe about this',
  selectionQuestion: 'what does this mean?',
  summarize: 'summarize this section',
  summarizeIssue: 'summarize this issue',
  // Under the newest note about a failure worth sending the same question again for
  // (noteCopy's offerRetry), and read out with it.
  retry: 'try again',
  retryAnnounce: 'the try again button sends it again.',
  // A question that got no answer at all goes back in the box (ui.ts), and the screen reader hears so.
  questionBack: 'your question is back in the box.',
  startNewChat: 'start a new chat',
  newChatAnnounce: 'started a new chat with poe.',
  answerAnnounce: 'poe says: ',
  // The account line under the input (identity.ts). Poe's notes about a person are public
  // records in its repo, so the line says so before anyone signs in.
  signInLink: 'sign in',
  signInAfter: ' with your bluesky or atmosphere account so poe can remember you. its notes are public.',
  signInAgainLink: 'sign in again',
  signInAgainAfter: ' so poe can remember you.',
  signedIn: 'signed in, so poe can remember you. its notes are public.',
  // The words in signedIn and knownAs that link to /settings, to see each note and delete it.
  notesLink: 'its notes',
  knownAs: (handle: string | null) => (handle ? `poe knows you as @${handle}. its notes about you are public.` : 'poe knows you by your atmosphere account. its notes about you are public.'),
} as const;

/** What Poe says while it starts on a question, before any tool reports in (the widget adds "…"). */
export const DIGGING_LINES: readonly string[] = [
  COPY.digging,
  'peeling that open',
  'checking under the soil',
  'asking the other potatoes',
  'rummaging in the root cellar',
  'mashing the firehose',
];

/**
 * Where the reader is, as the widget reads it off the page (ui.ts readPlace): body[data-page],
 * the address, and what the page says about itself.
 */
export interface Place {
  /** body[data-page]: home, guide, blog, garden, weather, notfound and so on. */
  page: string;
  /** location.pathname. */
  path: string;
  /** One page of the weather report (/weather/<topic>); null or absent on the whole report. */
  topic?: Topic | null;
  /** The guide's or the dispatch issue's title, as the page shows it. */
  title?: string | null;
  /** One issue of the dispatch, rather than the list of them. */
  issue?: boolean;
}

export const CHIPS_DEFAULT = ["what's a labeler?", 'can my domain be my handle?', 'what is an at:// link?'] as const;
export const CHIPS_GUIDE = ['explain starter packs', "what's a custom feed?", COPY.summarize] as const;
/** The weather report. Poe reads the same numbers the page shows, so it can say how the sky is. */
export const CHIPS_WEATHER = ["how's the sky right now?", "what's the busiest app today?", "what's a lexicon?"] as const;
/**
 * Each page of the report (src/scripts/weather-topics.ts), asking after what it shows. How
 * the forecast works is left to its tile's "what's this?", whose answer is written ahead of
 * time; the bot can say what the forecast is.
 */
export const CHIPS_WEATHER_TOPICS: Readonly<Record<TopicSlug, readonly string[]>> = {
  diversity: ['how does the diversity index work?', "what's the busiest app today?", 'any new apps in the sky?'],
  trends: ["how's the sky right now?", 'is it busier than usual?', "what's a lexicon?"],
  today: ['is today busier than usual?', "what's the forecast?", 'any new apps in the sky?'],
  hosts: ["what's a pds?", 'can i run my own pds?', 'which hosts are growing fastest?'],
  migration: ['how do i move my account?', 'where are people moving to?', "what's the plc directory?"],
};
/** The dispatch. Poe writes it, and can read any issue back. */
export const CHIPS_BLOG = ["what's in the latest issue?", 'do you really write this yourself?', "what's leaflet?"] as const;
export const CHIPS_ISSUE = [COPY.summarizeIssue, COPY.summarize, "what's leaflet?"] as const;
/** Every flower is a record in its planter's own repo, so the garden is a way into atproto. */
export const CHIPS_GARDEN = ['where does my flower live?', "what's a record?", 'can other apps see my garden?'] as const;

/** The suggestions for a page. */
export function chipsFor(place: Place): readonly string[] {
  switch (place.page) {
    case 'guide':
      return CHIPS_GUIDE;
    case 'weather':
      return place.topic ? CHIPS_WEATHER_TOPICS[place.topic.slug] : CHIPS_WEATHER;
    case 'blog':
      return place.issue ? CHIPS_ISSUE : CHIPS_BLOG;
    case 'garden':
      return CHIPS_GARDEN;
    default:
      return CHIPS_DEFAULT;
  }
}

const GARDEN_PATH_RE = /^\/garden\/([^/]+)/;
const HANDLE_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/** atpotato's community garden at /garden, or someone's at /garden/<handle>. */
function gardenName(path: string): string {
  const who = GARDEN_PATH_RE.exec(path)?.[1];
  if (!who) return 'the community garden';
  return HANDLE_RE.test(who) ? `@${who.toLowerCase()}'s garden` : 'a garden';
}

/** The line over the chat: "you're on: …", or "reading: …" with a book on a guide or an issue. */
export function contextLabel(place: Place): { prefix: string; text: string; icon: 'book' | null } {
  const here = (text: string) => ({ prefix: "you're on: ", text, icon: null });
  switch (place.page) {
    case 'guide': {
      const title = (place.title ?? 'how to use bluesky to grow your brand').trim().toLowerCase();
      return { prefix: 'reading: ', text: title, icon: 'book' };
    }
    case 'blog': {
      if (!place.issue) return here("poe's atmosphere dispatch");
      const title = (place.title ?? '').trim().toLowerCase();
      return title ? { prefix: 'reading: ', text: title, icon: 'book' } : here("an issue of poe's atmosphere dispatch");
    }
    case 'weather':
      return here(place.topic ? `${place.topic.label}, in the weather report` : 'the atmosphere weather report');
    case 'garden':
      return here(gardenName(place.path));
    case 'home':
      return here('atpota.to home');
    case 'notfound':
      return here('a page that went missing');
    default:
      return here('atpota.to');
  }
}

export const POE_BLUESKY_URL = 'https://bsky.app/profile/poe.atpota.to';

export interface NoteCopy {
  text: string;
  /** Optional inline link placed at the "@poe.atpota.to" mention. */
  linkText?: string;
  linkHref?: string;
  /** Offer a "start a new chat" button. */
  offerNewChat?: boolean;
  /**
   * Worth sending the same question again: the turn went wrong on its way, not because of
   * the question, a limit, the chat being switched off or the chat being over. The widget
   * offers "try again" under the newest such note.
   */
  offerRetry?: boolean;
}

/** The burst rule (8 per 10 minutes) and the firewall never ask for longer; a longer wait means a daily cap. */
export const SHORT_BREAK_MAX_S = 600;

/** "about a minute", "about 7 minutes", "about an hour", "about 20 hours". */
export function waitPhrase(seconds: number): string {
  const m = Math.max(1, Math.ceil(seconds / 60));
  if (m < 60) return m === 1 ? 'about a minute' : `about ${m} minutes`;
  const h = Math.round(seconds / 3600);
  return h <= 1 ? 'about an hour' : `about ${h} hours`;
}

export function noteCopy(code: NoteCode, retryAfter?: number): NoteCopy {
  switch (code) {
    case 'not_configured':
      // Also what the kill switch (POE_CHAT_DISABLED) answers, so it must be true after launch too.
      return {
        text: "poe isn't answering on the website right now. you can ask @poe.atpota.to on bluesky in the meantime.",
        linkText: '@poe.atpota.to',
        linkHref: POE_BLUESKY_URL,
      };
    case 'rate_limited':
      if (retryAfter && retryAfter > SHORT_BREAK_MAX_S) {
        // A daily cap: not "in a row", and not a short break. No "tomorrow": the window is a rolling 24 hours.
        return {
          text: `that's all the questions i can take from you for now. try again in ${waitPhrase(retryAfter)}, or ask @poe.atpota.to on bluesky.`,
          linkText: '@poe.atpota.to',
          linkHref: POE_BLUESKY_URL,
        };
      }
      return {
        text: retryAfter
          ? `that's a lot of questions in a row, so i need a short break. try again in ${waitPhrase(retryAfter)}.`
          : "that's a lot of questions in a row, so i need a short break. try again in a few minutes.",
      };
    case 'bad_request':
      return { text: "i couldn't read that one. try asking it a different way, in under 1000 characters." };
    case 'timeout':
      return { text: 'that took too long, so i stopped digging. try again, or ask something smaller?', offerRetry: true };
    case 'conversation_over':
      return { text: "this chat has run its course. start a new one and i'm all yours.", offerNewChat: true };
    case 'busy':
      return { text: "i'm still working on your last question. give me a moment, then ask again.", offerRetry: true };
    case 'offline':
      return { text: "looks like you're offline. i'll be here when you're back.", offerRetry: true };
    case 'network':
      return { text: "i couldn't get through just now. check your connection and try again?", offerRetry: true };
    case 'interrupted':
      return { text: 'i lost that answer when the page changed. ask me again?', offerRetry: true };
    case 'cut_off':
      return { text: 'my answer got cut off. try asking again?', offerRetry: true };
    case 'empty':
      return { text: 'i came up empty on that one. try again, or ask another way?', offerRetry: true };
    case 'signed_in':
      return { text: "you're signed in now, so this is a fresh chat. i can remember you from here on." };
    case 'signed_out':
      return { text: "you're not signed in anymore, so this is a fresh chat, and i won't remember it." };
    case 'fresh_start':
      // The proxy started a new conversation (the cookie ran out, or "new chat" in another tab).
      return { text: "i lost track of our earlier chat, so we're starting fresh. i won't remember what's above." };
    case 'upstream':
    default:
      return { text: 'something went wrong on my side. try again in a moment?', offerRetry: true };
  }
}
