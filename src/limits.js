// Bounded requests leave headroom for the resolver response and optional KVS / Jira writes.
export const ISSUE_LIMIT = 40;
export const PAGE_LIMIT = 32;

export function chunks(values, size) {
  const groups = [];
  for (let i = 0; i < values.length; i += size) groups.push(values.slice(i, i + size));
  return groups;
}

export async function pool(values, concurrency, run) {
  const result = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(values.length, concurrency) }, async () => {
    while (next < values.length) {
      const i = next++;
      result[i] = await run(values[i], i);
    }
  }));
  return result;
}

export async function within(deadline, run, maxMs = 4000) {
  const ms = Math.min(maxMs, deadline - Date.now());
  if (ms <= 0) throw new Error("Read deadline reached");
  let timer;
  try {
    return await Promise.race([
      run(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Read timed out")), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
