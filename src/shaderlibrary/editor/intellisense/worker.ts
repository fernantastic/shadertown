import { query } from './vendor/engine.js';

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ id: data.id, result: query(data.source, data.offset, data.kind) });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
};
