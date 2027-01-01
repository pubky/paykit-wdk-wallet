import { readFileSync } from 'fs';
import { join } from 'path';

import { PAYKIT_PACKAGES, WDK_PACKAGES } from '../versions';

const root = join(__dirname, '..', '..', '..');
const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));

describe('SDK versions shown in Network details', () => {
  it('match the exact pins in package.json', () => {
    const { dependencies } = readJson('package.json');
    for (const { name, version } of [...WDK_PACKAGES, ...PAYKIT_PACKAGES]) expect(dependencies[name]).toBe(version);
  });
});
