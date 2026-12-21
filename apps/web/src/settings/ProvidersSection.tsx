import type { ProviderDto } from '@emailbucket/core/api';
import { useProviders } from '../api/hooks';
import { Icon, ProviderIcon } from '../components/Icon';
import { ProviderSetup } from './ProviderSetup';
import { SectionHead } from './ui';
import styles from './Settings.module.css';

function ProviderCard({ provider }: { provider: ProviderDto }) {
  return (
    <section className={styles.group} aria-labelledby={`prov-${provider.id}`}>
      <header className={styles.groupHead}>
        <ProviderIcon svg={provider.icon} size={18} />
        <h3 id={`prov-${provider.id}`} className={styles.groupTitle}>
          {provider.displayName}
        </h3>
        {provider.configured ? (
          <span className="badge badge-ok">
            <Icon name="check" size={12} /> Set up
          </span>
        ) : (
          <span className="badge">Not set up</span>
        )}
      </header>
      <div className={styles.groupBody}>
        <ProviderSetup provider={provider} />
      </div>
    </section>
  );
}

export function ProvidersSection() {
  const providers = useProviders();
  const visible = (providers.data ?? []).filter((p) => !p.hidden && p.credentialFields.length > 0);
  return (
    <>
      <SectionHead
        title="Providers"
        description="Gmail and Outlook each need a one-time setup: you register EmailBucket with Google or Microsoft by following the steps, and then every account of that kind just signs in. Secrets are encrypted on this machine and never shown again."
      />
      {visible.map((p) => (
        <ProviderCard key={p.id} provider={p} />
      ))}
      {providers.isSuccess && visible.length === 0 && (
        <p className="muted">No providers are registered.</p>
      )}
    </>
  );
}
