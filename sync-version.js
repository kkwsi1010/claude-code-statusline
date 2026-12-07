#!/usr/bin/env node
// Sync version from package.json to all scripts before publish
const fs = require('fs');
const path = require('path');

const pkg = require('./package.json');
const v = `v${pkg.version}`;

const files = [
  ['statusline.sh', /v\d+\.\d+\.\d+/g],
  ['statusline.ps1', /v\d+\.\d+\.\d+/g],
  ['statusline.js', /v\d+\.\d+\.\d+/g],
  ['config-ui.js', /v\d+\.\d+\.\d+/g],
];

for (const [file, pattern] of files) {
  const p = path.join(__dirname, file);
  if (!fs.existsSync(p)) continue;
  const content = fs.readFileSync(p, 'utf8');
  const updated = content.replace(pattern, v);
  if (content !== updated) {
    fs.writeFileSync(p, updated);
    console.log(`Updated ${file} to ${v}`);
  }
}

// Runs as prepublishOnly, so stop the publish if a packed file has CRLF line
// endings: 1.1.0 went out from a Windows checkout with a CRLF statusline.sh that
// bash cannot run. .gitattributes keeps checkouts LF; this catches anything else.
const crlf = pkg.files.filter(f => {
  const p = path.join(__dirname, f);
  return fs.existsSync(p) && fs.readFileSync(p).includes('\r\n');
});
if (crlf.length) {
  console.error(`CRLF line endings in ${crlf.join(', ')}. Convert them to LF before publishing`
    + ' (on a clean tree: git rm -r --cached -q . then git reset --hard).');
  process.exit(1);
}
