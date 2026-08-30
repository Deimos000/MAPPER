# Cartographer

A map-drawing game. You are shown partial geography and must draw the missing feature
by hand; the real feature is then revealed and your attempt is graded 0–100%.

Three modes:

- **Border** — two neighbouring countries are drawn with the border between them
  omitted. Draw the missing boundary arc.
- **Country** — only land vs. water is shown, plus a marker on one capital city.
  Draw a closed loop around the country that capital belongs to.
- **River** — a source marker, a mouth marker and the outlines of the countries the
  river crosses. Draw the river as an open polyline.

There is no tile basemap: tiles would render the very borders and rivers being guessed.
Everything is vector data (Natural Earth / world-atlas, vendored into `public/data`)
projected with d3-geo and drawn as SVG, with a Canvas overlay for the live ink stroke.
All scoring happens in geographic space (kilometres), so a score is independent of zoom,
projection and screen size.

## Getting started

```sh
npm install      # install dependencies
npm run fetch:data   # vendor the geodata into public/data (idempotent, run once)
npm run dev      # http://localhost:5173
```

`fetch:data` needs network access; everything after that runs fully offline.

## Scripts

| Script              | What it does                                     |
| ------------------- | ------------------------------------------------ |
| `npm run dev`       | Vite dev server on port 5173                     |
| `npm run build`     | Type-check, then production build into `dist/`   |
| `npm run preview`   | Serve the production build locally               |
| `npm test`          | Run the vitest suite once                        |
| `npm run typecheck` | `tsc --noEmit`                                   |
| `npm run fetch:data`| Download + trim the geodata into `public/data`   |

## Layout

```
scripts/      data fetch + prep scripts
public/data/  vendored geodata + manifest.json (committed on purpose)
src/data/     data loading + typed accessors
src/geo/      projection, topology, mesh, hit-testing
src/scoring/  similarity metrics + grading (pure, unit-tested)
src/game/     mode definitions, round generation, store
src/ui/       React components, theme, screens
```

Imports use the `@/` alias for `src/` (e.g. `import { grade } from '@/scoring'`).
TypeScript runs in strict mode with `noUncheckedIndexedAccess`; see `SPEC.md` for the
full build contract.
