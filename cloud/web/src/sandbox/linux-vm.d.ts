/** Where the Linux VM image is served (vite.config.ts), or null when this build has none. */
declare const __LINUX_VM_BASE__: string | null;

/** v86's WebAssembly core, as a URL Vite serves (tab.ts). */
declare module 'v86/build/v86.wasm?url' {
  const url: string;
  export default url;
}
