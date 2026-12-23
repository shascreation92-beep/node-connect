// The laptop's own network, with a stand-in for the Windows part.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

const { Network, isPlainName } = createRequire(import.meta.url)('../desktop/src/network.js');
const tick = () => new Promise((r) => setImmediate(() => setImmediate(r)));

function setup(name) {
  let time = 1000;
  const children = [];
  const asked = [];
  const network = new Network({
    now: () => time,
    run: (program, args, options, done) => { asked.push(args.at(-1)); done(null, `${name}\r\n`); },
    start: () => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
      children.push(child);
      return child;
    },
  });
  const line = async (data, later = 1000) => { time += later; children.at(-1).stdout.write(`${JSON.stringify(data)}\n`); await tick(); };
  return { network, line, children, asked };
}

test('it shows the name, the kind and the live speed', async () => {
  const { network, line } = setup('PTCL-BB');
  network.start();
  await line({ id: 'a', index: 7, kind: 'wifi', down: 5_000_000, up: 1000 });
  assert.deepEqual(network.view, { online: true, kind: 'wifi', name: 'PTCL-BB' });
  assert.deepEqual(network.speed, { down: 0, up: 0 }, 'the first number has nothing to compare with');
  await line({ id: 'a', index: 7, kind: 'wifi', down: 6_250_000, up: 126_000 });
  assert.deepEqual(network.speed, { down: 10, up: 1 });
  network.stop();
});

test('another network starts again, without a false jump in speed', async () => {
  const { network, line } = setup('Office');
  let changes = 0;
  network.on('change', () => { changes += 1; });
  network.start();
  await line({ id: 'a', index: 7, kind: 'wifi', down: 10, up: 10 });
  await line({ id: 'b', index: 9, kind: 'cable', down: 9e9, up: 9e9 });
  assert.equal(network.speed.down, 0);
  assert.equal(network.view.kind, 'cable');
  await line({ id: '', index: 0, kind: '', down: 0, up: 0 });
  assert.equal(network.view.online, false);
  assert.equal(changes, 5); // two networks with a name each, then offline
  network.stop();
});

test('names that say nothing are left out', async () => {
  for (const name of ['Network', 'Network 3', 'Unidentified network', 'Identifying...']) assert.ok(isPlainName(name), name);
  for (const name of ['PTCL-BB 2', 'Network Solutions', 'Nayatel']) assert.ok(!isPlainName(name), name);
  const { network, line } = setup('Network 2');
  network.start();
  await line({ id: 'a', index: 3, kind: 'cable', down: 1, up: 1 });
  assert.equal(network.view.name, '');
  network.stop();
});

test('stopping closes the helper, and only numbers reach the command', async () => {
  const { network, line, children, asked } = setup('Home');
  network.start();
  network.start();
  await line({ id: 'a', index: '7; Remove-Item x', kind: 'wifi', down: 1, up: 1 });
  assert.match(asked[0], /-InterfaceIndex NaN /);
  const ended = new Promise((r) => children[0].stdin.once('finish', r));
  network.stop();
  await ended;
  assert.equal(children.length, 1);
});
