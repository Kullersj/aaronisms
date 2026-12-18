import { describe, expect, it, vi } from 'vitest';
import { withMinimumDuration } from '@/lib/timing';

describe('withMinimumDuration', () => {
  it('pads a fast task to the minimum duration', async () => {
    let clock = 1000;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });

    const result = await withMinimumDuration(
      300,
      async () => {
        clock += 45;
        return 'ok';
      },
      () => clock,
      sleep,
    );

    expect(result).toBe('ok');
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(255);
  });

  it('does not sleep when the task already reached the minimum duration', async () => {
    let clock = 1000;
    const sleep = vi.fn(async () => {});

    const result = await withMinimumDuration(
      300,
      async () => {
        clock += 350;
        return 'done';
      },
      () => clock,
      sleep,
    );

    expect(result).toBe('done');
    expect(sleep).not.toHaveBeenCalled();
  });

  it('still waits out the floor when the task throws', async () => {
    let clock = 1000;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });

    await expect(
      withMinimumDuration(
        300,
        async () => {
          clock += 20;
          throw new Error('boom');
        },
        () => clock,
        sleep,
      ),
    ).rejects.toThrow('boom');

    expect(sleep).toHaveBeenCalledWith(280);
  });
});
