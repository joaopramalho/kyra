const fs = require("fs");
const log = m => { try { fs.appendFileSync("/tmp/probe.log", `${new Date().toISOString()} ${process.pid} ${m}\n`); } catch {} };
const tail = () => { try { const f = process.env.PROBE_SERVER_LOG; return f && fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").slice(-12).join("\n    ") : "no server log"; } catch (e) { return String(e); } };
const why = e => `${e?.name}: ${e?.message} | cause ${e?.cause?.name} ${e?.cause?.code} ${e?.cause?.message}`;
if (process.env.PROBE_FETCH === "1" && (process.env.VITEST || process.env.VITEST_WORKER_ID || /vitest/.test(process.argv.join(" ")))) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const started = Date.now(), name = `${init?.method ?? "GET"} ${String(input).replace(/[A-Za-z0-9_-]{30,}/g, "*")}`;
    try {
      const response = await real(input, init);
      for (const kind of ["json", "text", "arrayBuffer"]) {
        const read = response[kind].bind(response);
        response[kind] = async () => {
          try {
            if (kind !== "json") return await read();
            const text = await response.text();
            try { return JSON.parse(text); } catch (e) { log(`NOT JSON ${name} ${response.status} ${response.headers.get("content-type")} length ${text.length} after ${Date.now() - started}ms: ${text.slice(0, 300)}\n    ${tail()}`); throw e; }
          } catch (e) { if (e?.name !== "SyntaxError") log(`BODY ${kind} ${name} ${response.status} after ${Date.now() - started}ms ${why(e)}\n    ${tail()}`); throw e; }
        };
      }
      return response;
    } catch (e) { log(`FETCH ${name} after ${Date.now() - started}ms ${why(e)}\n    ${tail()}`); throw e; }
  };
}
const v8 = require("v8"); let max = 0;
setInterval(() => { if (!/next-server/.test(process.title)) return; const h = v8.getHeapStatistics(); if (h.used_heap_size > max + 1e8) { max = h.used_heap_size; log(`server heap ${Math.round(max / 2 ** 20)} of ${Math.round(h.heap_size_limit / 2 ** 20)} rss ${Math.round(process.memoryUsage().rss / 2 ** 20)}`); } }, 500).unref();
process.on("exit", code => { if (/next/.test(process.title + process.argv[1])) log(`EXIT ${code} ${process.title}`); });
