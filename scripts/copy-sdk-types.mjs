import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const source = fileURLToPath(new URL('../sdk/playwright.d.ts', import.meta.url));
const destination = fileURLToPath(new URL('../dist-node/playwright.d.ts', import.meta.url));
await fs.copyFile(source, destination);
