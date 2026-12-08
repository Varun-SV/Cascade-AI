// Vite's `?raw` import: the file's text.
declare module '*.py?raw' {
  const text: string;
  export default text;
}
