// The Python sandbox of the desktop app: the website's runner (cloud/web/runner), served by
// the app itself under an address of its own (electron/python-runner.ts).
import { resolve } from 'node:path';
import { runnerConfig } from '../cloud/web/vite.runner.config';

export default runnerConfig({ outDir: resolve(__dirname, 'dist-runner'), compress: false });
