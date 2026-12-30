export type CloudStateKey =
  | "closing"
  | "closing-data"
  | "closing-ops"
  | "scans"
  | "tde"
  | "maex"
  | "billed"
  | "romaneios"
  | "romaneio-data"
  | "romaneio-ops";
export type CloudStateRecord<T> = { value: T; version: string };
export type CloudSaveResult<T> = { value: T; version: string; reconciled: boolean };
export type HistoryArchiveRun = {
  day: string;
  cutoff: string;
  parts: number;
  counts: { entries: number; referenceEntries: number; romaneios: number; statuses: number; covers?: number; manual?: number };
};

type CloudEncoding = "gzip-base64" | "json";

const CLOUD_STATE_ENDPOINT = "/api/cloud-state";
const CLOUD_ITEMS_ENDPOINT = "/api/cloud-items";
const ITEM_STATE_KEYS = new Set<CloudStateKey>(["closing-ops", "romaneio-ops"]);
const confirmedItemStates = new Map<CloudStateKey, CloudStateRecord<unknown>>();

export function rememberConfirmedItemState<T>(key: CloudStateKey, record: CloudStateRecord<T>) {
  if (ITEM_STATE_KEYS.has(key)) confirmedItemStates.set(key, record);
}

export function getConfirmedItemState<T>(key: CloudStateKey, version: string) {
  const record = confirmedItemStates.get(key);
  return record?.version === version ? record as CloudStateRecord<T> : undefined;
}
const TRANSFER_CHUNK_SIZE = 700_000;
const CLOUD_RETRY_DELAYS = [250, 750, 1_500];

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function fetchCloud(input: RequestInfo | URL, init?: RequestInit, readTimeout = 12_000) {
  let lastError: unknown;
  for (let attempt = 0; attempt <= CLOUD_RETRY_DELAYS.length; attempt++) {
    try {
      const method = init?.method || "GET";
      const timedRead = method === "GET" || method === "HEAD";
      const response = await fetch(input, timedRead && !init?.signal
        ? { ...init, signal: AbortSignal.timeout(readTimeout) }
        : init);
      if (response.status < 500 && response.status !== 429) return response;
      lastError = new Error(`Falha temporária do banco (${response.status}).`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < CLOUD_RETRY_DELAYS.length)
      await wait(CLOUD_RETRY_DELAYS[attempt]);
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("O banco não respondeu após novas tentativas.");
}

let codecWorker: Worker | null = null;
let nextCodecRequestId = 0;
const codecRequests = new Map<number, {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}>();

function runCodecWorker<T>(request: Record<string, unknown>): Promise<T> | null {
  if (typeof Worker === "undefined") return null;
  try {
    if (!codecWorker) {
      codecWorker = new Worker(new URL("./cloud-codec.worker.ts", import.meta.url), { type: "module" });
      codecWorker.onmessage = ({ data }: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
        const pending = codecRequests.get(data.id);
        if (!pending) return;
        codecRequests.delete(data.id);
        if (data.error) pending.reject(new Error(data.error));
        else pending.resolve(data.result);
      };
      codecWorker.onerror = () => {
        codecWorker?.terminate();
        codecWorker = null;
        codecRequests.forEach(({ reject }) => reject(new Error("Falha ao processar os dados em segundo plano.")));
        codecRequests.clear();
      };
    }
    const id = ++nextCodecRequestId;
    return new Promise<T>((resolve, reject) => {
      codecRequests.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        codecWorker?.postMessage({ ...request, id });
      } catch (error) {
        codecRequests.delete(id);
        reject(error instanceof Error ? error : new Error("Falha ao enviar os dados para segundo plano."));
      }
    });
  } catch {
    codecWorker?.terminate();
    codecWorker = null;
    return null;
  }
}

export function isHostedSite() {
  if (typeof window === "undefined") return false;
  return !["localhost", "127.0.0.1", "0.0.0.0"].includes(
    window.location.hostname,
  );
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const blockSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + blockSize, bytes.length)),
    );
  }
  return btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function encodeState(value: unknown): Promise<{
  encoding: CloudEncoding;
  payload: string;
}> {
  const background = runCodecWorker<{ encoding: CloudEncoding; payload: string }>({ action: "encode", value });
  if (background) {
    try { return await background; } catch { /* Compatibilidade: usa a linha principal. */ }
  }
  const json = JSON.stringify(value);
  if (typeof CompressionStream === "undefined")
    return { encoding: "json", payload: json };

  const compressed = await new Response(
    new Blob([json]).stream().pipeThrough(new CompressionStream("gzip")),
  ).arrayBuffer();
  return {
    encoding: "gzip-base64",
    payload: bytesToBase64(new Uint8Array(compressed)),
  };
}

