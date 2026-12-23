// A node:test reporter that prints one JSON array: each top-level test, passed or not, and the first line of
// its failure. The runner reads it; the agents get those names and lines back in a fix round.
export default async function* jsonReporter(source: AsyncIterable<any>) {
  const out: { name: string; file?: string; ok: boolean; message?: string }[] = [];
  for await (const e of source) {
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue;
    if (e.data.nesting !== 0 || e.data.details?.type === 'suite') continue;
    const err = e.data.details?.error;
    const message = err
      ? String(err.cause?.message ?? err.message ?? err).split('\n')[0]
      : undefined;
    out.push({ name: e.data.name, file: e.data.file, ok: e.type === 'test:pass', message });
  }
  yield `${JSON.stringify(out)}\n`;
}
