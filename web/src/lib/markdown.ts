// All markdown shown in Central goes through here. Transcripts and project
// files can contain arbitrary HTML, and this app can open shells, so the
// output is always sanitized.
import DOMPurify from 'dompurify'
import { marked } from 'marked'

marked.setOptions({ gfm: true, breaks: false })

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  // Remote images in hostile files would work as read receipts. Local images a
  // document shows come through Central (see renderDoc in docs.ts).
  if (node.tagName === 'IMG' && !/^(data:image\/|\/api\/docs\/asset\?)/.test(node.getAttribute('src') || '')) {
    node.setAttribute('alt', node.getAttribute('alt') || 'image')
    node.removeAttribute('src')
    node.removeAttribute('srcset')
  }
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false }) as string
  return DOMPurify.sanitize(html, { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'], FORBID_ATTR: ['style', 'class', 'id'] })
}
