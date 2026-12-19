import { useEffect, useRef } from 'react';
import styles from './ShortcutsDialog.module.css';

const SHORTCUTS: [string[], string][] = [
  [['j'], 'Next message'],
  [['k'], 'Previous message'],
  [['Enter'], 'Open message'],
  [['c'], 'Compose'],
  [['r'], 'Reply'],
  [['e'], 'Archive'],
  [['#'], 'Move to trash'],
  [['u'], 'Toggle read / unread'],
  [['/'], 'Search'],
  [['Esc'], 'Close message or compose'],
  [['Ctrl', 'Enter'], 'Send (in compose)'],
  [['?'], 'Show this list'],
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={styles.dialog} onClose={onClose} aria-labelledby="shortcuts-title">
      <div className={styles.head}>
        <h2 id="shortcuts-title" className={styles.title}>
          Keyboard shortcuts
        </h2>
        <button className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
      <dl className={styles.list}>
        {SHORTCUTS.map(([keys, label]) => (
          <div key={label} className={styles.row}>
            <dt>{label}</dt>
            <dd>
              {keys.map((k) => (
                <span key={k} className="kbd">
                  {k}
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </dialog>
  );
}
