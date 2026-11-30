import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import * as SessionBuilderActions from '../../app/common/renderer/actions/SessionBuilder.js';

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
// Force AA-dashboard mode so initAaDashboardSession runs its BrowserStack branch.
vi.mock('../../app/common/shared/setting-defs.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isAaDashboard: vi.fn(() => true),
  };
});

describe('SessionBuilder actions', function () {
  describe('#initAaDashboardSession', function () {
    let mockDispatch, mockGetState, mockLoadNewSession, originalWindow;

    beforeEach(() => {
      mockDispatch = vi.fn();
      mockGetState = vi.fn(() => ({builder: {serverType: 'browserstack'}}));
      mockLoadNewSession = vi.fn(() => Promise.resolve());
      originalWindow = global.window;
      global.window = {
        location: {
          href:
            'https://app-automate.browserstack.com/appium-inspector/' +
            '?username=u1&accessKey=k1&session_id=s123&source=aa_dashboard',
        },
      };
    });

    afterEach(() => {
      global.window = originalWindow;
      vi.restoreAllMocks();
    });

    it('auto-attaches on first load, then preselects the session for one-click re-attach after a detach', async function () {
      // First mount: configure BrowserStack creds and auto-attach to the embedded session.
      await SessionBuilderActions.initAaDashboardSession(mockLoadNewSession)(mockDispatch, mockGetState);

      expect(mockDispatch).toHaveBeenCalledWith({
        type: SessionBuilderActions.CHANGE_SERVER_TYPE,
        serverType: 'browserstack',
      });
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({type: SessionBuilderActions.SET_SERVER_PARAM, name: 'username', value: 'u1'}),
      );
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({type: SessionBuilderActions.SET_SERVER_PARAM, name: 'accessKey', value: 'k1'}),
      );
      expect(mockLoadNewSession).toHaveBeenCalledWith(null, 's123');
      expect(mockDispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({type: SessionBuilderActions.SET_ATTACH_SESS_ID}),
      );

      mockDispatch.mockClear();
      mockLoadNewSession.mockClear();

      // Second mount (returning to the builder after a manual detach): re-configure the creds,
      // do NOT auto-attach, and preselect the session so the user re-attaches in one click.
      await SessionBuilderActions.initAaDashboardSession(mockLoadNewSession)(mockDispatch, mockGetState);

      expect(mockDispatch).toHaveBeenCalledWith({
        type: SessionBuilderActions.CHANGE_SERVER_TYPE,
        serverType: 'browserstack',
      });
      expect(mockDispatch).toHaveBeenCalledWith({
        type: SessionBuilderActions.SET_ATTACH_SESS_ID,
        attachSessId: 's123',
      });
      expect(mockLoadNewSession).not.toHaveBeenCalled();
    });
  });
});
