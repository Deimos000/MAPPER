/**
 * The sliver of `node:fs` the round tests need.
 *
 * WHY this file exists: `@types/node` is deliberately not part of the dependency
 * contract (SPEC section 3, and agent A's scaffold deviation says so
 * explicitly), but the round tests must read the REAL geodata out of
 * /public/data — a fixture that agrees with whatever the generator happens to do
 * today would prove nothing. Declaring the one function used is cheaper than
 * adding a dependency, and it disappears the moment `@types/node` ever arrives.
 */
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
}
