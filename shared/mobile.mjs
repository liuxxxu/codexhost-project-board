export function isMobileDevice(win = globalThis.window) {
  if (win?.__CODEXHOST_DESKTOP_SHELL__ === true) {
    return false;
  }
  const navigator = win?.navigator;
  const userAgent = navigator?.userAgent || "";
  return Boolean(
    win?.__codexhostAndroidHostSwitcher ||
    /Android|iPhone|iPad|iPod/iu.test(userAgent) ||
    (/Macintosh/iu.test(userAgent) && (navigator?.maxTouchPoints || 0) > 1),
  );
}

export async function watchMobileEnabled(storage, signal, apply) {
  if (signal.aborted) {
    return () => {};
  }
  let revision = 0;
  let stopped = false;
  let retryTimer = 0;
  let retryResolve = null;
  let stop = () => {};
  try {
    stop = storage.onChange((values) => {
      revision += 1;
      if (!signal.aborted) {
        apply(values?.mobileEnabled === true, false);
      }
    });
  } catch {
    return () => {};
  }
  const cleanup = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = 0;
    }
    if (retryResolve) {
      const resolve = retryResolve;
      retryResolve = null;
      resolve();
    }
    signal.removeEventListener("abort", cleanup);
    try {
      stop();
    } catch {
      // The host may already have torn down its storage listeners.
    }
  };
  signal.addEventListener("abort", cleanup, { once: true });
  if (signal.aborted) {
    cleanup();
    return cleanup;
  }
  const wait = (ms) =>
    new Promise((resolve) => {
      retryResolve = resolve;
      retryTimer = setTimeout(() => {
        retryTimer = 0;
        retryResolve = null;
        resolve();
      }, ms);
    });
  const observed = revision;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let values = null;
    try {
      values = await storage.get();
    } catch {
      values = null;
    }
    if (signal.aborted || stopped || revision !== observed) {
      return cleanup;
    }
    if (values && typeof values === "object") {
      apply(values.mobileEnabled === true, false);
      return cleanup;
    }
    if (attempt < 2) {
      await wait(150 * (attempt + 1));
      if (signal.aborted || stopped || revision !== observed) {
        return cleanup;
      }
    }
  }
  if (!signal.aborted && !stopped) {
    apply(false, true);
  }
  return cleanup;
}
