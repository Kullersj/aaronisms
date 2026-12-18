import { describe, expect, it } from 'vitest';
import { ADMIN_MESSAGES, adminMessage, adminMessageUrl } from '@/features/admin/messages';

describe('adminMessage', () => {
  it('returns the message for a known code', () => {
    expect(adminMessage('entry-deleted')).toBe(ADMIN_MESSAGES['entry-deleted']);
  });

  it('uses the first element when given an array', () => {
    expect(adminMessage(['speaker-renamed', 'entry-deleted'])).toBe(
      ADMIN_MESSAGES['speaker-renamed'],
    );
  });

  it('returns undefined for unknown or prototype property codes', () => {
    expect(adminMessage(undefined)).toBeUndefined();
    expect(adminMessage('not-a-code')).toBeUndefined();
    expect(adminMessage('toString')).toBeUndefined();
  });
});

describe('adminMessageUrl', () => {
  it('appends the message code query parameter', () => {
    expect(adminMessageUrl('/admin', 'already-decided')).toBe('/admin?message=already-decided');
  });
});
