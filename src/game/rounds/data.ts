/**
 * The bundle of geodata a round generator needs, and the browser loader for it.
 *
 * `GameData` is passed INTO `generateRound` rather than fetched inside it. That
 * is deliberate and load-bearing:
 *
 *  - `generateRound` stays synchronous, so the store can produce a round inside
 *    a reducer without an await and without a loading flicker between rounds.
 *  - It stays pure, so `(request, data)` fully determines the Round — which is
 *    what makes a daily challenge and a replay reproducible.
 *  - Tests can read the real files off disk with `node:fs` and exercise the real
 *    generator against the real world, instead of a fixture that agrees with
 *    whatever the generator happens to do today.
 */

import {
  loadCapitals,
  loadCountries110,
  loadCountries50,
  loadCountryMeta,
  loadLand50,
  loadRivers,
  loadRiversIndex,
  type CapitalCollection,
  type CountriesTopology,
  type CountryMetaMap,
  type LandTopology,
  type RiverCollection,
  type RiverIndexEntry,
} from '@/data';

export interface GameData {
  countries50: CountriesTopology;
  countries110: CountriesTopology;
  land50: LandTopology;
  rivers: RiverCollection;
  riversIndex: RiverIndexEntry[];
  capitals: CapitalCollection;
  countryMeta: CountryMetaMap;
}

/**
 * Fetch every dataset in parallel. The loaders in `@/data` cache the in-flight
 * promise per file, so calling this twice costs one network round trip.
 */
export async function loadGameData(): Promise<GameData> {
  const [countries50, countries110, land50, rivers, riversIndex, capitals, countryMeta] =
    await Promise.all([
      loadCountries50(),
      loadCountries110(),
      loadLand50(),
      loadRivers(),
      loadRiversIndex(),
      loadCapitals(),
      loadCountryMeta(),
    ]);
  return { countries50, countries110, land50, rivers, riversIndex, capitals, countryMeta };
}