async function decodeState<T>(encoding: CloudEncoding, payload: string) {
  const background = runCodecWorker<T>({ action: "decode", encoding, payload });
  if (background) {
    try { return await background; } catch { /* Compatibilidade: usa a linha principal. */ }
  }
  let json = payload;
  if (encoding === "gzip-base64") {
    if (typeof DecompressionStream === "undefined")
      throw new Error("Este navegador não consegue abrir o backup compactado.");
    json = await new Response(
      new Blob([base64ToBytes(payload)])
        .stream()
        .pipeThrough(new DecompressionStream("gzip")),
    ).text();
  }
  return JSON.parse(json) as T;
}

function cloudError(response: Response) {
  if (response.status === 401)
    return new CloudSessionExpiredError("Entre no site para acessar os dados salvos no banco.");
  return new Error("O banco não respondeu. Tente novamente antes de continuar.");
}

export async function listHistoryArchives() {
  const response = await fetchCloud("/api/retention?history=1", { cache: "no-store" });
  if (!response.ok) throw cloudError(response);
  return (await response.json() as { runs: HistoryArchiveRun[] }).runs;
}

export async function readHistoryArchive(run: HistoryArchiveRun) {
  const read = async (index: number, collection?: string) => {
    const query = new URLSearchParams({ history: "1", day: run.day, index: String(index) });
    if (collection) query.set("collection", collection);
    const response = await fetchCloud(`/api/retention?${query}`, { cache: "no-store" });
    if (!response.ok) throw cloudError(response);
    return response;
  };
  const parts: string[] = [];
  for (let start = 0; start < run.parts; start += 4)
    parts.push(...await Promise.all(Array.from({ length: Math.min(4, run.parts - start) }, async (_, index) =>
      (await read(start + index)).text(),
    )));
  const data = await decodeState<Record<string, unknown>>("gzip-base64", parts.join(""));
  const documentStatuses: unknown[] = [];
  for (let index = 0; index < Math.ceil(run.counts.statuses / 500); index++) {
    const batch = await (await read(index, "statuses")).json() as unknown[];
    documentStatuses.push(...batch);
  }
  if (documentStatuses.length !== run.counts.statuses) throw new Error("O arquivo histórico está incompleto.");
  const readDocuments = async (collection: string, count: number) => {
    const documents: unknown[] = [];
    for (let index = 0; index < Math.ceil(count / 20); index++) {
      const batch = await (await read(index, collection)).json() as unknown[];
      documents.push(...batch);
    }
    if (documents.length !== count) throw new Error("O arquivo histórico está incompleto.");
    return documents;
  };
  const [covers, manualRomaneios] = await Promise.all([
    readDocuments("covers", run.counts.covers || 0),
    readDocuments("manual", run.counts.manual || 0),
  ]);
  return { product: "Arquivo histórico Fechamentos GMOBS", version: 1, archivedOn: run.day, cutoff: run.cutoff, ...data, documentStatuses, covers, manualRomaneios };
}

export class CloudSessionExpiredError extends Error {}

