// Test report for npm test: the tests that failed, what a file that broke wrote, and the totals. A full run passes
// hundreds of tests, and their names bury the one that matters. For every name, run npm run test:all-names.
import { Readable } from 'node:stream';
import { spec } from 'node:test/reporters';

export default async function* shortReport(events) {
  yield* Readable.from(worthShowing(events)).pipe(new spec());
}

async function* worthShowing(events) {
  const written = new Map();
  const broken = new Set();
  for await (const event of events) {
    const { type, data } = event;
    if (type === 'test:stderr') {
      if (!written.has(data.file)) written.set(data.file, []);
      written.get(data.file).push(event);
    } else if (type === 'test:fail') {
      broken.add(data.file);
      yield event;
    } else if (type === 'test:diagnostic') yield event;
  }
  for (const file of broken) yield* written.get(file) ?? [];
}
