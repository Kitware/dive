const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { resolve } = require('node:path');
const test = require('node:test');

const launcher = resolve('.electron/tools/dive-job.exe');

test('preserves arguments, stdout, stderr and exit status', () => {
  const args = ['two words', '"quoted"', '', 'ends with slash\\'];
  const script = 'console.log(JSON.stringify(process.argv.slice(1))); console.error("error stream"); process.exitCode = 7';
  const result = spawnSync(launcher, ['--exec', process.execPath, '-e', script, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 7, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
  assert.match(result.stderr, /error stream/);
});

test('runs the VIAME style cmd command once', () => {
  const result = spawnSync(launcher, ['--shell', process.env.ComSpec, 'echo first && echo second'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /first\s+second/);
});

for (const cancel of [false, true]) {
  test(cancel ? 'cancels a live process tree' : 'reaps descendants after their parent exits', async () => {
    const script = [
      'const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {stdio:"inherit"});',
      'console.log(child.pid); child.unref();',
      cancel ? 'setTimeout(() => {}, 60000)' : 'process.exitCode = 5',
    ].join('\n');
    const runner = spawn(launcher, ['--exec', process.execPath, '-e', script], { timeout: 25000 });
    const closed = once(runner, 'close');
    let output = '';
    runner.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
      if (cancel && output.includes('\n')) runner.kill();
    });
    const [code] = await closed;
    if (!cancel) assert.equal(code, 5);
    const pid = Number(output.trim());
    assert.ok(pid > 0);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  });
}
