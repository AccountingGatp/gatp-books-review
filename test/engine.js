// Loads the app's own Engine (from public/index.html) into Node so tests run the real parsers and checks.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, '..', 'public', 'index.html'), 'utf8');
const m = html.match(/<script id="engine">([\s\S]*?)<\/script>/);
if (!m) throw new Error('Engine script not found in index.html');
const ctx = { console, Date, Math, JSON, Intl, Number, String, Array, Object, Map, Set, RegExp, isFinite, isNaN, parseFloat, parseInt };
vm.createContext(ctx);
vm.runInContext(m[1] + '\n;globalThis.Engine = Engine;', ctx);
const plain = x => JSON.parse(JSON.stringify(x, (k, v) => v));
export const Engine = ctx.Engine;
export { plain };
