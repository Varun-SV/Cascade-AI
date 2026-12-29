'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { projectReader } = require('./project');

const read = projectReader(workerData.folders);
parentPort.on('message', async ({ id, tool, input, drafts }) => {
  try {
    parentPort.postMessage({ id, ok: true, ...await read(tool, input, drafts) });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err.message });
  }
});
