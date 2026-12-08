import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import * as SessionBuilderActions from '../../app/common/renderer/actions/SessionBuilder.js';
import {SERVER_TYPES} from '../../app/common/renderer/constants/session-builder.js';

vi.mock('../../app/common/renderer/utils/logger.js', () => ({
  log: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock('i18next', () => ({
  default: {
    isInitialized: true,
    use: vi.fn().mockReturnThis(),
    init: vi.fn(),
  },
}));
vi.mock('../../app/common/renderer/polyfills.js', () => ({
  setSetting: vi.fn(() => Promise.resolve()),
  getSetting: vi.fn(() => Promise.resolve(null)),
  copyToClipboard: vi.fn(),
  openLink: vi.fn(),
  setTheme: vi.fn(),
  updateLanguage: vi.fn(),
  ipcRenderer: {
    on: vi.fn(),
    invoke: vi.fn(),
    send: vi.fn(),
  },
  i18NextBackend: {
    type: 'backend',
    init: vi.fn(),
    read: vi.fn(),
  },
  i18NextBackendOptions: {
    backends: [],
    backendOptions: [],
  },
}));

const fetchSessionInformation = vi.fn();
vi.mock('../../app/common/renderer/utils/attaching-to-session.js', async (orig) => ({
  ...(await orig()),
  fetchSessionInformation: (...args) => fetchSessionInformation(...args),
}));
let appLiveContext = false;
vi.mock('../../app/common/shared/setting-defs.js', async (orig) => ({
  ...(await orig()),
  checkIfAllParamsPresent: () => appLiveContext,
}));

const state = {
  builder: {
    server: {[SERVER_TYPES.REMOTE]: {hostname: '10.0.0.1', port: 4723, path: '/wd/hub'}},
    serverType: SERVER_TYPES.REMOTE,
  },
};

const run = async () => {
  const dispatch = vi.fn();
  const result = await SessionBuilderActions.getRunningSessions()(dispatch, () => state);
  return {dispatch, result};
};

describe('SessionBuilder actions #getRunningSessions', function () {
  beforeEach(() => {
    fetchSessionInformation.mockReset();
    appLiveContext = false;
  });
  afterEach(() => vi.restoreAllMocks());

  it('returns the merged sessions and lookupFailed=false when the server answers', async function () {
    fetchSessionInformation.mockImplementation(async ({url}) =>
      url.endsWith('appium/sessions') ? {value: [{id: 's1'}]} : {value: []},
    );
    const {dispatch, result} = await run();
    expect(result).toEqual({sessions: [{id: 's1'}], lookupFailed: false});
    expect(dispatch).toHaveBeenCalledWith({type: 'GET_SESSIONS_DONE', sessions: [{id: 's1'}]});
  });

  it('returns lookupFailed=false with no sessions when only some endpoints fail (Appium 3 has no /sessions)', async function () {
    fetchSessionInformation.mockImplementation(async ({url}) => {
      if (url.endsWith('appium/sessions')) {
        return {value: []};
      }
      throw new Error('404');
    });
    const {result} = await run();
    expect(result).toEqual({sessions: [], lookupFailed: false});
  });

  it('returns lookupFailed=true when every endpoint throws (server unreachable or timed out)', async function () {
    fetchSessionInformation.mockRejectedValue(new Error('TimeoutError'));
    const {result} = await run();
    expect(result).toEqual({sessions: [], lookupFailed: true});
  });

  it('reports lookupFailed when both session-list endpoints fail even though /status answers', async function () {
    fetchSessionInformation.mockImplementation(async ({url}) => {
      if (url.endsWith('/status')) {
        return {value: {ready: true}};
      }
      throw new Error('TimeoutError');
    });
    const {result} = await run();
    expect(result).toEqual({sessions: [], lookupFailed: true});
  });

  it('uses the 30 s request timeout only inside App Live', async function () {
    fetchSessionInformation.mockResolvedValue({value: []});
    await run();
    expect(fetchSessionInformation.mock.calls.every(([p]) => !('timeout' in p))).toBe(true);

    fetchSessionInformation.mockClear();
    appLiveContext = true;
    await run();
    expect(fetchSessionInformation).toHaveBeenCalledTimes(3);
    expect(fetchSessionInformation.mock.calls.every(([p]) => p.timeout === 30000)).toBe(true);
    expect(fetchSessionInformation.mock.calls.map(([p]) => p.url).sort()).toEqual([
      'http://10.0.0.1:4723/wd/hub/appium/sessions',
      'http://10.0.0.1:4723/wd/hub/sessions',
      'http://10.0.0.1:4723/wd/hub/status',
    ]);
  });
});
