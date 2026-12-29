import { describe, expect, it } from 'vitest';
import { diagramMayLoad, isOwnPicture, siteOf } from './elsewhere.js';

describe('pictures of an answer', () => {
  const page = 'https://cascadeai.in/chat/1';
  it('are its own on the same site, or in the page itself', () => {
    for (const src of ['/api/files/abc', 'https://cascadeai.in/api/files/0b7f-1', '/api/shared/tOk_en-1/files/abc', 'data:image/png;base64,AAAA', 'blob:https://cascadeai.in/1']) expect(isOwnPicture(src, page), src).toBe(true);
  });
  it('are from elsewhere by any other address, however it is written', () => {
    for (const src of ['https://example.com/a.png', '//example.com/a.png', 'http://cascadeai.in/a.png', 'https://cascadeai.in:8443/a.png', 'https://cascadeai.in@example.com/a.png',
      'https:\\\\example.com/a.png', '/\\example.com/a.png', '/\t/example.com/a.png', 'https://cascadeai.in.example.com/a', 'file:///etc/x', 'http://[']) expect(isOwnPicture(src, page), src).toBe(false);
  });
  it('are not its own by any address of the site: some lead on to another one', () => {
    for (const src of ['/api/auth/google', '/download/windows', '/api/download/mac', '/api/files/../auth/google', '/api/files/a/../../auth/google', '/api/files/%2e%2e/auth/google', '/api/files', '/api/files/abc/text',
      '/api/shared/t/files/../../../auth/google', 'images/cat.png', '/']) expect(isOwnPicture(src, page), src).toBe(false);
  });
  it('in the desktop app are the files it brings along', () => {
    const app = 'app://./index.html';
    expect(isOwnPicture('assets/logo.png', app)).toBe(true);
    for (const src of ['https://example.com/a.png', '//example.com/a.png', 'file://server/share/a.png', 'other://./a.png']) expect(isOwnPicture(src, app), src).toBe(false);
  });
  it('in a page that is a file, are its own only as files of this computer', () => {
    const file = 'file:///opt/cascade/index.html';
    expect(isOwnPicture('images/cat.png', file)).toBe(true);
    for (const src of ['https://example.com/a.png', '//server/share/a.png', 'file://server/share/a.png', 'file:////server/share/a.png']) expect(isOwnPicture(src, file), src).toBe(false);
  });
  it('say which site they come from', () => {
    expect(siteOf('https://user:pw@example.com/a?b=c', page)).toBe('example.com');
    expect(siteOf('//example.com:81/a', page)).toBe('example.com:81');
    expect(siteOf('http://[', page)).toBe('another place');
  });
});

describe('diagrams', () => {
  it('that may load something wait: every one that did in a browser, and the same in disguise', () => {
    for (const code of [
      'flowchart TD\n A@{ img: "/api/auth/google", label: "x" }', 'flowchart TD\n A@{ "img" : "download/mac" }',
      'flowchart TD\n A@{ img: "https://out.test/a.png", label: "x" }', 'flowchart TD\n A@{ img: "//out.test/a.png" }',
      'flowchart TD\n A@{ "\\x69mg": "\\x68ttps:\\x2f\\x2fout.test/a.png" }', 'flowchart TD\n A@{ img: "\\/\\/out.test/a" }', 'flowchart TD\n A@{ img: "/\n/out.test/a" }',
      '%%{init: {"themeCSS": ".node rect{background:url(x)}"}}%%\nflowchart TD\n A', '%%{init: {"themeCSS": "a{background:\\75rl(x)}"}}%%\nflowchart TD\n A',
      '%%{init: {"fontFamily": "x;background:URL (x)"}}%%\nflowchart TD\n A', 'flowchart TD\n A["<img src=\'x\'/>"]', 'flowchart TD\n A["#60;img#62;"]', 'flowchart TD\n A["&lt;img"]',
      'sequenceDiagram\n participant A\n properties A: {"icon": "https://out.test/a.png"}',
    ]) expect(diagramMayLoad(code), code).toBe(true);
  });
  it('without an address are drawn at once', () => {
    for (const code of [
      'flowchart TD\n A[Start] --> B{Is it?}\n B -->|Yes| C["Say #quot;hi#quot;\\nnow"]', 'sequenceDiagram\n A->>B: POST /v1/chat\n B-->>A: 200',
      'flowchart LR\n A & B --> C & D', 'classDiagram\n class A { +int x }', 'flowchart LR\n A[/in/] --> B[\\out\\]\n classDef x fill:#f9f,stroke:#333', 'pie title Pets\n "Dogs" : 386', '%% a note\ngantt\n title A\n section S\n T :a1, 2026-01-01, 3d',
    ]) expect(diagramMayLoad(code), code).toBe(false);
  });
});
