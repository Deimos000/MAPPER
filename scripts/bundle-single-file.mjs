// Inlines dist/ into one self-contained .html that runs from file:// with no server.
// Data files normally fetched from /data/*.json are embedded and served by a fetch shim.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const out = process.argv[2] ?? join(root, 'Cartographer.html');

const html = readFileSync(join(dist, 'index.html'), 'utf8');
const jsFile = html.match(/src="\/assets\/([^"]+\.js)"/)?.[1];
const cssFile = html.match(/href="\/assets\/([^"]+\.css)"/)?.[1];
if (!jsFile) throw new Error('no bundle found in dist/index.html');

const js = readFileSync(join(dist, 'assets', jsFile), 'utf8');
const css = cssFile ? readFileSync(join(dist, 'assets', cssFile), 'utf8') : '';

// Every JSON blob the app can request, keyed by the URL path it asks for.
const data = {};
for (const f of readdirSync(join(dist, 'data'))) {
  if (!f.endsWith('.json')) continue;
  data[`/data/${f}`] = readFileSync(join(dist, 'data', f), 'utf8');
}

// `</script` and U+2028/9 are the only sequences that can break out of a script tag.
const safe = (s) =>
  s.replace(/<\/script/gi, '<\\/script').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const shim = `
const __DATA__ = ${safe(JSON.stringify(data))};
const __realFetch = window.fetch ? window.fetch.bind(window) : null;
window.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const key = Object.keys(__DATA__).find((k) => url.endsWith(k) || url.endsWith(k.slice(1)));
  if (key) {
    return Promise.resolve(
      new Response(__DATA__[key], { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
  }
  if (!__realFetch) return Promise.reject(new Error('fetch unavailable: ' + url));
  return __realFetch(input, init);
};
`;

const doc = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>Cartographer</title>
    <style>${css}</style>
  </head>
  <body>
    <div id="root"></div>
    <script>${shim}</script>
    <script type="module">${safe(js)}</script>
  </body>
</html>
`;

writeFileSync(out, doc);
console.log(`${out}  ${(Buffer.byteLength(doc) / 1e6).toFixed(1)} MB`);
