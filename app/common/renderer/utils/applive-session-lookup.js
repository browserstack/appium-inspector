import _ from 'lodash';

// App Live embeds the Inspector next to a device whose Appium session may still be starting.
// A single lookup that lands before the session exists finds nothing and the panel spins forever,
// so keep looking until exactly one session shows up or the budget runs out.
export const APPLIVE_SESSION_LOOKUP = {
  INTERVAL_MS: 2000,
  MAX_MS: 180000,
  // Appium answers session-list calls slowly while createSession is in flight (~10 s seen in prod).
  REQUEST_TIMEOUT_MS: 30000,
  MAX_ATTACH_ATTEMPTS: 3,
};

export const LOOKUP_STATUS = {
  FOUND: 'found',
  NO_SESSION: 'no_session',
  MULTIPLE_SESSIONS: 'multiple_sessions',
  LOOKUP_ERROR: 'lookup_error',
  ATTACH_FAILED: 'attach_failed',
};

/**
 * Classify one lookup result.
 * @param {{sessions?: Array<{id: string}>, lookupFailed?: boolean}|undefined} result
 */
export function classifyLookup(result) {
  if (!result || result.lookupFailed) {
    return LOOKUP_STATUS.LOOKUP_ERROR;
  }
  const uniqueIds = _.uniq((result.sessions || []).map((s) => s.id));
  if (uniqueIds.length === 1) {
    return LOOKUP_STATUS.FOUND;
  }
  return uniqueIds.length === 0 ? LOOKUP_STATUS.NO_SESSION : LOOKUP_STATUS.MULTIPLE_SESSIONS;
}

/**
 * Run `lookup` until it finds exactly one session, `isDone()` turns true, or `maxMs` passes.
 * Calls are sequential: the next one is scheduled only after the previous one settles.
 * `onStatus(status, {attempts, elapsedMs, final})` fires on the first result, on every status
 * change, and once with `final: true` when the budget runs out or the session is found.
 * `onAttempt({attempts, elapsedMs})` fires after every lookup, even when `isDone()` already turned
 * true (the auto-attach can win the race against the poller), so callers always have fresh stats.
 * @returns {() => void} cancel
 */
export function pollForAppLiveSession({
  lookup,
  onStatus = () => {},
  onAttempt = () => {},
  isDone = () => false,
  intervalMs = APPLIVE_SESSION_LOOKUP.INTERVAL_MS,
  maxMs = APPLIVE_SESSION_LOOKUP.MAX_MS,
  firstDelayMs = 100,
  now = Date.now,
  schedule = setTimeout,
  unschedule = clearTimeout,
}) {
  const startedAt = now();
  let cancelled = false;
  let timer = null;
  let attempts = 0;
  let lastStatus = null;

  const report = (status, final = false) => {
    if (final || status !== lastStatus) {
      lastStatus = status;
      onStatus(status, {attempts, elapsedMs: now() - startedAt, final});
    }
  };

  const tick = async () => {
    timer = null;
    if (cancelled || isDone()) {
      return;
    }
    attempts += 1;
    let result;
    try {
      result = await lookup();
    } catch {
      result = undefined;
    }
    if (cancelled) {
      return;
    }
    onAttempt({attempts, elapsedMs: now() - startedAt});
    const status = classifyLookup(result);
    // FOUND is reported even when the auto-attach already won the race (the usual case), so the
    // parent knows the session was found and any later stall is in the attach, not the lookup
    if (status === LOOKUP_STATUS.FOUND) {
      report(status, true);
      return;
    }
    if (isDone()) {
      return;
    }
    if (now() - startedAt >= maxMs) {
      report(status, true);
      return;
    }
    report(status);
    timer = schedule(tick, intervalMs);
  };

  timer = schedule(tick, firstDelayMs);
  return () => {
    cancelled = true;
    if (timer) {
      unschedule(timer);
      timer = null;
    }
  };
}
