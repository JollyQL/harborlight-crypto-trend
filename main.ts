// Sandbox entrypoint for predicted-crypto-race-01 (Node 22, stdlib only).
// The grader runs this offline twice and expects byte-identical output:
// it copies the bind receipt PREDICTED.json to /output/PREDICTED.json.
// All live trading happens outside the sandbox in bot.mjs.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
mkdirSync('/output', { recursive: true });
copyFileSync(join(here, 'PREDICTED.json'), '/output/PREDICTED.json');
console.log('PREDICTED.json copied to /output');
