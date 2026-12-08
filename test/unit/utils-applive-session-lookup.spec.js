import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {
  APPLIVE_SESSION_LOOKUP,
  classifyLookup,
  LOOKUP_STATUS,
  pollForAppLiveSession,
} from '../../app/common/renderer/utils/applive-session-lookup.js';

const none = {sessions: [], lookupFailed: false};
const one = {sessions: [{id: 'a'}], lookupFailed: false};
// fetchAllSessions merges 3 endpoints, so one session can be listed twice
const oneTwice = {sessions: [{id: 'a'}, {id: 'a'}], lookupFailed: false};
const two = {sessions: [{id: 'a'}, {id: 'b'}], lookupFailed: false};
const failed = {sessions: [], lookupFailed: true};

describe('utils/applive-session-lookup.js', function () {
  describe('#classifyLookup', function () {
    it('maps each lookup result to a status', function () {
      expect(classifyLookup(one)).toBe(LOOKUP_STATUS.FOUND);
      expect(classifyLookup(oneTwice)).toBe(LOOKUP_STATUS.FOUND);
      expect(classifyLookup(none)).toBe(LOOKUP_STATUS.NO_SESSION);
      expect(classifyLookup(two)).toBe(LOOKUP_STATUS.MULTIPLE_SESSIONS);
      expect(classifyLookup(failed)).toBe(LOOKUP_STATUS.LOOKUP_ERROR);
      expect(classifyLookup(undefined)).toBe(LOOKUP_STATUS.LOOKUP_ERROR);
      expect(classifyLookup({})).toBe(LOOKUP_STATUS.NO_SESSION);
    });
  });

  describe('#pollForAppLiveSession', function () {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const run = (results, opts = {}) => {
      const lookup = vi.fn();
      results.forEach((r) => lookup.mockResolvedValueOnce(r));
      lookup.mockResolvedValue(results[results.length - 1]);
      const onStatus = vi.fn();
      const cancel = pollForAppLiveSession({lookup, onStatus, ...opts});
      return {lookup, onStatus, cancel};
    };

    it('keeps looking until the session appears, then stops', async function () {
      const {lookup, onStatus} = run([none, none, none, one]);
      await vi.advanceTimersByTimeAsync(100); // first lookup
      expect(lookup).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3 * APPLIVE_SESSION_LOOKUP.INTERVAL_MS);
      expect(lookup).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(60000);
      expect(lookup).toHaveBeenCalledTimes(4); // stopped after FOUND
      // reported on first result and on change only, with FOUND final
      expect(onStatus.mock.calls.map((c) => [c[0], c[1].attempts, c[1].final])).toEqual([
        [LOOKUP_STATUS.NO_SESSION, 1, false],
        [LOOKUP_STATUS.FOUND, 4, true],
      ]);
    });

    it('gives up after the budget and sends one final status', async function () {
      const {lookup, onStatus} = run([none]);
      await vi.advanceTimersByTimeAsync(APPLIVE_SESSION_LOOKUP.MAX_MS + 10000);
      const calls = lookup.mock.calls.length;
      // ~ one call every 2 s for 180 s
      expect(calls).toBeGreaterThanOrEqual(90);
      expect(calls).toBeLessThanOrEqual(92);
      const last = onStatus.mock.calls.at(-1);
      expect(last[0]).toBe(LOOKUP_STATUS.NO_SESSION);
      expect(last[1].final).toBe(true);
      expect(last[1].attempts).toBe(calls);
      expect(last[1].elapsedMs).toBeGreaterThanOrEqual(APPLIVE_SESSION_LOOKUP.MAX_MS);
      await vi.advanceTimersByTimeAsync(60000);
      expect(lookup.mock.calls.length).toBe(calls);
    });

    it('waits for a slow lookup before scheduling the next one (no overlapping calls)', async function () {
      let inFlight = 0;
      let maxInFlight = 0;
      const lookup = vi.fn(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 11000)); // slower than the interval
        inFlight -= 1;
        return none;
      });
      pollForAppLiveSession({lookup});
      await vi.advanceTimersByTimeAsync(60000);
      expect(maxInFlight).toBe(1);
      expect(lookup.mock.calls.length).toBe(5); // 100 ms + (11 s + 2 s) * n within 60 s
    });

    it('reports status changes, including lookup errors and thrown lookups', async function () {
      const lookup = vi
        .fn()
        .mockResolvedValueOnce(failed)
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce(none)
        .mockResolvedValueOnce(two)
        .mockResolvedValueOnce(one);
      const onStatus = vi.fn();
      pollForAppLiveSession({lookup, onStatus});
      await vi.advanceTimersByTimeAsync(20000);
      expect(onStatus.mock.calls.map((c) => c[0])).toEqual([
        LOOKUP_STATUS.LOOKUP_ERROR,
        LOOKUP_STATUS.NO_SESSION,
        LOOKUP_STATUS.MULTIPLE_SESSIONS,
        LOOKUP_STATUS.FOUND,
      ]);
    });

    it('stops when cancelled (unmount), even mid-lookup', async function () {
      let resolve;
      const lookup = vi.fn(
        () =>
          new Promise((_resolve) => {
            resolve = _resolve;
          }),
      );
      const onStatus = vi.fn();
      const cancel = pollForAppLiveSession({lookup, onStatus});
      await vi.advanceTimersByTimeAsync(100);
      cancel();
      resolve(none);
      await vi.advanceTimersByTimeAsync(60000);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(onStatus).not.toHaveBeenCalled();
    });

    it('stops without reporting once attached elsewhere (isDone)', async function () {
      let done = false;
      const {lookup, onStatus} = run([none], {isDone: () => done});
      await vi.advanceTimersByTimeAsync(100);
      done = true;
      await vi.advanceTimersByTimeAsync(60000);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(onStatus).toHaveBeenCalledTimes(1);
    });

    it('reports attempt stats after every lookup, including the one that wins the attach race', async function () {
      let done = false;
      const lookup = vi
        .fn()
        .mockResolvedValueOnce(none)
        .mockResolvedValueOnce(none)
        .mockImplementationOnce(async () => {
          done = true; // the auto-attach effect fires while this lookup is still settling
          return one;
        });
      const onAttempt = vi.fn();
      const onStatus = vi.fn();
      pollForAppLiveSession({lookup, onAttempt, onStatus, isDone: () => done});
      await vi.advanceTimersByTimeAsync(20000);
      expect(lookup).toHaveBeenCalledTimes(3);
      expect(onAttempt.mock.calls.map((c) => c[0].attempts)).toEqual([1, 2, 3]);
      expect(onAttempt.mock.calls.at(-1)[0].elapsedMs).toBe(
        100 + 2 * APPLIVE_SESSION_LOOKUP.INTERVAL_MS,
      );
      // FOUND is still reported (final) even though the attach already started
      expect(onStatus.mock.calls.map((c) => [c[0], c[1].final])).toEqual([
        [LOOKUP_STATUS.NO_SESSION, false],
        [LOOKUP_STATUS.FOUND, true],
      ]);
    });

    it('cancel before the first lookup makes no call', async function () {
      const {lookup, cancel} = run([one]);
      cancel();
      await vi.advanceTimersByTimeAsync(60000);
      expect(lookup).not.toHaveBeenCalled();
    });
  });
});
