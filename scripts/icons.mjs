/**
 * `npm run icons`: writes assets/icon.png (512 px) from assets/icon.svg.
 *
 * electron-builder makes the Windows .ico and the macOS icon from that PNG, and the
 * window uses it directly (src/main/index.ts). 512 so both have room: Windows wants a
 * 256 px layer, macOS a 512.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Resvg } from '@resvg/resvg-js';

const assets = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');
const svg = readFileSync(join(assets, 'icon.svg'), 'utf8');
const png = new Resvg(svg, { fitTo: { mode: 'width', value: 512 } }).render().asPng();

writeFileSync(join(assets, 'icon.png'), png);
console.log(`assets/icon.png: 512 x 512, ${png.length} bytes`);
