// Copies the parts of PDF.js the extension loads at run time into out/vendor (node_modules is not packaged).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const from = path.join(root, 'node_modules', 'pdfjs-dist');
const to = path.join(root, 'out', 'vendor', 'pdfjs');
fs.mkdirSync(to, { recursive: true });
for (const [src, dest] of [
  ['legacy/build/pdf.min.mjs', 'pdf.min.mjs'],
  ['legacy/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
  ['LICENSE', 'LICENSE'],
]) {
  fs.copyFileSync(path.join(from, src), path.join(to, dest));
}
console.log(`PDF.js ${require(path.join(from, 'package.json')).version} copied to out/vendor/pdfjs`);
