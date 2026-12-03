/**
 * Capture a real library-window screenshot with generated sample videos.
 * Requires a graphical session; the app exits after writing the PNG.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const output = path.resolve(projectRoot, process.argv[2] ?? 'docs/screenshots/library.png');
const outputRoot = path.join(projectRoot, 'docs', 'screenshots') + path.sep;
if (!output.startsWith(outputRoot)) {
  console.error(`Screenshot output must be under ${outputRoot}`);
  process.exit(1);
}

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dance-library-screenshot-'));
const dataRoot = path.join(fixtureRoot, 'user-data');
const sampleRoot = path.join(fixtureRoot, 'sample-videos');
fs.mkdirSync(path.dirname(output), { recursive: true });
const makeFixture = spawnSync(
  process.execPath,
  [path.join(__dirname, 'make-sample-videos.cjs'), sampleRoot],
  {
    stdio: 'inherit',
  },
);
if (makeFixture.status !== 0) process.exit(makeFixture.status ?? 1);

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const capture = spawnSync(npm, ['run', 'dev'], {
  cwd: projectRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    DANCE_LIBRARY_SCREENSHOT: output,
    DANCE_LIBRARY_USER_DATA: dataRoot,
    DANCE_LIBRARY_IMPORT: sampleRoot,
  },
});
fs.rmSync(fixtureRoot, { recursive: true, force: true });
process.exit(capture.status ?? 1);
