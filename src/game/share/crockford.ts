/**
 * Crockford base32: the alphabet a human can retype from a chat message.
 *
 * The four omissions are the entire point. `I` and `1`, `L` and `1`, `O` and
 * `0` are indistinguishable in most of the fonts a code will be read in, so the
 * alphabet contains only one of each pair and the decoder ACCEPTS the confusable
 * as an alias. `U` is left out as well, which removes the accidental obscenity
 * a 12-character random string would otherwise produce a few times a day.
 *
 * Decoding is deliberately forgiving about everything that carries no
 * information — case, spaces, dashes, a pasted `CTG` prefix — and unforgiving
 * about everything that does. The checksum lives in `./bits`; this file only
 * moves between characters and bits.
 */

export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Bits carried by one character. */
export const BITS_PER_CHAR = 5;

const VALUE_OF = new Map<string, number>();
for (let i = 0; i < CROCKFORD_ALPHABET.length; i++) {
  VALUE_OF.set(CROCKFORD_ALPHABET[i] ?? '', i);
}
// Crockford's transcription aliases. `U` is NOT aliased: it is excluded from
// the alphabet, so seeing one means the code was mistyped or is not ours.
VALUE_OF.set('O', 0);
VALUE_OF.set('I', 1);
VALUE_OF.set('L', 1);

/** Bits (MSB first) -> characters. The length must be a multiple of 5. */
export function bitsToChars(bits: readonly number[]): string {
  if (bits.length % BITS_PER_CHAR !== 0) {
    throw new RangeError(`${bits.length} bits is not a whole number of base32 characters`);
  }
  let out = '';
  for (let i = 0; i < bits.length; i += BITS_PER_CHAR) {
    let value = 0;
    for (let b = 0; b < BITS_PER_CHAR; b++) value = (value << 1) | (bits[i + b] ?? 0);
    out += CROCKFORD_ALPHABET[value] ?? '0';
  }
  return out;
}

/** Characters -> bits, or `null` if anything is not in the alphabet. */
export function charsToBits(text: string): number[] | null {
  const bits: number[] = [];
  for (const character of text) {
    const value = VALUE_OF.get(character);
    if (value === undefined) return null;
    for (let b = BITS_PER_CHAR - 1; b >= 0; b--) bits.push((value >>> b) & 1);
  }
  return bits;
}

/**
 * Strip everything a human might add and fold the aliases.
 *
 * Separators are dropped wholesale rather than checked, because the grouping is
 * a readability device: `CTG-9F3K-2M7Q-4B8N`, `ctg 9f3k 2m7q 4b8n` and
 * `9F3K2M7Q4B8N` are the same code, and refusing one of them teaches the player
 * that the code is fragile.
 */
export function normaliseAlphabet(raw: string): string {
  let out = '';
  for (const character of raw.toUpperCase()) {
    if (/[\s\-_.,:/]/.test(character)) continue;
    const value = VALUE_OF.get(character);
    // Re-emit the CANONICAL character for the value, so an aliased `O` becomes
    // a `0` here and never reaches the bit decoder as a special case.
    out += value === undefined ? character : (CROCKFORD_ALPHABET[value] ?? character);
  }
  return out;
}

/** Are all characters in the alphabet (after normalisation)? */
export function isCrockford(text: string): boolean {
  for (const character of text) {
    if (!VALUE_OF.has(character)) return false;
  }
  return true;
}