export async function loadCloudStateRecord<T>(stateKey: CloudStateKey, retryOnVersionChange = true) {
  if (ITEM_STATE_KEYS.has(stateKey)) {
    const response = await fetchCloud(
      `${CLOUD_ITEMS_ENDPOINT}?key=${encodeURIComponent(stateKey)}`,
      { cache: "no-store" },
      30_000,
    );
    if (response.status === 409 && retryOnVersionChange)
      return loadCloudStateRecord<T>(stateKey, false);
    if (response.status === 204) return undefined;
    if (!response.ok) throw cloudError(response);
    const record = await response.json() as CloudStateRecord<T>;
    confirmedItemStates.set(stateKey, record);
    return record;
  }
  const head = await fetchCloud(
    `${CLOUD_STATE_ENDPOINT}?key=${encodeURIComponent(stateKey)}`,
    { method: "HEAD", cache: "no-store" },
  );
  if (head.status === 204) return undefined;
  if (!head.ok) throw cloudError(head);
  const encoding = head.headers.get("x-gmobs-encoding") as CloudEncoding;
  if (encoding !== "gzip-base64" && encoding !== "json")
    throw new Error("O banco retornou um formato de dados desconhecido.");
  const version = head.headers.get("x-gmobs-version") || "";
  const count = Number(head.headers.get("x-gmobs-chunks"));
  if (!version || !Number.isInteger(count) || count < 1 || count > 100)
    throw new Error("O banco retornou um tamanho inválido.");
  const chunks: string[] = [];
  for (let start = 0; start < count; start += 4) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(4, count - start) }, async (_, offset) => {
        const response = await fetchCloud(
          `${CLOUD_STATE_ENDPOINT}?key=${encodeURIComponent(stateKey)}&index=${start + offset}&version=${encodeURIComponent(version)}`,
          { cache: "no-store" },
        );
        if (response.status === 409 || response.status === 204)
          throw new CloudStateConflictError("Os dados mudaram durante a leitura.");
        if (!response.ok) throw cloudError(response);
        return response.text();
      }),
    ).catch((error) => {
      if (error instanceof CloudStateConflictError && retryOnVersionChange) return null;
      throw error;
    });
    if (!batch) return loadCloudStateRecord<T>(stateKey, false);
    chunks.push(...batch);
  }
  return {
    value: await decodeState<T>(encoding, chunks.join("")),
    version,
  } satisfies CloudStateRecord<T>;
}

export async function loadCloudState<T>(stateKey: CloudStateKey) {
  return (await loadCloudStateRecord<T>(stateKey))?.value;
}

export async function getCloudStateVersion(stateKey: CloudStateKey) {
  if (ITEM_STATE_KEYS.has(stateKey)) {
    const response = await fetchCloud(
      `${CLOUD_ITEMS_ENDPOINT}?key=${encodeURIComponent(stateKey)}`,
      { method: "HEAD", cache: "no-store" },
    );
    if (response.status === 204) return undefined;
    if (!response.ok) throw cloudError(response);
    return response.headers.get("x-gmobs-version") || "";
  }
  const response = await fetchCloud(
    `${CLOUD_STATE_ENDPOINT}?key=${encodeURIComponent(stateKey)}`,
    { method: "HEAD", cache: "no-store" },
  );
  if (response.status === 204) return undefined;
  if (!response.ok) throw cloudError(response);
  return response.headers.get("x-gmobs-version") || "";
}

export class CloudStateConflictError extends Error {}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right))
    return Array.isArray(left) && Array.isArray(right) &&
      left.length === right.length && left.every((value, index) => sameValue(value, right[index]));
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
  return leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => Object.hasOwn(rightRecord, key) && sameValue(leftRecord[key], rightRecord[key]));
}

