/**
 * Share codes — SPEC 4.2. The UI imports from here.
 *
 * `crockford` is the alphabet, `bits` is the packing and the CRC, `code` is the
 * layout and the two public functions. Nothing in here touches React, the DOM,
 * a clock or a network: a code is a pure function of a config, which is what
 * lets the round trip be property-tested.
 */

export {
  canonicaliseConfig,
  canonicaliseSeed,
  CODE_CHARS,
  decodeMatchCode,
  encodeMatchCode,
  HP_STEP,
  MAX_HP,
  MAX_QUOTA_COUNT,
  MIN_HP,
  quantiseHp,
  SEED_LENGTH,
  SHARE_CODE_PREFIX,
  SHARE_CODE_VERSION,
  shareCodeLayout,
  type DecodeResult,
} from './code';

export { CROCKFORD_ALPHABET, normaliseAlphabet } from './crockford';
