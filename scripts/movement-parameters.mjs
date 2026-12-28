// The movement parameter table (src/movement-parameters.js).
//   node scripts/movement-parameters.mjs --write   regenerate the table in DEVELOPMENT.md
//   EVIDENCE_DIR=<dir> node scripts/movement-parameters.mjs   write parameters.json (machine-readable copy)
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parameterMarkdown, parameterRows } from "../src/movement-parameters.js";

const START = "<!-- movement-parameters:start -->", END = "<!-- movement-parameters:end -->";
const doc = new URL("../DEVELOPMENT.md", import.meta.url);

if (process.argv.includes("--write")) {
  const text = await readFile(doc, "utf8");
  const a = text.indexOf(START), b = text.indexOf(END);
  if (a < 0 || b < a) throw new Error("DEVELOPMENT.md has no movement-parameters markers");
  await writeFile(doc, `${text.slice(0, a + START.length)}\n${parameterMarkdown()}\n${text.slice(b)}`);
  console.log("DEVELOPMENT.md movement parameter table updated");
}
if (process.env.EVIDENCE_DIR) {
  const dir = resolve(process.env.EVIDENCE_DIR);
  await mkdir(dir, { recursive: true });
  const rows = parameterRows();
  const kinds = rows.reduce((n, r) => ({ ...n, [r.kind]: (n[r.kind] ?? 0) + 1 }), {});
  await writeFile(resolve(dir, "parameters.json"), JSON.stringify({ count: rows.length, kinds, rows }, null, 2));
  console.log(`parameters.json: ${rows.length} rows ${JSON.stringify(kinds)}`);
}
