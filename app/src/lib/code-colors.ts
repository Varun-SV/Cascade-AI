// Code on paper: One Light, each of its colours dark enough to be read there (4.5:1 and more).

import { oneLight, vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';

type Style = Record<string, React.CSSProperties>;
const DARKER: Record<string, string> = {
  'hsl(221, 87%, 60%)': '#2a5fc9', // names of functions, operators
  'hsl(119, 34%, 47%)': '#2f6f2b', // strings
  'hsl(35, 99%, 36%)': '#85550f', // types, numbers
  'hsl(5, 74%, 59%)': '#b3302a', // properties, tags
  'hsl(198, 99%, 37%)': '#0d6a8c', // addresses, regular expressions
  'hsl(344, 84%, 43%)': '#a8123f',
  'hsl(301, 63%, 40%)': '#8f2a8d', // keywords
  'hsl(230, 4%, 64%)': '#646973', // comments
};
const onPaper = Object.fromEntries(Object.entries(oneLight as Style).map(([part, style]) => [part, { ...style, ...(typeof style.color === 'string' && DARKER[style.color] ? { color: DARKER[style.color] } : {}) }]));

export const codeColors = (dark: boolean): Style => (dark ? (vscDarkPlus as Style) : onPaper);
