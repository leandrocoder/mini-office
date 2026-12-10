// Notes editor: CodeMirror 6 with Markdown, the marks (#, **, `, -, >, [](...)) colored.
// Built into src/renderer/vendor/notes-editor.js by `npm run build:editor` (global NotesEditor).
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, placeholder, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { tags } from '@lezer/highlight';

const colors = {
  mark: '#7d818c', // the marks themselves (#, **, `, -, >)
  heading: '#e8a07f',
  strong: '#f0f1f4',
  emphasis: '#c9b6ff',
  code: '#8fd6a9',
  link: '#7fb4ff',
  url: '#6b8fc7',
  quote: '#a3a7b1',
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
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: '#3a3f4b !important' },
    '.cm-placeholder': { color: 'var(--muted)' },
  },
  { dark: true },
);

// create(parent, { onChange }) -> { value, setValue(text), setPlaceholder(text), focus(), toEnd(), scrollTop }
export function create(parent, { onChange } = {}) {
  const hint = new Compartment();
  let silent = false;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: '',
      extensions: [
        history(),
        drawSelection(),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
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
    get scrollTop() {
      return view.scrollDOM.scrollTop;
    },
    set scrollTop(v) {
      view.scrollDOM.scrollTop = v;
    },
  };
}

// render(text) -> safe HTML of the note, for showing it rendered.
export { render } from './render.js';
