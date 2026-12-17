// Notes editor: CodeMirror 6 with Markdown, the marks (#, **, `, -, >, [](...)) colored.
// Built into src/renderer/vendor/notes-editor.js by `npm run build:editor` (global NotesEditor).
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, placeholder, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { search, searchKeymap, openSearchPanel, closeSearchPanel, searchPanelOpen, highlightSelectionMatches } from '@codemirror/search';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { tags } from '@lezer/highlight';

const colors = {
  mark: 'var(--syn-muted, #7d818c)', // the marks themselves (#, **, `, -, >)
  heading: 'var(--syn-heading, #e8a07f)',
  strong: 'var(--syn-strong, #f0f1f4)',
  emphasis: 'var(--syn-keyword, #c9b6ff)',
  code: 'var(--syn-string, #8fd6a9)',
  link: 'var(--syn-link, #7fb4ff)',
  url: 'var(--syn-link, #6b8fc7)',
  quote: 'var(--syn-muted, #a3a7b1)',
};

const highlight = HighlightStyle.define([
  { tag: tags.heading1, color: colors.heading, fontWeight: '700', fontSize: '1.3em' },
  { tag: tags.heading2, color: colors.heading, fontWeight: '700', fontSize: '1.15em' },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], color: colors.heading, fontWeight: '700' },
  { tag: tags.strong, color: colors.strong, fontWeight: '700' },
  { tag: tags.emphasis, color: colors.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through', color: colors.mark },
  { tag: tags.monospace, color: colors.code, fontFamily: 'SF Mono, Menlo, monospace', fontSize: '0.92em' },
  { tag: tags.link, color: colors.link, textDecoration: 'underline' },
  { tag: tags.url, color: colors.url },
  { tag: tags.quote, color: colors.quote, fontStyle: 'italic' },
  { tag: tags.processingInstruction, color: colors.mark },
  { tag: tags.contentSeparator, color: colors.mark },
  { tag: tags.labelName, color: colors.link },
]);

const theme = EditorView.theme(
  {
    '&': { height: '100%', color: 'var(--text)', backgroundColor: 'transparent' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif", lineHeight: '1.5' },
    '.cm-content': { padding: '0', caretColor: 'var(--text)' },
    '.cm-line': { padding: '0' },
    '.cm-cursor': { borderLeftColor: 'var(--text)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--syn-selection, #3a3f4b) !important' },
    '.cm-placeholder': { color: 'var(--muted)' },
    // Find and replace (⌘F / Ctrl+F): the panel on top of the text.
    '.cm-searchMatch': { backgroundColor: '#e8a07f40', outline: '1px solid #e8a07f80' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#e8a07f80' },
    '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--text) 8%, transparent)' },
    '.cm-panels': { backgroundColor: 'var(--sidebar-bg, #17181b)', color: 'var(--text)', fontFamily: 'inherit' },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)', marginBottom: '8px' },
    '.cm-panel.cm-search': { padding: '6px 8px', fontSize: '12px' },
    '.cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label': { fontSize: '12px' },
    '.cm-textfield': { backgroundColor: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: '5px' },
    '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--raised, #2a2d33)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: '5px' },
  },
  { dark: true },
);

// create(parent, { onChange, phrases }) -> { value, setValue(text), setPlaceholder(text), focus(),
// toEnd(), scrollTop, openSearch(), closeSearch(), searchOpen }. phrases: the texts of the find
// and replace panel in the app's language (CodeMirror's phrase keys: "Find", "Replace", "next"...).
export function create(parent, { onChange, phrases } = {}) {
  const hint = new Compartment();
  let silent = false;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: '',
      extensions: [
        history(),
        drawSelection(),
        search({ top: true }),
        highlightSelectionMatches(),
        keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
        phrases ? EditorState.phrases.of(phrases) : [],
        markdown({ base: markdownLanguage }),
        syntaxHighlighting(highlight),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ spellcheck: 'false' }),
        theme,
        hint.of([]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !silent) onChange?.();
        }),
      ],
    }),
  });

  return {
    view,
    get value() {
      return view.state.doc.toString();
    },
    // Replaces the whole text without calling onChange (opening a note, an edit from an agent).
    setValue(text) {
      silent = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text || '' } });
      silent = false;
    },
    setPlaceholder(text) {
      view.dispatch({ effects: hint.reconfigure(text ? placeholder(text) : []) });
    },
    focus() {
      view.focus();
    },
    toEnd() {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    },
    // Find and replace panel. closeSearch() says whether it was open.
    openSearch() {
      view.focus();
      openSearchPanel(view);
    },
    closeSearch() {
      if (!searchPanelOpen(view.state)) return false;
      closeSearchPanel(view);
      view.focus();
      return true;
    },
    get searchOpen() {
      return searchPanelOpen(view.state);
    },
    get scrollTop() {
      return view.scrollDOM.scrollTop;
    },
    set scrollTop(v) {
      view.scrollDOM.scrollTop = v;
    },
  };
}

// render(text) -> safe HTML of the note, for showing it rendered.
export { render, toggleTask } from './render.js';
