import { describe, expect, it } from 'vitest';
import { createProviderRegistry } from './index.js';

describe('createProviderRegistry', () => {
  it('keeps the Gmail API provider out of sight unless it is switched on', () => {
    expect(createProviderRegistry({ gmailApi: false }).get('gmail').hidden).toBe(true);
    expect(createProviderRegistry({ gmailApi: true }).get('gmail').hidden).toBeFalsy();
    // Hidden, it still works for accounts that were added with it.
    expect(createProviderRegistry({ gmailApi: false }).get('gmail').getAuthUrl).toBeTypeOf(
      'function',
    );
  });
});
