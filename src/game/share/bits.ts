/**
 * A bit buffer, and the CRC that guards it.
 *
 * Bits are held one per array element. At 60 bits per code that is free, and it
 * makes the packing readable: `write(value, width)` and `read(width)` line up
 * one-for-one with the field table in `./code`, which is the thing a person
 * reading this later needs to be able to check.
 */

/** Bits are written and read most-significant first. */
export class BitWriter {
  private readonly bits: number[] = [];

  write(value: number, width: number): void {
    if (!Number.isInteger(value) || value < 0 || value >= 2 ** width) {
      throw new RangeError(`${value} does not fit in ${width} bits`);
    }
    for (let i = width - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }

  get length(): number {
    return this.bits.length;
  }

  toBits(): number[] {
    return this.bits.slice();
  }
}

export class BitReader {
  private at = 0;

  constructor(private readonly bits: readonly number[]) {}

  get remaining(): number {
    return this.bits.length - this.at;
  }

  read(width: number): number {
    if (width > this.remaining) throw new RangeError('bit buffer exhausted');
    let value = 0;
    for (let i = 0; i < width; i++) {
      value = (value << 1) | (this.bits[this.at + i] ?? 0);
    }
    this.at += width;
    return value >>> 0;
  }
}

/* ------------------------------------------------------------------- crc - */

/**
 * CRC-12, polynomial x^12 + x^11 + x^3 + x^2 + x + 1 (0x80F).
 *
 * ## Why a CRC and not a checksum digit
 *
 * The requirement is not "catch most mistakes", it is "a typo must never decode
 * to a DIFFERENT valid game" — a share code that silently mutates into someone
 * else's match is worse than one that fails, because both players believe they
 * are comparing the same rounds. A sum or a mod-37 digit catches a single wrong
 * character but is blind to a transposition, which is the single most common
 * retyping error there is.
 *
 * A CRC of degree r detects EVERY error burst of length <= r. One base32
 * character is 5 consecutive bits and two adjacent characters are 10, both
 * comfortably inside 12 — so with the checksum appended to make the whole
 * 60-bit word divisible by the generator, every single-character substitution
 * and every adjacent transposition is caught by construction, not by luck. The
 * residual 1-in-4096 applies only to the messier errors (several characters
 * mangled at once), and `share.test.ts` measures it rather than asserting it.
 */
const CRC12_POLY = 0x80f;
export const CRC_WIDTH = 12;

/** Polynomial long division: the remainder of `bits` modulo the generator. */
function remainder(bits: readonly number[]): number {
  let register = 0;
  for (const bit of bits) {
    const overflow = (register >>> (CRC_WIDTH - 1)) & 1;
    register = ((register << 1) & 0xfff) | (bit & 1);
    if (overflow === 1) register ^= CRC12_POLY;
  }
  return register;
}

/** The check value to append to `bits`. */
export function crc12(bits: readonly number[]): number {
  return remainder([...bits, ...new Array<number>(CRC_WIDTH).fill(0)]);
}

/**
 * Is a full codeword (payload followed by its 12 check bits) intact?
 *
 * Asked as "is the whole word divisible by the generator" rather than
 * "recompute and compare", because divisibility is the property the burst
 * guarantee is stated in terms of — and it covers corruption of the check bits
 * themselves, which a recompute-and-compare also does but less obviously.
 */
export function crc12Valid(codeword: readonly number[]): boolean {
  return remainder(codeword) === 0;
}
