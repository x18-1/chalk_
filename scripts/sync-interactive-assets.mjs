/** Copy only allowlisted installed interactive libraries. No build/runtime CDN downloads. */
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INTERACTIVE_LIBRARIES } from '../packages/chalkboard-generation/dist/browser.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = join(root, 'apps/web');
const require = createRequire(join(webRoot, 'package.json'));
const output = join(webRoot, 'public/vendor/interactive');

// apps/web keeps katex@0.18.4 for the host app while interactive frames pin
// katex@0.16.38 via the `interactive-katex` npm alias to match INTERACTIVE_LIBRARIES.
const PACKAGE_RESOLVE_ALIASES = {
  katex: 'interactive-katex',
};

async function findPackageDirectory(specifier, expectedName, expectedVersion) {
  let directory = dirname(require.resolve(specifier));
  while (true) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      if (manifest.name === expectedName) {
        if (manifest.version !== expectedVersion) {
          throw new Error(
            `${expectedName}: expected ${expectedVersion}, installed ${manifest.version}`,
          );
        }
        return directory;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`Package root not found for ${specifier} (${expectedName})`);
    directory = parent;
  }
}

await mkdir(output, { recursive: true });
for (const library of INTERACTIVE_LIBRARIES) {
  const specifier = PACKAGE_RESOLVE_ALIASES[library.package] ?? library.package;
  const directory = await findPackageDirectory(specifier, library.package, library.version);
  const target = join(output, `${library.package}@${library.version}`);
  await rm(target, { recursive: true, force: true });
  for (const file of [...library.files, library.license]) {
    await mkdir(dirname(join(target, file)), { recursive: true });
    await cp(join(directory, file), join(target, file), { recursive: true });
  }
}
console.log(`Synced ${INTERACTIVE_LIBRARIES.length} hosted interactive libraries to apps/web/public/vendor/interactive.`);
