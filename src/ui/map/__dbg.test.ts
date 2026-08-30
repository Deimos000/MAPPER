import { readFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import { generateRound } from '@/game/rounds';
import type { GameData } from '@/game/rounds';
import { landFeature } from '@/geo/topology';
import { projectionForCamera, visibleBBox } from './camera';
import { kmPerPixel, prepareFeature } from './paths';

const HERE = decodeURIComponent(import.meta.url.replace(/^file:\/\//, ''));
const DIR = `${HERE.slice(0, HERE.indexOf('/src/'))}/public/data/`;
const rj = <T,>(f: string): T => JSON.parse(readFileSync(`${DIR}${f}`, 'utf8')) as T;
const data: GameData = {
  countries50: rj('countries-50m.topo.json'), countries110: rj('countries-110m.topo.json'),
  land50: rj('land-50m.topo.json'), rivers: rj('rivers-50m.geo.json'),
  riversIndex: rj('rivers-index.json'), capitals: rj('capitals.geo.json'),
  countryMeta: rj('country-meta.json'),
};
const W = 800, H = 407;
function parse(d: string) {
  const out: Array<Array<[number, number]>> = [];
  for (const chunk of d.split(/(?=M)/)) {
    const n = chunk.match(/-?\d+(?:\.\d+)?/g); if (!n) continue;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < n.length; i += 2) pts.push([Number(n[i]), Number(n[i+1])]);
    if (pts.length >= 3) out.push(pts);
  }
  return out;
}
function filled(rings: Array<Array<[number,number]>>, x: number, y: number) {
  let inside = false;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a[1] > y) !== (b[1] > y)) { const t = (y - a[1]) / (b[1] - a[1]); if (x < a[0] + t * (b[0] - a[0])) inside = !inside; }
  }
  return inside;
}
describe('dbg', () => {
  it('tolerance vs clip', () => {
    const land = landFeature(data.land50)!;
    for (const seed of ['s5','s8','ui-country','s2']) {
      const round = generateRound({ mode: 'country', difficulty: 'medium', seed }, data);
      const opts = { width: W, height: H, fitTo: round.view.fitTo, padding: round.view.padding, kind: round.view.kind };
      const line: string[] = [];
      for (const zoom of [0.5]) {
        const cam = { zoom, x: (W/2)*(1-zoom), y: (H/2)*(1-zoom) };
        const p = projectionForCamera(opts, cam, 32);
        const vb = visibleBBox(p, W, H, 32);
        const base = kmPerPixel(round.view.fitTo, W, H);
        for (const [name, tol] of [['0', 0], ['1e-6', 1e-6], ['0.01', 0.01], ['1', 1], ['10', 10], ['sc', base/zoom*0.5]] as const) {
          const prepared = prepareFeature(land, vb, tol);
          const rings = prepared ? parse(p.path(prepared as never) ?? '') : [];
          let agree=0,total=0;
          for (let i=1;i<20;i++) for (let j=1;j<12;j++) {
            const x=(W*i)/20,y=(H*j)/12; const g=p.invert([x,y]); if(!g) continue;
            const t = booleanPointInPolygon(g as [number,number], land.geometry as never);
            total++; if (t===filled(rings,x,y)) agree++;
          }
          line.push(`z${zoom}/${name}:${((agree/total)*100).toFixed(0)}%`);
        }
      }
      // eslint-disable-next-line no-console
      console.log(`[dbg] ${round.reveal.title.padEnd(20)} ${line.join('  ')}`);
    }
  });
});
