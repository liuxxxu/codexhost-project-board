const OVERSCAN_PX = 320;
export const WINDOW_THRESHOLD = 80;

// Each section keeps its full scroll height. Only its viewport rows own DOM.
export function createRowWindow(scroller, render, beforeRemove, dragSource) {
  const sections = new Map();
  const view = scroller.ownerDocument.defaultView;
  let frame = null;
  let observer;

  function update() {
    if (!sections.size || !scroller.isConnected) {
      return;
    }
    const viewport = scroller.getBoundingClientRect();
    const top = viewport.top + scroller.clientTop;
    const bottom = top + (scroller.clientHeight || 640);
    // Read every section's geometry before modifying any of the rows.
    const positions = [...sections].map(([node, section]) => [
      node, section, node.getBoundingClientRect().top,
    ]);
    for (const [node, { entries, mounted }, start] of positions) {
      if (node.hidden) {
        continue;
      }
      const min = top - start - OVERSCAN_PX;
      const max = bottom - start + OVERSCAN_PX;
      let first = 0;
      let end = entries.length;
      while (first < end) {
        const mid = Math.floor((first + end) / 2);
        if (entries[mid].end <= min) {
          first = mid + 1;
        } else {
          end = mid;
        }
      }
      const wanted = new Set();
      for (let index = first; index < entries.length && entries[index].top < max; index += 1) {
        wanted.add(index);
      }
      const active = node.getRootNode().activeElement;
      const dragged = dragSource();
      for (const [index, child] of mounted) {
        if ((active && child.contains(active)) || (dragged && child.contains(dragged))) {
          wanted.add(index);
        } else if (!wanted.has(index)) {
          beforeRemove(child);
          child.remove();
          mounted.delete(index);
        }
      }
      let before = null;
      for (const index of [...wanted].sort((a, b) => b - a)) {
        let child = mounted.get(index);
        if (!child) {
          const entry = entries[index];
          child = render(entry);
          child.classList.add("pb-window-entry");
          child.style.top = `${entry.top}px`;
          child.style.insetInlineStart = `${entry.depth * 21}px`;
          mounted.set(index, child);
          node.insertBefore(child, before);
        }
        before = child;
      }
    }
  }

  function schedule() {
    if (frame === null) {
      frame = view.requestAnimationFrame(() => {
        frame = null;
        update();
      });
    }
  }

  function clear(node) {
    for (const child of sections.get(node)?.mounted.values() || []) {
      beforeRemove(child);
      child.remove();
    }
    sections.delete(node);
    node.classList.remove("pb-window-rows");
    node.style.removeProperty("height");
  }

  return {
    update,
    clear,
    set(node, entries) {
      if (!observer && view.ResizeObserver) {
        observer = new view.ResizeObserver(schedule);
        observer.observe(scroller);
      }
      scroller.addEventListener("scroll", schedule, { passive: true });
      node.classList.add("pb-window-rows");
      node.style.height = `${entries.at(-1).end}px`;
      sections.set(node, { entries, mounted: new Map() });
    },
    dispose() {
      scroller.removeEventListener("scroll", schedule);
      observer?.disconnect();
      if (frame !== null) {
        view.cancelAnimationFrame(frame);
        frame = null;
      }
      for (const [node, section] of sections) {
        for (const child of section.mounted.values()) {
          beforeRemove(child);
          child.remove();
        }
        node.classList.remove("pb-window-rows");
        node.style.removeProperty("height");
      }
      sections.clear();
    },
  };
}
