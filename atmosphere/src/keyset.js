// keyset.js
// A set of 53-bit numbers (host-activity.js didKey: a DID's SHA-256, cut to a number) in
// one Float64Array: 8 bytes a slot, outside V8's heap. A Map keyed by the DID itself costs
// a couple of hundred bytes an entry on the heap, and the station's heap is 160 MB
// (atpotato-weather.service): on 2026-11-30 the PLC directory logged an update for most of
// a million accounts on Bluesky's hosts, plc-watch.js remembered each as a Map entry, and
// the station ran out of heap and restarted every ten minutes from 06:15 UTC on.
//
// Open addressing with linear probing; the keys are already evenly spread, so the low bits
// are the slot. It only grows (doubling, up to maxSlots) and nothing is ever taken out. Full
// is three quarters of maxSlots: about 1.57 million keys in 16.8 MB at the default, which
// leaves the unit's MemoryHigh (192 MB) alone.

export const DEFAULT_SLOTS = 1 << 16;
export const MAX_SLOTS = 1 << 21;
const FULL = 0.75;

const isPowerOfTwo = (n) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

export class KeySet {
  constructor({ slots = DEFAULT_SLOTS, maxSlots = MAX_SLOTS } = {}) {
    if (!isPowerOfTwo(slots) || !isPowerOfTwo(maxSlots) || maxSlots < slots) throw new Error('KeySet needs slots and maxSlots that are powers of two');
    this.keys = new Float64Array(slots);
    this.maxSlots = maxSlots;
    this.size = 0;
  }

  /** The slot a key is in, or the empty one it would go in. 0 marks an empty slot, so a key of 0 is kept as 1. */
  slotOf(keys, key) {
    const mask = keys.length - 1;
    let i = key % keys.length;
    while (keys[i] !== 0 && keys[i] !== key) i = (i + 1) & mask;
    return i;
  }

  has(key) {
    const k = key === 0 ? 1 : key;
    return this.keys[this.slotOf(this.keys, k)] === k;
  }

  /** Adds a key. True when it's in the set now; false when the set is full and it isn't. */
  add(key) {
    const k = key === 0 ? 1 : key;
    let i = this.slotOf(this.keys, k);
    if (this.keys[i] === k) return true;
    if (this.size + 1 > this.keys.length * FULL) {
      if (this.keys.length >= this.maxSlots) return false;
      const bigger = new Float64Array(this.keys.length * 2);
      for (const old of this.keys) if (old !== 0) bigger[this.slotOf(bigger, old)] = old;
      this.keys = bigger;
      i = this.slotOf(bigger, k);
    }
    this.keys[i] = k;
    this.size++;
    return true;
  }
}
