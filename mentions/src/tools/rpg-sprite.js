// rpg-sprite.js
// Poe's rpg.actor sprite. Reads the sheets the site serves, shows the
// actor.rpg.sprite record they make and what it would change, and writes it when
// asked. Nothing is written without --write.
//
//   npm run rpg-sprite                         show the record, write nothing
//   npm run rpg-sprite -- --write              upload the sheets and write the record
//   npm run rpg-sprite -- --from ./some/folder read the sheets from a folder, not the site
//
// The sheets come from website/public/poe-sprite/ (drawn by
// branding/poe-sprite/render.mjs), so the site has to have deployed them first, or
// --from has to point at a copy of that folder.

import { config } from '../config.js';
import { DEFAULT_SOURCE, publishSprite } from '../rpg-sprite.js';

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;

const args = process.argv.slice(2);
let write = false;
let source = DEFAULT_SOURCE;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--write') write = true;
  else if (args[i] === '--from' && args[i + 1]) source = args[++i];
  else {
    console.error(`don't know ${args[i]}. usage: npm run rpg-sprite -- [--write] [--from <https address or folder>]`);
    process.exit(1);
  }
}

console.log(`\n${bold('account')}  ${config.botDid}  ${dim(`@${config.botHandle}`)}`);
console.log(`${bold('sheets')}   ${source}`);

try {
  const result = await publishSprite({ source, write });
  for (const sheet of result.sheets) {
    console.log(`  ${sheet.file.padEnd(22)} ${String(sheet.bytes).padStart(6)} bytes  ${dim(sheet.cid)}`);
  }
  console.log(`\n${bold('record')}  ${dim('at://' + config.botDid + '/actor.rpg.sprite/self')}`);
  console.log(JSON.stringify(result.record, null, 2).replace(/^/gm, '  '));
  if (result.changes.length) {
    console.log(`\n${bold(result.status === 'set' ? 'changed' : 'would change')}`);
    for (const line of result.changes) console.log(`  ${line}`);
  }
  if (result.status === 'unchanged') {
    console.log(`\n${bold('up to date.')} the record already says this, so nothing was written.\n`);
  } else if (result.status === 'dry_run') {
    console.log(`\n${bold('dry run.')} nothing was written. add --write to publish:  npm run rpg-sprite -- --write\n`);
  } else {
    console.log(`\n${bold('written.')} ${result.uri}  ${dim(result.cid)}`);
    console.log(`rpg.actor refresh: ${result.refresh}`);
    console.log(`look: https://rpg.actor/@${config.botHandle}\n`);
  }
} catch (err) {
  console.error(`\n${bold('stopped.')} ${err.message}\n`);
  process.exit(1);
}
