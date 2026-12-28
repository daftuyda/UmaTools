'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { availableParallelism } = require('node:os');
const { scripts } = require('../package.json');

// npm already set up the project directory and PATH. Reuse the individual
// commands without starting a new copy of npm for every step.
const groups = {
  lint: ['lint:js', 'lint:py'],
  test: [
    'test:team-trials',
    'test:rating-shared',
    'test:token-planner',
    'test:api',
    'test:master',
    'test:audit-regressions',
    'test:optimizer-functions',
  ],
  check: ['check:guides', 'check:static', 'check:seo', 'test:data', 'test:smoke'],
};

async function run(name, capture) {
  const command = scripts[name];
  if (!command) throw new Error(`Missing package script: ${name}`);
  const header = `\n> ${name}\n> ${command}\n`;
  if (!capture) console.log(header);
  const child = spawn(command, {
    shell: process.env.npm_config_script_shell || true,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    windowsHide: true,
    env: { ...process.env, npm_lifecycle_event: name, npm_lifecycle_script: command },
  });
  const output = [];
  if (capture) {
    child.stdout.on('data', (chunk) => output.push([process.stdout, chunk]));
    child.stderr.on('data', (chunk) => output.push([process.stderr, chunk]));
  }
  const [status] = await once(child, 'close');
  return { header, output, status: status ?? 1 };
}

// Stop scheduling on failure and report in package order, including the exit
// code of the first failing step. Keep each test's TAP output together.
async function runSteps(steps, limit = 1) {
  const results = [];
  let next = 0;
  let printed = 0;
  let failed = false;
  async function worker() {
    while (!failed && next < steps.length) {
      const index = next++;
      results[index] = await run(steps[index], limit > 1);
      if (results[index].status) failed = true;
      while (results[printed] && !process.exitCode) {
        const { header, output, status } = results[printed++];
        if (limit > 1) console.log(header);
        for (const [stream, chunk] of output) stream.write(chunk);
        if (status) process.exitCode = status;
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));
}

async function main(group) {
  if (!Object.hasOwn(groups, group)) throw new Error(`Unknown task group: ${group}`);
  if (group === 'lint') return runSteps(groups.lint);
  if (group === 'check') {
    await runSteps(groups.lint);
    if (process.exitCode) return;
  }
  const steps = group === 'check' ? groups.test.concat(groups.check) : groups.test;
  await runSteps(steps, Math.min(4, availableParallelism()));
}

main(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
