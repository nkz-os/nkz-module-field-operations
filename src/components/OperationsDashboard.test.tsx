import { describe, expect, it, vi } from 'vitest';

vi.mock('@nekazari/sdk', () => ({
  i18n: null,
  useTranslation: () => ({ t: (k: string) => k }),
  useAuth: () => ({ hasAnyRole: () => false }),
}));

import { TABS } from './OperationsDashboard';
import { resources } from '../i18n';

const tabOf = (status: string) => TABS.filter((tab) => tab.statusFilter.includes(status)).map((tab) => tab.key);

describe('operation tabs', () => {
  it('work running under guidance has its own tab, never the pending one', () => {
    expect(tabOf('in_progress')).toEqual(['in_progress']);
  });
  it('work that guidance closed waits in pending to be completed', () => {
    expect(tabOf('ended')).toEqual(['pending']);
  });
  it.each(['en', 'es'])('%s names every tab and every status it shows', (lang) => {
    const r = (resources as unknown as Record<string, { tabs: Record<string, string>; statuses: Record<string, string> }>)[lang];
    for (const tab of TABS) {
      expect(r.tabs[tab.key]).toBeTruthy();
      for (const status of tab.statusFilter) expect(r.statuses[status]).toBeTruthy();
    }
  });
});
