import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { JSONParser } from "@streamparser/json";

type ArchiveRow = Record<string, unknown>;
type Collection = "entries" | "referenceEntries";

function compressedJson() {
  const gzip = createGzip();
  const chunks: Buffer[] = [];
  const result = pipeline(gzip, async (source) => {
    for await (const chunk of source) chunks.push(chunk);
    return Buffer.concat(chunks).toString("base64");
  });
  // Errors can arrive before the parser finishes writing.
  void result.catch(() => {});
  return { gzip, result };
}

export async function partitionClosingSnapshot(
  parts: AsyncIterable<string>,
  encoded: boolean,
  isHistorical: (row: ArchiveRow) => boolean,
  archivedRomaneios: ArchiveRow[],
  preview: boolean,
) {
  const counts = { entries: 0, referenceEntries: 0 };
  const rowCounts = { entries: 0, referenceEntries: 0 };
  const collections = new Set<Collection>();
  const active = preview ? undefined : compressedJson();
  const historical = preview ? undefined : compressedJson();
  const parser = new JSONParser({ paths: ["$.*", "$.entries.*", "$.referenceEntries.*"] });
  const source = Readable.from((async function* () {
    for await (const part of parts) yield Buffer.from(part, encoded ? "base64" : "utf8");
  })());
  const input = encoded ? source.pipe(createGunzip()) : source;
  if (input !== source) source.on("error", (error) => input.destroy(error));
  let current: Collection | undefined;
  let firstActive = true;
  let firstHistorical = true;

  function openCollection(key: Collection) {
    if (current === key) return;
    if (current || collections.has(key)) throw new Error("Coleção histórica inválida.");
    active?.gzip.write(`${firstActive ? "" : ","}${JSON.stringify(key)}:[`);
    historical?.gzip.write(`${firstHistorical ? "" : ","}${JSON.stringify(key)}:[`);
    firstActive = false;
    firstHistorical = false;
    current = key;
  }

  parser.onValue = ({ value, key, parent, stack }) => {
    if (stack.length === 2 && typeof key === "number" && Array.isArray(parent)) {
      const collection = stack[1].key;
      if (collection !== "entries" && collection !== "referenceEntries") return;
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Registro histórico inválido.");
      openCollection(collection);
      const archived = isHistorical(value);
      const count = archived ? counts[collection]++ : rowCounts[collection]++;
      const target = archived ? historical : active;
      if (target) target.gzip.write(`${count ? "," : ""}${JSON.stringify(value)}`);
      // Keep the collection boundaries and metadata, while releasing each parsed row.
      delete parent[key];
      return;
    }
    if (stack.length !== 1 || typeof key !== "string") return;
    if (key === "entries" || key === "referenceEntries") {
      if (!Array.isArray(value)) throw new Error("Coleção histórica inválida.");
      openCollection(key);
      active?.gzip.write("]");
      historical?.gzip.write("]");
      collections.add(key);
      current = undefined;
      return;
    }
    active?.gzip.write(`${firstActive ? "" : ","}${JSON.stringify(key)}:${JSON.stringify(value)}`);
    firstActive = false;
  };

  try {
    active?.gzip.write("{");
    historical?.gzip.write("{");
    for await (const chunk of input) {
      parser.write(chunk);
      for (const target of [active, historical]) {
        if (target?.gzip.writableNeedDrain) await once(target.gzip, "drain");
      }
    }
    if (!parser.isEnded) parser.end();
    if (collections.size !== 2) throw new Error("Coleções de fechamento ausentes.");
    active?.gzip.end("}");
    if (historical) {
      historical.gzip.write(',"romaneios":[');
      for (const [index, row] of archivedRomaneios.entries()) {
        if (!historical.gzip.write(`${index ? "," : ""}${JSON.stringify(row)}`)) await once(historical.gzip, "drain");
      }
      historical.gzip.end("]}");
    }
    return { counts, active: await active?.result, historical: await historical?.result };
  } catch (error) {
    active?.gzip.destroy();
    historical?.gzip.destroy();
    throw error;
  } finally {
    input.destroy();
    source.destroy();
  }
}
