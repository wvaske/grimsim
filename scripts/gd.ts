// Developer CLI for poking at the game database.
//   node scripts/gd.ts rec <record path>          dump one record
//   node scripts/gd.ts ls <regex>                 list record names matching
//   node scripts/gd.ts grep <name regex> <regex>  records whose JSON matches
//   node scripts/gd.ts tag <tag>
import { GameDB } from '../src/core/gamedb.ts';

const game = process.env.GD_GAME ?? 'data/game';
const db = new GameDB(game);
const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'rec') {
  const r = db.get(a);
  const re = b ? new RegExp(b, 'i') : null;
  if (!r) console.log('MISSING');
  else for (const [k, v] of Object.entries(r)) if (!re || re.test(k)) console.log(k, '=', JSON.stringify(v));
} else if (cmd === 'ls') {
  const re = new RegExp(a, 'i');
  for (const n of db.names().filter((n) => re.test(n)).sort()) console.log(n, db.classOf(n));
} else if (cmd === 'grep') {
  const re = new RegExp(a, 'i');
  const re2 = new RegExp(b, 'i');
  for (const n of db.names().filter((n) => re.test(n)).sort()) {
    const j = JSON.stringify(db.get(n));
    if (re2.test(j)) console.log(n);
  }
} else if (cmd === 'tag') {
  console.log(db.tag(a));
} else if (cmd === 'tags') {
  const re = new RegExp(a, 'i');
  for (const [k, v] of db.tags) if (re.test(k) || re.test(v)) console.log(k, '=', v);
} else {
  console.log('usage: gd rec|ls|grep|tag|tags ...');
}
