import { useState, type ReactNode } from 'react';
import { Icon } from '../components/Icon';
import styles from './Settings.module.css';

export function SectionHead({
  title,
  description,
  action,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={styles.sectionHead}>
      <div>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {description && <p className={styles.sectionDesc}>{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  return [
    copied,
    (text: string) => {
      void navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      });
    },
  ];
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className={styles.copyRow}>
      <input
        className="input input-mono"
        readOnly
        value={value}
        aria-label={label}
        onFocus={(e) => e.currentTarget.select()}
      />
      <button className="btn" onClick={() => copy(value)} aria-label={`Copy ${label}`}>
        <Icon name={copied ? 'check' : 'copy'} size={14} />
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

export function CodeBlock({ code, label }: { code: string; label: string }) {
  const [copied, copy] = useCopy();
  return (
    <pre className={styles.code} aria-label={label}>
      {code}
      <button
        className={`btn btn-sm btn-icon ${styles.codeCopy}`}
        onClick={() => copy(code)}
        aria-label={`Copy ${label}`}
        title="Copy"
      >
        <Icon name={copied ? 'check' : 'copy'} size={14} />
      </button>
    </pre>
  );
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={styles.switch}
      onClick={() => onChange(!checked)}
    />
  );
}