export function mergeConcurrentValue(base: unknown, local: unknown, remote: unknown): unknown {
  if (sameValue(local, base)) return remote;
  if (sameValue(remote, base)) return local;
  if (Array.isArray(base) && Array.isArray(local) && Array.isArray(remote)) {
    const identity = (item: unknown) => {
      if (!item || typeof item !== "object") return "";
      const record = item as Record<string, unknown>;
      return String(record.id || record.key || "");
    };
    if ([...base, ...local, ...remote].every((item) => identity(item))) {
      const baseMap = new Map(base.map((item) => [identity(item), item]));
      const localMap = new Map(local.map((item) => [identity(item), item]));
      const remoteMap = new Map(remote.map((item) => [identity(item), item]));
      const merged: unknown[] = [];
      for (const key of new Set([...baseMap.keys(), ...remoteMap.keys(), ...localMap.keys()])) {
        const baseItem = baseMap.get(key);
        const localItem = localMap.get(key);
        const remoteItem = remoteMap.get(key);
        if (baseItem !== undefined && localItem === undefined) {
          if (remoteItem !== undefined && !sameValue(remoteItem, baseItem)) merged.push(remoteItem);
          continue;
        }
        if (localItem === undefined) { if (remoteItem !== undefined) merged.push(remoteItem); continue; }
        if (remoteItem === undefined) {
          if (baseItem === undefined || !sameValue(localItem, baseItem)) merged.push(localItem);
          continue;
        }
        merged.push(mergeConcurrentValue(baseItem, localItem, remoteItem));
      }
      return merged;
    }
    return [...new Set([...remote, ...local].map((item) => JSON.stringify(item)))].map((item) => JSON.parse(item));
  }
  if (base && local && remote && typeof base === "object" && typeof local === "object" && typeof remote === "object") {
    const baseRecord = base as Record<string, unknown>;
    const localRecord = local as Record<string, unknown>;
    const remoteRecord = remote as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(baseRecord), ...Object.keys(remoteRecord), ...Object.keys(localRecord)])) {
      if (key in baseRecord && !(key in localRecord)) {
        if (key in remoteRecord && !sameValue(remoteRecord[key], baseRecord[key])) result[key] = remoteRecord[key];
        continue;
      }
      if (!(key in localRecord)) { if (key in remoteRecord) result[key] = remoteRecord[key]; continue; }
      if (!(key in remoteRecord)) {
        if (!(key in baseRecord) || !sameValue(localRecord[key], baseRecord[key])) result[key] = localRecord[key];
        continue;
      }
      result[key] = mergeConcurrentValue(baseRecord[key], localRecord[key], remoteRecord[key]);
    }
    return result;
  }
  return local;
}

export async function getCloudStateVersions(): Promise<Partial<Record<CloudStateKey, string>>> {
  const [legacyResponse, itemResponse] = await Promise.all([
    fetchCloud(`${CLOUD_STATE_ENDPOINT}?versions=1`, { cache: "no-store" }),
    fetchCloud(`${CLOUD_ITEMS_ENDPOINT}?versions=1`, { cache: "no-store" }),
  ]);
  if (!legacyResponse.ok) throw cloudError(legacyResponse);
  if (!itemResponse.ok) throw cloudError(itemResponse);
  return { ...(await legacyResponse.json()), ...(await itemResponse.json()) };
}

type ItemChange = { collection: string; itemKey: string; position?: number; value?: unknown; deleted?: boolean; move?: boolean; edge?: "first" | "last"; keepPosition?: boolean };
const edgeCollections = new Set(["covers", "retainedHistory"]);
const itemShapes: Record<string, Record<string, "array" | "map" | "string-array">> = {
  "closing-ops": {
    covers: "array", coverGenerators: "string-array", closingAdditionals: "array",
    billingInvoices: "array", pickupRecords: "array", dedicatedRecords: "array",
    financialEntries: "array", financialAccountNames: "string-array",
  },
  "romaneio-ops": {
    documentStatuses: "map", routeLabels: "map", groupNotes: "map",
    manualFreights: "map", pickupQuantities: "map", driverDiscountPlans: "map",
    retainedHistory: "array", manualRomaneios: "array",
  },
};

function itemIdentity(value: unknown, index: number) {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  return String(record?.id || record?.key || `fallback:${index}:${JSON.stringify(value)}`);
}

function flattenItemState(stateKey: CloudStateKey, value: unknown) {
  const flat = new Map<string, { collection: string; itemKey: string; position: number; value: unknown }>();
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  for (const [collection, kind] of Object.entries(itemShapes[stateKey] || {})) {
    const current = source[collection];
    if (kind === "map") {
      for (const [itemKey, itemValue] of Object.entries(
        current && typeof current === "object" && !Array.isArray(current) ? current : {},
      )) flat.set(`${collection}\u0000${itemKey}`, { collection, itemKey, position: 0, value: itemValue });
    } else {
      const list = Array.isArray(current) ? current : [];
      list.forEach((itemValue, index) => {
        const itemKey = kind === "string-array" ? `${String(itemValue)}\u0000${index}` : itemIdentity(itemValue, index);
        flat.set(`${collection}\u0000${itemKey}`, { collection, itemKey, position: index, value: itemValue });
      });
    }
  }
  return flat;
}

