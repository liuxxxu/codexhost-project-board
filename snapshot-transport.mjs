import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";

// The Host checks the UTF-8 JSON reply, including its RPC envelope, at 2 MiB.
const PAYLOAD_BYTES = 1800 * 1024;
const CHUNK_CODE_UNITS = 1200 * 1024;

export function encodeSnapshot(snapshot) {
  const json = JSON.stringify(snapshot);
  if (Buffer.byteLength(json) <= PAYLOAD_BYTES) {
    // The Host rejects undefined properties even when ordinary JSON would omit them.
    return { head: JSON.parse(json) };
  }
  const chunks = [];
  let offset = 0;
  while (offset < json.length) {
    let length = Math.min(CHUNK_CODE_UNITS, json.length - offset);
    let chunk = json.slice(offset, offset + length);
    // Measure the chunk as a JSON string, including escaping and multibyte text.
    while (Buffer.byteLength(JSON.stringify(chunk)) > PAYLOAD_BYTES) {
      length = Math.floor(length / 2);
      chunk = json.slice(offset, offset + length);
    }
    // Do not split a UTF-16 surrogate pair across chunks.
    if (length > 1) {
      const last = json.charCodeAt(offset + length - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        length -= 1;
        chunk = json.slice(offset, offset + length);
      }
    }
    chunks.push(chunk);
    offset += length;
  }
  return {
    head: { snapshotId: randomUUID(), chunkCount: chunks.length, chunk: chunks[0] },
    chunks,
  };
}

export function compressSnapshot(encoded) {
  const json = encoded.chunks
    ? encoded.chunks.join("")
    : JSON.stringify(encoded.head);
  // Tiny snapshots gain little from compression and can use the original reply.
  if (Buffer.byteLength(json) < 64 * 1024) {
    return { head: encoded.head };
  }
  const base64 = gzipSync(json).toString("base64");
  const chunks = [];
  for (let offset = 0; offset < base64.length; offset += PAYLOAD_BYTES) {
    chunks.push(base64.slice(offset, offset + PAYLOAD_BYTES));
  }
  return {
    head: {
      snapshotId: randomUUID(),
      encoding: "gzip-base64",
      chunkCount: chunks.length,
      chunk: chunks[0],
    },
    chunks,
  };
}
