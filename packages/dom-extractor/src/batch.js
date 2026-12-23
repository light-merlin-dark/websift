// Optional ETL adapter. Leave the single-page build free of worker imports.
import { Worker, workerData, parentPort } from "node:worker_threads";
import { extract } from "./index.js";
if (workerData?.webxtractPool && parentPort) {
  parentPort.on("message", async ({ i, html, url }) => {
    try {
      parentPort.postMessage({ i, result: await extract(html, { url }) });
    } catch (e) {
      parentPort.postMessage({ i, error: e.message });
    }
  });
}
export async function extractMany(pages, { workers = 4 } = {}) {
  if (
    !Array.isArray(pages) ||
    !Number.isInteger(workers) ||
    workers < 1 ||
    workers > 32
  )
    throw TypeError("Expected pages and 1 to 32 workers");
  const out = [],
    pool = [];
  let next = 0;
  try {
    await Promise.all(
      Array.from(
        { length: Math.min(pages.length, workers) },
        () =>
          new Promise((done, fail) => {
            const w = new Worker(new URL(import.meta.url), {
              workerData: { webxtractPool: true },
              execArgv: [],
            });
            pool.push(w);
            function send() {
              if (next === pages.length) {
                done();
                return;
              }
              const i = next++;
              w.postMessage({ i, html: pages[i]?.html, url: pages[i]?.url });
            }
            w.on("error", fail);
            w.on("exit", (code) => fail(Error("Worker exited " + code)));
            w.on("message", ({ i, ...data }) => {
              out[i] = data;
              send();
            });
            send();
          }),
      ),
    );
    return out;
  } finally {
    await Promise.all(pool.map((worker) => worker.terminate()));
  }
}
