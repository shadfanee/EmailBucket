import DOMPurify from 'dompurify';
import { useEffect, useMemo, useRef, useState } from 'react';
import styles from './EmailFrame.module.css';

const REMOTE = /^(https?:)?\/\//i;

interface Sanitized {
  html: string;
  blocked: number;
}

/**
 * Sanitizes email HTML with DOMPurify. Scripts, forms and event handlers are
 * removed. Remote images and CSS backgrounds are stripped unless allowed, so
 * opening a message doesn't ping trackers.
 */
function sanitize(html: string, allowRemote: boolean): Sanitized {
  const purifier = DOMPurify(window);
  let blocked = 0;
  purifier.addHook('afterSanitizeAttributes', (node) => {
    if (!(node instanceof Element)) return;
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
    if (allowRemote) return;
    for (const attr of ['src', 'srcset', 'background', 'poster']) {
      const value = node.getAttribute(attr);
      if (value && (attr === 'srcset' || REMOTE.test(value.trim()))) {
        node.removeAttribute(attr);
        if (node.tagName === 'IMG' && attr === 'src') {
          blocked++;
          node.setAttribute('data-blocked', '');
        }
      }
    }
    const style = node.getAttribute('style');
    if (style && /url\s*\(/i.test(style)) {
      node.setAttribute('style', style.replace(/url\s*\([^)]*\)/gi, 'none'));
      blocked++;
    }
  });
  purifier.addHook('uponSanitizeElement', (node, data) => {
    if (
      !allowRemote &&
      data.tagName === 'style' &&
      node.textContent &&
      /url\s*\(|@import/i.test(node.textContent)
    ) {
      node.textContent = node.textContent
        .replace(/@import[^;]+;/gi, '')
        .replace(/url\s*\([^)]*\)/gi, 'none');
      blocked++;
    }
  });
  const clean = purifier.sanitize(html, {
    WHOLE_DOCUMENT: false,
    FORBID_TAGS: [
      'script',
      'form',
      'input',
      'button',
      'textarea',
      'select',
      'iframe',
      'object',
      'embed',
      'base',
      'meta',
      'link',
    ],
    FORBID_ATTR: ['action', 'formaction'],
    ADD_TAGS: ['style'],
    ADD_ATTR: ['target'],
  });
  return { html: clean, blocked };
}

function buildDocument(body: string, allowRemote: boolean): string {
  const imgSrc = allowRemote ? 'data: https: http:' : 'data:';
  const csp = `default-src 'none'; img-src ${imgSrc}; media-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<base target="_blank">
<style>
  html,body{margin:0;padding:0;background:#fff;color:#1a1a1a}
  body{padding:20px;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Arial,sans-serif;overflow-wrap:anywhere}
  img{max-width:100%;height:auto}
  img[data-blocked]{display:none}
  table{max-width:100%}
  pre{white-space:pre-wrap}
  blockquote{margin:0 0 0 8px;padding-left:12px;border-left:2px solid #ddd;color:#555}
</style></head><body>${body}</body></html>`;
}

export function EmailFrame({ html }: { html: string }) {
  const [allowRemote, setAllowRemote] = useState(false);
  const { html: clean, blocked } = useMemo(() => sanitize(html, allowRemote), [html, allowRemote]);
  const srcDoc = useMemo(() => buildDocument(clean, allowRemote), [clean, allowRemote]);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(200);

  useEffect(() => setAllowRemote(false), [html]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const doc = frame.contentDocument;
      if (doc?.documentElement) setHeight(Math.max(120, doc.documentElement.scrollHeight));
    };
    const onLoad = () => {
      measure();
      const body = frame.contentDocument?.body;
      if (body) {
        observer = new ResizeObserver(measure);
        observer.observe(body);
      }
    };
    frame.addEventListener('load', onLoad);
    return () => {
      frame.removeEventListener('load', onLoad);
      observer?.disconnect();
    };
  }, [srcDoc]);

  return (
    <div className={styles.wrap}>
      {blocked > 0 && !allowRemote && (
        <div className={styles.notice}>
          <span>Remote images are blocked to protect your privacy.</span>
          <button className="btn btn-sm" onClick={() => setAllowRemote(true)}>
            Load images
          </button>
        </div>
      )}
      <iframe
        ref={frameRef}
        className={styles.frame}
        title="Email content"
        // No allow-scripts: nothing in the email can execute. allow-same-origin
        // only lets this page measure the content height.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        style={{ height }}
      />
    </div>
  );
}

const URL_RE = /(https?:\/\/[^\s<>"')\]]+)/g;

/** Plain-text bodies: preserve whitespace, make URLs clickable. */
export function PlainTextBody({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <div className={styles.plain}>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </div>
  );
}
