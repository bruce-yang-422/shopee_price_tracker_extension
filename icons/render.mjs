import {readFileSync, writeFileSync} from 'node:fs';
import {Resvg} from '@resvg/resvg-js';

const source = readFileSync(new URL('./tracking.svg', import.meta.url));
for (const size of [16, 32, 48, 128]) {
  const png = new Resvg(source, {fitTo: {mode: 'width', value: size}}).render().asPng();
  writeFileSync(new URL('./tracking-' + size + '.png', import.meta.url), png);
}
