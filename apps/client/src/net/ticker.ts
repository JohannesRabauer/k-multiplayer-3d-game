/**
 * Calls back at a steady pace, also while the page is in the background.
 * Browsers slow ordinary timers of hidden pages down to one call a second,
 * which would freeze the match for every guest as soon as the host looks at
 * another tab. Timers in a worker keep their pace.
 */
export function startTicker(
  intervalMs: number,
  onTick: () => void
): () => void {
  try {
    const url = URL.createObjectURL(
      new Blob([`setInterval(() => postMessage(0), ${String(intervalMs)})`], {
        type: "text/javascript"
      })
    );
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = onTick;
    return () => {
      worker.terminate();
    };
  } catch {
    const timer = window.setInterval(onTick, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }
}
