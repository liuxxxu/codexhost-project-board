export function snapshotRequestParams() {
  return typeof DecompressionStream === "function" ? { encoding: "gzip" } : undefined;
}

export async function readBoardSnapshot(backend, response, isCurrent = () => true) {
  // A concurrent refresh can replace a generation while a slow client is reading it.
  for (let attempt = 0; attempt < 3 && isCurrent(); attempt += 1) {
    if (!response?.snapshotId) {
      return response;
    }
    const { snapshotId, chunkCount, chunk } = response;
    const chunks = [chunk];
    for (let index = 1; index < chunkCount && isCurrent(); index += 1) {
      const next = await backend.invoke("board.snapshotChunk", { snapshotId, index });
      if (next === null) {
        break;
      }
      if (typeof next !== "string") {
        throw new Error("Invalid board snapshot chunk");
      }
      chunks.push(next);
    }
    if (!isCurrent()) {
      return null;
    }
    if (chunks.length === chunkCount) {
      let snapshot;
      if (response.encoding === "gzip-base64") {
        const bytes = Uint8Array.from(atob(chunks.join("")), (character) => character.charCodeAt(0));
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
        snapshot = await new Response(stream).json();
      } else {
        snapshot = JSON.parse(chunks.join(""));
      }
      if (!isCurrent()) {
        return null;
      }
      if (!Array.isArray(snapshot?.sessions)) {
        throw new Error("Invalid board snapshot");
      }
      return snapshot;
    }
    if (attempt < 2) {
      response = await backend.invoke("board.cachedSnapshot", snapshotRequestParams());
      if (response === null) {
        break;
      }
    }
  }
  if (isCurrent()) {
    throw new Error("Board snapshot expired while loading");
  }
  return null;
}
