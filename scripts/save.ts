// node scripts/save.ts <player.gdc | transfer.gst>   -> JSON
import { readFileSync } from 'node:fs';
import { parseCharacter, parseStash } from '../src/core/save/parse.ts';
const p = process.argv[2];
const d = readFileSync(p);
console.log(JSON.stringify(p.endsWith('.gdc') ? parseCharacter(d) : parseStash(d), null, 1));
