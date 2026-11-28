import { unzipSync } from 'fflate';

let files = null;

function post(id, payload, transfer = []) {
  self.postMessage({ id, ...payload }, transfer);
}

self.onmessage = async (event) => {
  const message = event.data || {};
  const id = message.id;
  try {
    if (message.cmd === 'open') {
      const bytes = new Uint8Array(message.buffer);
      files = unzipSync(bytes);
      const names = Object.keys(files).filter((name) => !name.endsWith('/'));
      const osjName = names.find((name) => name.toLowerCase().endsWith('.osj'));
      if (!osjName) throw new Error('No .osj service description found in this OpenLP service file.');
      const osj = files[osjName];
      post(id, { type: 'opened', names, osj }, [osj.buffer]);
      return;
    }
    if (message.cmd === 'get') {
      if (!files) throw new Error('Import archive is not open.');
      const key = String(message.key || '');
      const data = files[key];
      if (!data) throw new Error(`Media file not found in OpenLP archive: ${key}`);
      const out = data.slice();
      // The main thread deduplicates media uploads, so once a file has been
      // handed off we can release the worker's copy to reduce memory use.
      delete files[key];
      post(id, { type: 'file', key, buffer: out.buffer }, [out.buffer]);
      return;
    }
    if (message.cmd === 'close') {
      files = null;
      post(id, { type: 'closed' });
      return;
    }
    throw new Error(`Unknown import command: ${message.cmd}`);
  } catch (error) {
    post(id, { type: 'error', error: error?.message || String(error) });
  }
};