export function itemChanges(stateKey: CloudStateKey, base: unknown, value: unknown): ItemChange[] {
  const changes: ItemChange[] = [];
  const reindex = new Set<string>();
  const previousState = { ...base as Record<string, unknown> };
  const nextState = { ...value as Record<string, unknown> };
  for (const [collection, kind] of Object.entries(itemShapes[stateKey] || {})) {
    const previous = previousState[collection];
    const next = nextState[collection];
    if (previous !== next) {
      if (kind !== "array" || !edgeCollections.has(collection) ||
          !Array.isArray(previous) || !Array.isArray(next)) continue;
      if ([...previous, ...next].some((item) => !item || typeof item !== "object" ||
          !((item as Record<string, unknown>).id || (item as Record<string, unknown>).key))) {
        reindex.add(collection);
        continue;
      }
      const added = next.length - previous.length;
      const idsUnchanged = added === 0 && previous.every((item, index) => itemIdentity(item, index) === itemIdentity(next[index], index));
      if (idsUnchanged) {
        next.forEach((item, index) => {
          if (!sameValue(previous[index], item)) changes.push({
            collection, itemKey: itemIdentity(item, index), value: item, keepPosition: true,
          });
        });
        delete previousState[collection];
        delete nextState[collection];
        continue;
      }
      const edge = added > 0 && previous.every((item, index) => sameValue(item, next[index + added])) ? "first"
        : added > 0 && previous.every((item, index) => sameValue(item, next[index])) ? "last" : undefined;
      if (!edge) { reindex.add(collection); continue; }
      const occupied = new Set(previous.map(itemIdentity));
      const additions = (edge === "first" ? next.slice(0, added) : next.slice(previous.length)).map((item, index): ItemChange => ({
        collection, itemKey: itemIdentity(item, edge === "first" ? index : previous.length + index),
        position: edge === "first" ? index - added : index + 1, value: item, edge,
      }));
      if (additions.some(({ itemKey }) => occupied.has(itemKey)) ||
          new Set(additions.map(({ itemKey }) => itemKey)).size !== added) { reindex.add(collection); continue; }
      changes.push(...additions);
    }
    delete previousState[collection];
    delete nextState[collection];
  }
  const before = flattenItemState(stateKey, previousState);
  const after = flattenItemState(stateKey, nextState);
  for (const [key, item] of after) {
    const previous = before.get(key);
    if (!previous || !sameValue(previous.value, item.value))
      changes.push({ collection: item.collection, itemKey: item.itemKey, position: item.position, value: item.value });
    else if (previous.position !== item.position || reindex.has(item.collection))
      changes.push({ collection: item.collection, itemKey: item.itemKey, position: item.position, move: true });
  }
  for (const [key, item] of before)
    if (!after.has(key)) changes.push({ collection: item.collection, itemKey: item.itemKey, deleted: true });
  return changes;
}

async function saveItemState(
  stateKey: CloudStateKey, value: unknown, expectedVersion: string, baseValue: unknown,
) {
  const version = crypto.randomUUID();
  const changes = itemChanges(stateKey, baseValue, value);
  if (!changes.length) {
    if (await getCloudStateVersion(stateKey) !== expectedVersion)
      throw new CloudStateConflictError("Outra pessoa alterou os dados durante a gravação.");
    return expectedVersion;
  }
  const { encoding, payload } = await encodeState({ expectedVersion, version, changes });
  const response = await fetchCloud(`${CLOUD_ITEMS_ENDPOINT}?key=${encodeURIComponent(stateKey)}`, {
    method: "PATCH",
    headers: { "content-type": "text/plain;charset=UTF-8", "x-gmobs-encoding": encoding },
    body: payload,
  });
  if (response.status === 409) {
    if (await getCloudStateVersion(stateKey).catch(() => "") === version) return version;
    throw new CloudStateConflictError("Outra pessoa alterou os dados durante a gravação.");
  }
  if (response.status === 413)
    throw new Error("O lote excedeu o limite de envio. As alterações continuam pendentes.");
  if (!response.ok) throw cloudError(response);
  return version;
}

