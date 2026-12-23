// Runs the workbench's own Python in this browser. Nothing is sent anywhere.
import { loadPyodide } from "./py/pyodide.mjs";

const SITE = "/lib/python3.14/site-packages";
const at = (name) => new URL(name, import.meta.url).href;
const get = async (name) => {
  const answer = await fetch(at(name));
  if (!answer.ok) throw Error(`${name}: ${answer.status}`);
  return answer;
};
let info, python;
const loaded = new Map();

function put(path, data) {
  python.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
  python.FS.writeFile(path, data);
}
// Each group is fetched once: "core" at the start, a file reader when it is first needed.
function group(name) {
  if (!loaded.has(name)) loaded.set(name, (async () => {
    const { texts, modules } = info.groups[name];
    await Promise.all([
      ...texts.map(async (file) => {
        for (const [path, text] of Object.entries(await (await get(`py/${file}`)).json())) put(`${SITE}/${path}`, text);
      }),
      ...Object.entries(modules).map(async ([path, file]) => put(`${SITE}/${path}`, new Uint8Array(await (await get(`py/${file}`)).arrayBuffer()))),
    ]);
    python.runPython("import importlib; importlib.invalidate_caches()");
  })());
  return loaded.get(name);
}

// Python wants its standard library as one zip, so it is put together here, uncompressed.
function zip(files) {
  const table = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n; });
  const crc = (bytes) => { let c = ~0; for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const parts = [], index = [], encoder = new TextEncoder();
  let offset = 0;
  const record = (size, fields) => { const view = new DataView(new ArrayBuffer(size)); for (const [place, width, value] of fields) width === 2 ? view.setUint16(place, value, true) : view.setUint32(place, value, true); return new Uint8Array(view.buffer); };
  for (const [path, text] of Object.entries(files)) {
    const name = encoder.encode(path), data = encoder.encode(text), sum = crc(data);
    const shared = (o) => [[o, 2, 20], [o + 8, 2, 33], [o + 10, 4, sum], [o + 14, 4, data.length], [o + 18, 4, data.length], [o + 22, 2, name.length]];
    parts.push(record(30, [[0, 4, 0x04034b50], ...shared(4)]), name, data);
    index.push(record(46, [[0, 4, 0x02014b50], [4, 2, 20], ...shared(6), [42, 4, offset]]), name);
    offset += 30 + name.length + data.length;
  }
  const size = index.reduce((sum, part) => sum + part.length, 0), count = index.length / 2;
  return new Blob([...parts, ...index, record(22, [[0, 4, 0x06054b50], [8, 2, count], [10, 2, count], [12, 4, size], [16, 4, offset]])]);
}

const engine = (async () => {
  info = await (await get("engine.json")).json();
  const library = URL.createObjectURL(zip(await (await get("py/stdlib.json")).json()));
  python = await loadPyodide({ indexURL: at("py/"), stdLibURL: library });
  URL.revokeObjectURL(library);
  await group("core");
  for (const [path, text] of Object.entries(info.data)) put(`${SITE}/${path}`, Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  for (const [path, text] of Object.entries(info.sources)) put(`/app/${path}`, text);
  python.runPython(`
import sys
sys.path.insert(0, "/app")
from eegflow_doc.workbench.web.api import WebApi
api = WebApi()
`);
  return python;
})();
engine.then(() => postMessage({ ready: true }), (error) => postMessage({ failed: String(error?.message ?? error) }));

let turn = Promise.resolve();
let uploads = 0;

async function answer({ id, path, body, files }) {
  let folder = null;
  try {
    await engine;
    if (files) {
      if (files.some((file) => /\.set$/i.test(file.name))) await group("set");
      if (files.some((file) => /\.zip$/i.test(file.name))) await group("mff");
      folder = `/tmp/upload-${++uploads}`;
      python.FS.mkdirTree(folder);
      for (const file of files) {
        const name = file.name.split(/[\\/]/).pop();
        python.FS.writeFile(`${folder}/${name}`, new Uint8Array(await file.arrayBuffer()), { canOwn: true });
      }
    }
    const api = python.globals.get("api");
    const result = api.handle(path, body, folder);
    const [status, text] = result.toJs();
    result.destroy();
    api.destroy();
    postMessage({ id, status, text });
  } catch (error) {
    // The message of a Python error can quote file content, so it is not passed on.
    postMessage({ id, status: 500, text: JSON.stringify({ detail: "浏览器里没有算完，可能是文件太大。请改用安装在电脑上的版本。" }) });
  } finally {
    if (folder) {
      for (const name of python.FS.readdir(folder)) if (name !== "." && name !== "..") python.FS.unlink(`${folder}/${name}`);
      python.FS.rmdir(folder);
    }
  }
}
onmessage = ({ data }) => { turn = turn.then(() => answer(data)); };
