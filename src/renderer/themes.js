// The app's themes. Read by the window (a plain script: window.Themes) and by the main process
// (require), which paints the window frame and tells the agents' tools the terminal colors.
//
// A theme is its interface colors (ui) and the 16 colors of the terminal (term); everything else
// (danger, links, code highlighting...) comes from those two in cssVars(). The colors of the
// default theme, "dark", are the ones written in styles.css: it sets no variable.
(function (root) {
  const THEMES = [
    {
      id: 'dark',
      name: 'Mini Office',
      dark: true,
      ui: { bg: '#1a1b1e', sidebar: '#141517', border: '#2a2c31', text: '#d8dae0', muted: '#7d818c', accent: '#d97757', ok: '#4fbf7a', onAccent: '#1a1b1e' },
      term: {
        selection: '#3b4252',
        black: '#1a1b1e', red: '#e06c75', green: '#98c379', yellow: '#e5c07b', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#d8dae0',
        brightBlack: '#5c6370', brightRed: '#ef8891', brightGreen: '#b5e08f', brightYellow: '#f0d197', brightBlue: '#84c2f5', brightMagenta: '#d79ee8', brightCyan: '#7fd0da', brightWhite: '#ffffff',
      },
    },
    {
      id: 'light',
      name: 'Mini Office Light',
      dark: false,
      ui: {
        bg: '#ffffff', sidebar: '#f4f3f1', border: '#dedcd8', borderStrong: '#c3c0ba', text: '#2a2b30', muted: '#686b75', hover: '#eae8e5', active: '#dedbd6',
        accent: '#b95733', ok: '#26804a', off: '#8a8d96', panel: '#ffffff', raised: '#f1efec', sunken: '#eae8e4', onAccent: '#ffffff', warn: '#a85a0c',
      },
      term: {
        selection: '#cfe0f7',
        black: '#2a2b30', red: '#c0334a', green: '#2b7a43', yellow: '#8a6100', blue: '#2460c4', magenta: '#8f35b0', cyan: '#0d7784', white: '#d6d4cf',
        brightBlack: '#6f727b', brightRed: '#d5405a', brightGreen: '#2f8a4c', brightYellow: '#9a6d00', brightBlue: '#2f70dc', brightMagenta: '#a344c6', brightCyan: '#118794', brightWhite: '#ffffff',
      },
    },
    {
      id: 'dracula',
      name: 'Dracula',
      dark: true,
      ui: {
        bg: '#282a36', sidebar: '#21222c', border: '#3b3e4f', borderStrong: '#555a75', text: '#f8f8f2', muted: '#9ba3c9', hover: '#323544', active: '#44475a',
        accent: '#bd93f9', ok: '#50fa7b', off: '#7480ad', panel: '#2d2f3d', raised: '#363949', sunken: '#191a21', onAccent: '#21222c', warn: '#ffb86c',
      },
      term: {
        selection: '#44475a',
        black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c', blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
        brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5', brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff',
      },
    },
    {
      id: 'nord',
      name: 'Nord',
      dark: true,
      ui: {
        bg: '#2e3440', sidebar: '#272c36', border: '#3f4757', borderStrong: '#596378', text: '#e5e9f0', muted: '#a0aabd', hover: '#373e4c', active: '#434c5e',
        accent: '#88c0d0', ok: '#a3be8c', off: '#7c879d', panel: '#333a47', raised: '#3b4252', sunken: '#21252e', onAccent: '#272c36', warn: '#dd9b80',
      },
      term: {
        selection: '#4c566a',
        black: '#3b4252', red: '#dc7d87', green: '#a3be8c', yellow: '#ebcb8b', blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
        brightBlack: '#7b88a1', brightRed: '#e08a93', brightGreen: '#b5d09d', brightYellow: '#f2d9a3', brightBlue: '#9ab7d3', brightMagenta: '#c8a5c2', brightCyan: '#8fbcbb', brightWhite: '#eceff4',
      },
    },
    {
      id: 'gruvbox',
      name: 'Gruvbox',
      dark: true,
      ui: {
        bg: '#282828', sidebar: '#1d2021', border: '#3c3836', borderStrong: '#665c54', text: '#ebdbb2', muted: '#a89984', hover: '#32302f', active: '#504945',
        accent: '#fe8019', ok: '#b8bb26', off: '#7c6f64', panel: '#2e2c2b', raised: '#3c3836', sunken: '#181a1b', onAccent: '#1d2021', warn: '#fe8019',
      },
      term: {
        selection: '#504945',
        black: '#282828', red: '#fb4934', green: '#b8bb26', yellow: '#fabd2f', blue: '#83a598', magenta: '#d3869b', cyan: '#8ec07c', white: '#ebdbb2',
        brightBlack: '#928374', brightRed: '#ff6c59', brightGreen: '#cdd045', brightYellow: '#ffd05f', brightBlue: '#9dbdb1', brightMagenta: '#e5a1b4', brightCyan: '#a6d596', brightWhite: '#fbf1c7',
      },
    },
    {
      id: 'catppuccin',
      name: 'Catppuccin',
      dark: true,
      ui: {
        bg: '#1e1e2e', sidebar: '#181825', border: '#313244', borderStrong: '#585b70', text: '#cdd6f4', muted: '#9399b2', hover: '#28283b', active: '#3a3b50',
        accent: '#cba6f7', ok: '#a6e3a1', off: '#6c7086', panel: '#242437', raised: '#313244', sunken: '#11111b', onAccent: '#181825', warn: '#fab387',
      },
      term: {
        selection: '#45475a',
        black: '#45475a', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af', blue: '#89b4fa', magenta: '#f5c2e7', cyan: '#94e2d5', white: '#bac2de',
        brightBlack: '#6c7086', brightRed: '#f7a3ba', brightGreen: '#bcebb8', brightYellow: '#fbecc8', brightBlue: '#a6c7fb', brightMagenta: '#f8d5ee', brightCyan: '#b0ebe1', brightWhite: '#ffffff',
      },
    },
    {
      id: 'solarized-dark',
      name: 'Solarized Dark',
      dark: true,
      ui: {
        bg: '#002b36', sidebar: '#00232c', border: '#0e4250', borderStrong: '#2f6270', text: '#c3cfcf', muted: '#839a9f', hover: '#073642', active: '#114a58',
        accent: '#2aa198', ok: '#95ab0a', off: '#586e75', panel: '#04313d', raised: '#073642', sunken: '#001c24', onAccent: '#00232c', warn: '#e0703c',
      },
      term: {
        selection: '#114a58',
        black: '#073642', red: '#e8524f', green: '#95ab0a', yellow: '#c79a1a', blue: '#3d9ae0', magenta: '#e0589a', cyan: '#2aa198', white: '#eee8d5',
        brightBlack: '#657b83', brightRed: '#f0706d', brightGreen: '#abc22a', brightYellow: '#dcb03a', brightBlue: '#62b0ec', brightMagenta: '#ea7bb0', brightCyan: '#4dbdb4', brightWhite: '#fdf6e3',
      },
    },
    {
      id: 'solarized-light',
      name: 'Solarized Light',
      dark: false,
      ui: {
        bg: '#fdf6e3', sidebar: '#f3ebd6', border: '#e0d8c0', borderStrong: '#c5bda5', text: '#3b5159', muted: '#5c6f76', hover: '#ece4cf', active: '#e0d8c0',
        accent: '#1c7d76', ok: '#647300', off: '#93a1a1', panel: '#fffaec', raised: '#f1e9d4', sunken: '#ebe3cd', onAccent: '#ffffff', warn: '#b8440f',
      },
      term: {
        selection: '#e0d8c0',
        black: '#073642', red: '#c92a27', green: '#647300', yellow: '#8a6500', blue: '#1b6fae', magenta: '#bf2c73', cyan: '#1c7d76', white: '#eee8d5',
        brightBlack: '#6b7f86', brightRed: '#d63f3c', brightGreen: '#718200', brightYellow: '#987000', brightBlue: '#217fc5', brightMagenta: '#cf3d84', brightCyan: '#218e86', brightWhite: '#fdf6e3',
      },
    },
  ];

  const DEFAULT = 'dark';
  const SYSTEM = 'system'; // light or dark, as the computer is
  const get = (id) => THEMES.find((th) => th.id === id) || THEMES[0];
  const has = (id) => id === SYSTEM || THEMES.some((th) => th.id === id);
  // The theme a choice means now.
  const resolve = (choice, systemDark) => get(choice === SYSTEM ? (systemDark ? 'dark' : 'light') : choice);

  // The variables of styles.css (and of the extensions) for a theme.
  function cssVars({ id, dark, ui, term }) {
    if (id === DEFAULT) return {};
    return {
      '--bg': ui.bg,
      '--sidebar-bg': ui.sidebar,
      '--border': ui.border,
      '--border-strong': ui.borderStrong,
      '--text': ui.text,
      '--muted': ui.muted,
      '--hover': ui.hover,
      '--active': ui.active,
      '--accent': ui.accent,
      '--ok': ui.ok,
      '--off': ui.off,
      '--panel': ui.panel,
      '--raised': ui.raised,
      '--sunken': ui.sunken,
      '--on-accent': ui.onAccent,
      '--on-badge': ui.onAccent,
      '--strong': dark ? '#ffffff' : '#000000',
      '--danger': term.red,
      '--danger-strong': term.red,
      '--warn': ui.warn,
      '--yellow': term.yellow,
      '--amber': term.yellow,
      '--blue': term.blue,
      '--purple': term.magenta,
      '--green': term.green,
      '--link': term.blue,
      '--lit': term.yellow,
      '--shade': dark ? '1' : '0.35',
      // Code: only set here, so each editor keeps its own colors in the default theme.
      '--syn-text': ui.text,
      '--syn-strong': dark ? '#ffffff' : '#000000',
      '--syn-muted': ui.muted,
      '--syn-keyword': term.magenta,
      '--syn-string': term.green,
      '--syn-number': ui.warn,
      '--syn-function': term.blue,
      '--syn-type': term.yellow,
      '--syn-property': term.cyan,
      '--syn-tag': term.red,
      '--syn-heading': ui.accent,
      '--syn-link': term.blue,
      '--syn-selection': term.selection,
    };
  }

  // Options of an xterm terminal. What was already written keeps the colors the tool chose for the
  // other theme; the minimum contrast keeps that text readable.
  function xterm({ dark, ui, term }) {
    const { selection, ...colors } = term;
    return {
      theme: { background: ui.bg, foreground: ui.text, cursor: ui.text, cursorAccent: ui.bg, selectionBackground: selection, ...colors },
      minimumContrastRatio: dark ? 2.5 : 4.5,
    };
  }

  // ---------- What a tool in the terminal asks ----------

  const rgb = (hex) => 'rgb:' + [1, 3, 5].map((i) => hex.slice(i, i + 2).repeat(2)).join('/');

  // The answer to OSC 10 (text) and 11 (background): "?" asks for the color, "?;?" for the next one
  // too. null when it isn't a question.
  function colorReply({ ui }, code, data) {
    const parts = data.split(';');
    if (!parts.includes('?')) return null;
    const colors = { 10: ui.text, 11: ui.bg, 12: ui.text };
    return parts.map((p, i) => (p === '?' && colors[code + i] ? `\x1b]${code + i};${rgb(colors[code + i])}\x1b\\` : '')).join('');
  }

  // Tells a tool that asked to know (mode 2031) that the terminal is now dark or light.
  const changeReport = ({ dark }) => `\x1b[?997;${dark ? 1 : 2}n`;

  const api = { THEMES, DEFAULT, SYSTEM, get, has, resolve, cssVars, xterm, colorReply, changeReport };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Themes = api;
})(typeof window === 'undefined' ? globalThis : window);
