// CodeMirror, dressed in Central's palette. Markdown or JSON.
import CodeMirror from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { json } from '@codemirror/lang-json'
import { EditorView, keymap } from '@codemirror/view'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { useMemo } from 'react'

const theme = EditorView.theme({
  '&': {
    fontSize: '13px',
    backgroundColor: 'transparent',
    color: 'var(--ink)',
    height: '100%',
  },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.65' },
  '.cm-content': { padding: '14px 0', caretColor: 'var(--accent)' },
  '.cm-line': { padding: '0 18px' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--ink-4)' },
  '.cm-activeLine': { backgroundColor: 'var(--sunken)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--ink-2)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--accent-soft) !important',
  },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-foldPlaceholder': { background: 'var(--sunken)', border: 'none', color: 'var(--ink-3)' },
})

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontWeight: '700', fontSize: '1.15em', color: 'var(--ink)' },
  { tag: t.heading2, fontWeight: '700', fontSize: '1.07em', color: 'var(--ink)' },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: '700', color: 'var(--ink)' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: 'var(--accent-ink)', textDecoration: 'underline' },
  { tag: t.url, color: 'var(--accent-ink)' },
  { tag: t.monospace, color: 'var(--lavender)' },
  { tag: t.list, color: 'var(--accent)' },
  { tag: t.quote, color: 'var(--ink-2)', fontStyle: 'italic' },
  { tag: t.processingInstruction, color: 'var(--ink-3)' },
  { tag: t.meta, color: 'var(--ink-3)' },
  { tag: t.propertyName, color: 'var(--accent-ink)' },
  { tag: t.string, color: 'var(--lavender)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--sand)' },
  { tag: t.punctuation, color: 'var(--ink-3)' },
  { tag: t.comment, color: 'var(--ink-3)', fontStyle: 'italic' },
])

export function Editor({
  value,
  onChange,
  language = 'markdown',
  onSave,
  readOnly,
  minHeight,
}: {
  value: string
  onChange?: (v: string) => void
  language?: 'markdown' | 'json' | 'text'
  onSave?: () => void
  readOnly?: boolean
  minHeight?: string
}) {
  const extensions = useMemo(() => {
    const ext = [theme, syntaxHighlighting(highlight), EditorView.lineWrapping]
    if (language === 'markdown') ext.push(markdown())
    if (language === 'json') ext.push(json())
    if (onSave)
      ext.push(
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              onSave()
              return true
            },
          },
        ]),
      )
    return ext
  }, [language, onSave])
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      extensions={extensions}
      readOnly={readOnly}
      theme="none"
      height="100%"
      minHeight={minHeight}
      basicSetup={{ lineNumbers: language === 'json', foldGutter: language === 'json', highlightActiveLine: !readOnly, autocompletion: false }}
      style={{ height: '100%' }}
    />
  )
}