export async function saveCloudState(
  stateKey: CloudStateKey,
  value: unknown,
  expectedVersion: string,
) {
  const { encoding, payload } = await encodeState(value);
  const uploadId = crypto.randomUUID();
  const units = encoding === "json" ? Array.from(payload) : payload;
  const chunks: string[] = [];
  for (let offset = 0; offset < units.length; offset += TRANSFER_CHUNK_SIZE)
    chunks.push(encoding === "json"
      ? (units as string[]).slice(offset, offset + TRANSFER_CHUNK_SIZE).join("")
      : (units as string).slice(offset, offset + TRANSFER_CHUNK_SIZE));
  if (!chunks.length) chunks.push("");
  if (chunks.length > 100)
    throw new Error("O conjunto de dados excede o limite de transferência; não foi salvo.");
  for (let start = 0; start < chunks.length; start += 2) {
    await Promise.all(
      chunks.slice(start, start + 2).map(async (chunk, offset) => {
        const response = await fetchCloud(
          `${CLOUD_STATE_ENDPOINT}?key=${encodeURIComponent(stateKey)}&upload=${uploadId}&index=${start + offset}`,
          { method: "POST", headers: { "content-type": "text/plain;charset=UTF-8", "x-gmobs-encoding": encoding }, body: chunk },
        );
        if (!response.ok) throw cloudError(response);
      }),
    );
  }
  const response = await fetchCloud(`${CLOUD_STATE_ENDPOINT}?key=${encodeURIComponent(stateKey)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ uploadId, chunkCount: chunks.length, encoding, expectedVersion }),
  });
  if (response.status === 409) {
    const currentVersion = await getCloudStateVersion(stateKey).catch(() => "");
    if (currentVersion === uploadId) return uploadId;
    throw new CloudStateConflictError("Outra pessoa alterou os dados durante a gravação.");
  }
  if (!response.ok) throw cloudError(response);
  const result = (await response.json()) as { updatedAt?: string };
  return result.updatedAt || "";
}

export async function saveCloudStateReconciled<T>(
  stateKey: CloudStateKey,
  value: T,
  expectedVersion: string,
  baseValue: T | undefined,
): Promise<CloudSaveResult<T>> {
  let localValue = value;
  const itemState = ITEM_STATE_KEYS.has(stateKey);
  const confirmed = confirmedItemStates.get(stateKey);
  let base = itemState && confirmed?.version === expectedVersion ? confirmed.value as T : baseValue;
  if (itemState && base === undefined) {
    const remote = await loadCloudStateRecord<T>(stateKey);
    if (!remote || remote.version !== expectedVersion)
      throw new CloudStateConflictError("Não foi possível confirmar a versão de origem. A alteração continua pendente.");
    base = remote.value;
  }
  let version = expectedVersion;
  let reconciled = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const savedVersion = itemState
        ? await saveItemState(stateKey, localValue, version, base)
        : await saveCloudState(stateKey, localValue, version);
      if (itemState) confirmedItemStates.set(stateKey, { value: localValue, version: savedVersion });
      return {
        value: localValue,
        version: savedVersion,
        reconciled,
      };
    } catch (error) {
      if (!(error instanceof CloudStateConflictError) || attempt === 3) throw error;
      if (base === undefined)
        throw new CloudStateConflictError("Não foi possível confirmar a versão de origem. A alteração continua pendente.");
      const remote = await loadCloudStateRecord<T>(stateKey);
      if (!remote) throw error;
      localValue = mergeConcurrentValue(base, localValue, remote.value) as T;
      base = remote.value;
      version = remote.version;
      reconciled = true;
    }
  }
  throw new Error("Não foi possível reconciliar as alterações simultâneas.");
}
