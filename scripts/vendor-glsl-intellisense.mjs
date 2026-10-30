import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { build } from 'esbuild';

const revision = '5e487287fa9bcb306fd4f791ab4306cba98eb8f8';
const root = fileURLToPath(new URL('../', import.meta.url));
const repository = process.env.GLSL_UPSTREAM ?? await mkdtemp(path.join(tmpdir(), 'glsl-engine-'));
if (!process.env.GLSL_UPSTREAM) {
  execFileSync('git', ['clone', '--quiet', 'https://github.com/racz16/WebGL-GLSL-Editor.git', repository]);
}
const actualRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
if (actualRevision !== revision) execFileSync('git', ['checkout', '--quiet', revision], { cwd: repository });
const output = path.join(root, 'src/shaderlibrary/editor/intellisense/vendor');
await mkdir(output, { recursive: true });
const cli = path.join(root, 'node_modules/antlr4ts-cli/antlr4ts');
for (const args of [['AntlrGlslLexer.g4'], ['-no-listener', '-visitor', 'AntlrGlslParser.g4']]) {
  execFileSync(process.execPath, [cli, '-o', '../src/_generated', ...args], { cwd: path.join(repository, 'syntaxes'), stdio: 'inherit' });
}
const result = await build({ entryPoints: [path.join(root, 'scripts/glsl-intellisense/engine.ts')], outfile: path.join(output, 'engine.js'), bundle: true, format: 'esm', platform: 'browser', minify: true, legalComments: 'none', metafile: true, inject: [path.join(root, 'scripts/glsl-intellisense/browser.ts')], alias: { upstream: path.join(repository, 'src'), vscode: path.join(root, 'scripts/glsl-intellisense/vscode.ts') }, nodePaths: [path.join(root, 'node_modules')] });
await writeFile(path.join(output, 'LICENSE.txt'), await readFile(path.join(repository, 'LICENSE.txt')));
await writeFile(path.join(output, 'ANTLR-LICENSE.txt'), await readFile(path.join(root, 'node_modules/antlr4ts/LICENSE')));
const packages = new Set();
for (const input of Object.keys(result.metafile.inputs).filter(input => input.includes('node_modules'))) {
  let directory = path.dirname(path.resolve(input));
  while (directory !== path.dirname(directory) && !existsSync(path.join(directory, 'package.json'))) directory = path.dirname(directory);
  packages.add(directory);
}
const notices = [];
for (const directory of [...packages].sort()) {
  const pkg = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
  for (const filename of ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'license', 'license.txt']) {
    if (existsSync(path.join(directory, filename))) {
      notices.push(`${pkg.name}@${pkg.version}\n${await readFile(path.join(directory, filename), 'utf8')}`);
      break;
    }
  }
}
await writeFile(path.join(output, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
