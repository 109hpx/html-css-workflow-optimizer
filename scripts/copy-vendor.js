// Copies what the extension loads at run time into out/ (node_modules is not packaged):
// - the parts of PDF.js it uses, into out/vendor/pdfjs;
// - the runtime dependencies in package.json (the Anthropic SDK for CLD, with what it needs), into
//   out/node_modules, where require() from out/ finds them. Only CommonJS code, JSON and licences are copied:
//   no type definitions, TypeScript sources, ES module builds, source maps or docs.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const nodeModules = path.join(root, 'node_modules');

const pdfFrom = path.join(nodeModules, 'pdfjs-dist');
const pdfTo = path.join(root, 'out', 'vendor', 'pdfjs');
fs.mkdirSync(pdfTo, { recursive: true });
for (const [src, dest] of [
  ['legacy/build/pdf.min.mjs', 'pdf.min.mjs'],
  ['legacy/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
  ['LICENSE', 'LICENSE'],
]) {
  fs.copyFileSync(path.join(pdfFrom, src), path.join(pdfTo, dest));
}
console.log(`PDF.js ${require(path.join(pdfFrom, 'package.json')).version} copied to out/vendor/pdfjs`);

/** The folder Node would load `name` from when it is required by code in `fromDir`. */
function resolvePackage(name, fromDir) {
  for (let dir = fromDir; dir.startsWith(root); dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (dir === root) break;
  }
  throw new Error(`Runtime dependency ${name} is not installed: run npm install.`);
}

const skipFile = file => /\.(?:map|d\.[cm]?ts|ts|mts|cts|mjs|md)$/i.test(file) && !/^licen[cs]e/i.test(file);

function copyTree(from, to) {
  let count = 0;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue; // nested dependencies are copied on their own
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      count += copyTree(src, dest);
    } else if (entry.isFile() && !skipFile(entry.name)) {
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(src, dest);
      count++;
    }
  }
  return count;
}

const runtimeTo = path.join(root, 'out', 'node_modules');
fs.rmSync(runtimeTo, { recursive: true, force: true });
const pkg = require(path.join(root, 'package.json'));
const queue = Object.keys(pkg.dependencies ?? {}).map(name => [name, root]);
const copied = new Set();
let files = 0;
while (queue.length) {
  const [name, fromDir] = queue.shift();
  const dir = resolvePackage(name, fromDir);
  if (copied.has(dir)) continue;
  copied.add(dir);
  files += copyTree(dir, path.join(runtimeTo, path.relative(nodeModules, dir)));
  const meta = require(path.join(dir, 'package.json'));
  for (const dep of Object.keys(meta.dependencies ?? {})) queue.push([dep, dir]);
}
console.log(`${copied.size} runtime packages (${files} files) copied to out/node_modules`);
