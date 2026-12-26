// search-worker.js を呼び出す窓口。1 つの searcher では、検索は同時に 1 件だけ動く。
const TIMEOUT = 8000; // 1 つの文書の照合にこれ以上かかったら、終わらない正規表現とみなす

export class Cancelled extends Error {}

export function createSearcher() {
  let worker = null;
  let running = null;

  function stop(error) {
    const { reject, timer } = running;
    clearTimeout(timer);
    running = null;
    worker.terminate();
    worker = null;
    reject(error);
  }
  function start() {
    worker = new Worker("/static/search-worker.js", { type: "module" });
    worker.onerror = () => { if (running) stop(new Error("検索を始められませんでした")); };
    worker.onmessage = ({ data }) => {
      clearTimeout(running.timer);
      if (data.type === "matching") {
        const place = data.path ? `（${data.path}）` : "";
        running.timer = setTimeout(() => stop(new Error(`正規表現の処理が終わらないため中止しました${place}`)), TIMEOUT);
      } else if (data.type === "done" || data.type === "error") {
        const { resolve, reject } = running;
        running = null;
        if (data.type === "done") resolve(data.result); else reject(new Error(data.message));
      } else if (data.type !== "waiting") running.onEvent(data);
    };
  }
  return {
    busy: () => Boolean(running),
    cancel() { if (running) stop(new Cancelled()); },
    /** job は search-worker.js の jobs の名前。途中経過は onEvent({ type, … }) で届く */
    run(job, data, onEvent = () => {}) {
      if (running) stop(new Cancelled());
      if (!worker) start();
      return new Promise((resolve, reject) => {
        running = { resolve, reject, onEvent, timer: null };
        worker.postMessage({ job, ...data });
      });
    },
  };
}
