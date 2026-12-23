// Browser build: answers the page's /api/ requests from a worker instead of a server.
{
  const worker = new Worker("worker.js", { type: "module" });
  const waiting = new Map();
  const reply = (status, text) => new Response(text, { status });
  // Same request, same key, whatever the order of its fields.
  const key = (path, body) => path + JSON.stringify(body, body && Object.keys(body).sort());
  const example = fetch("example.json").then((r) => r.json()).then((list) => new Map(list.map((a) => [key(a.path, a.body), a])), () => new Map());
  let count = 0, failed = false, note = null;

  const network = window.fetch.bind(window);
  window.fetch = async (url, options = {}) => {
    if (typeof url !== "string" || !url.startsWith("/api/")) return network(url, options);
    const form = options.body instanceof FormData;
    const body = form ? null : JSON.parse(options.body || "null");
    const known = form ? null : (await example).get(key(url, body));
    if (known) return reply(known.status, known.text);
    if (failed) return reply(503, JSON.stringify({ detail: "这台设备的浏览器没能启动计算，目前只能看示例。请换电脑上的 Chrome 或 Edge 打开。" }));
    const id = ++count;
    return new Promise((done) => {
      waiting.set(id, done);
      worker.postMessage({ id, path: url, body: JSON.stringify(body), files: form ? [...options.body.values()] : null });
    });
  };
  const stop = () => {
    failed = true;
    if (note) note.textContent = "计算没能启动，目前只能看示例";
    for (const done of waiting.values()) done(reply(503, JSON.stringify({ detail: "这台设备的浏览器没能启动计算，目前只能看示例。请换电脑上的 Chrome 或 Edge 打开。" })));
    waiting.clear();
  };
  worker.onerror = stop;
  worker.onmessage = ({ data }) => {
    if (data.ready) note?.remove();
    else if (data.failed) { console.error("engine:", data.failed); stop(); }
    else { waiting.get(data.id)?.(reply(data.status, data.text)); waiting.delete(data.id); }
  };

  addEventListener("DOMContentLoaded", async () => {
    note = document.createElement("p");
    note.id = "engine"; note.className = "info"; note.style.marginLeft = "auto";
    note.textContent = "示例可以先看，计算功能正在加载…";
    document.querySelector("header").append(note);
    if (failed) stop();
    // On claude.ai a page may not print, so the report is handed over as a file.
    if (!window.claude?.use) return;
    const print = document.getElementById("print");
    print.textContent = "下载报告";
    const downloads = await window.claude.use("downloads");
    print.onclick = async () => {
      const page = document.getElementById("frame").contentDocument;
      if (page.body.dataset.overflow !== "none") { say("报告文字超出单页范围，请先精简小结或患者信息，再下载。"); return; }
      if (!downloads) { say("当前打开方式不能下载报告，请在电脑浏览器里打开这个链接。"); return; }
      try { await downloads.save({ filename: "脑电评估报告.html", data: "<!DOCTYPE html>" + page.documentElement.outerHTML }); say("报告已交给浏览器下载。打开下载的文件，按 Ctrl+P（Mac 按 ⌘P）即可打印或存成 PDF。", true); }
      catch (error) { say("报告没有下载。", true); }
    };
  });
}
