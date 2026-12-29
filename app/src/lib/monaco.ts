/// <reference types="vite/client" />
// The editor, out of the app itself. Left alone, @monaco-editor/react fetches it from a public server at every
// start: nothing to edit with where there is no network, and somebody else's code in a window that can write files.

import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';

const WORKERS: Record<string, new () => Worker> = {
  css: CssWorker, scss: CssWorker, less: CssWorker, html: HtmlWorker, handlebars: HtmlWorker, razor: HtmlWorker,
  json: JsonWorker, typescript: TsWorker, javascript: TsWorker,
};

// Named one by one: what the package names itself comes out of the build in pieces that don't start.
self.MonacoEnvironment = { getWorker: (_id, language) => new (WORKERS[language] ?? EditorWorker)() };
loader.config({ monaco });
