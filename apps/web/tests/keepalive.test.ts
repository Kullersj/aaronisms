import {
  CLOUD_EVENT_ID_HEADER,
  CLOUD_EVENT_SOURCE_HEADER,
  CLOUD_EVENT_SPEC_VERSION_HEADER,
  CLOUD_EVENT_TYPE_HEADER,
  SCHEDULE_CLOUD_EVENT_TYPE,
  SCHEDULE_EXPRESSION_HEADER,
  SCHEDULE_ID_HEADER,
  SCHEDULE_NAMESPACE_HEADER,
  SCHEDULE_NAME_HEADER,
  SCHEDULE_SCHEDULED_AT_HEADER,
  SCHEDULE_SOURCE_HEADER,
} from '@vercel/schedules';
import { describe, expect, it } from 'vitest';
import { POST } from '@/app/api/schedules/keepalive/route';

function scheduleRequest() {
  return new Request('http://localhost/api/schedules/keepalive', {
    method: 'POST',
    headers: {
      [CLOUD_EVENT_SPEC_VERSION_HEADER]: '1.0',
      [CLOUD_EVENT_TYPE_HEADER]: SCHEDULE_CLOUD_EVENT_TYPE,
      [CLOUD_EVENT_SOURCE_HEADER]: '/schedule/default/supabase-keepalive',
      [CLOUD_EVENT_ID_HEADER]: 'exec_test_1',
      [SCHEDULE_ID_HEADER]: 'sched_test_1',
      [SCHEDULE_NAME_HEADER]: 'supabase-keepalive',
      [SCHEDULE_NAMESPACE_HEADER]: 'default',
      [SCHEDULE_SCHEDULED_AT_HEADER]: '2026-12-18T06:17:00Z',
      [SCHEDULE_SOURCE_HEADER]: 'static',
      [SCHEDULE_EXPRESSION_HEADER]: '17 6 * * *',
    },
  });
}

describe('POST /api/schedules/keepalive', () => {
  it('rejects requests that are not schedule dispatches', async () => {
    const response = await POST(
      new Request('http://localhost/api/schedules/keepalive', { method: 'POST' }),
    );
    expect(response.status).toBe(400);
  });

  it('queries Supabase and returns 200 on a valid schedule dispatch', async () => {
    const response = await POST(scheduleRequest());
    expect(response.status).toBe(200);
  });
});
