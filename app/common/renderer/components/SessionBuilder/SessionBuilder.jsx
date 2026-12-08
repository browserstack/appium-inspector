import {IconLink} from '@tabler/icons-react';
import {Badge, Button, Divider, Space, Spin, Tabs} from 'antd';
import _ from 'lodash';
import {useCallback, useEffect, useRef} from 'react';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router';

import {checkIfAllParamsPresent} from '../../../shared/setting-defs.js';
import {BUTTON} from '../../constants/antd-types.js';
import {
  APPIUM_INSPECTOR_VERSION,
  LINKS,
  NORMAL_WINDOW_MESSAGE_EVENT,
  WINDOW_MESSAGE_TARGET_ORIGIN,
} from '../../constants/common.js';
import {
  ADD_CLOUD_PROVIDER_TAB_KEY,
  SERVER_TYPES,
  SESSION_BUILDER_TABS,
} from '../../constants/session-builder.js';
import {openLink} from '../../polyfills.js';
import {
  APPLIVE_SESSION_LOOKUP,
  LOOKUP_STATUS,
  pollForAppLiveSession,
} from '../../utils/applive-session-lookup.js';
import {log} from '../../utils/logger.js';
import AppSettings from './AppSettings/AppSettings.jsx';
import AttachToSession from './AttachToSessionTab/AttachToSession.jsx';
import CapabilityEditor from './CapabilityBuilderTab/CapabilityEditor.jsx';
import SavedCapabilitySets from './SavedCapabilitySetsTab/SavedCapabilitySets.jsx';
import AdvancedServerParams from './ServerDetails/AdvancedServerParams.jsx';
import CloudProviders from './ServerDetails/CloudProviders.jsx';
import CloudProviderSelector from './ServerDetails/CloudProviderSelector.jsx';
import ServerTabCustom from './ServerDetails/ServerTabCustom.jsx';
import styles from './SessionBuilder.module.css';

// There are 3 possible cases for an empty capability set:
// * Default Inspector state, which has 1 predefined capability without name or value
// * User-modified state with all capabilities manually removed (empty list)
// * null, if attachSessId is provided
const isCapabilitySetEmpty = (caps) =>
  _.isEmpty(caps) || (caps.length === 1 && !('name' in caps[0]) && !('value' in caps[0]));

// Tell App Live how the session lookup is going, so a stuck panel reports why it is stuck.
const postLookupStatus = (status, {attempts, elapsedMs, final}) => {
  window.parent.postMessage(
    {
      type: NORMAL_WINDOW_MESSAGE_EVENT,
      data: 'sessionLookupStatus',
      status,
      attempts,
      elapsedMs,
      final,
      sessionId: window.AppLiveSessionId,
    },
    WINDOW_MESSAGE_TARGET_ORIGIN,
  );
};

const Session = (props) => {
  const {
    tabKey,
    switchTabs,
    serverType,
    server,
    visibleProviders = [],
    caps,
    capsUUID,
    capsName,
    isCapsDirty,
    isEditingDesiredCaps,
    requestSaveAsModal,
    saveSession,
    newSession,
    savedSessions,
    newSessionLoading,
    attachSessId,
    runningAppiumSessions = [],
    setLocalServerParams,
    getSavedSessions,
    setSavedServerParams,
    initFromSessionFile,
    setVisibleProviders,
    bindWindowClose,
    initFromQueryString,
    setPortFromUrl,
    getRunningSessions,
    showError,
  } = props;

  const navigate = useNavigate();
  const {t} = useTranslation();
  const hasAutoAttachedRef = useRef(false);
  const lookupStatsRef = useRef({attempts: 0, elapsedMs: 0});
  // restarts the lookup after a failed attach while the budget lasts; null once unmounted
  const restartLookupRef = useRef(null);
  const attachFailuresRef = useRef(0);

  const isAttaching = tabKey === 'attach';

  const handleSelectServerTab = async (tab) => {
    const {changeServerType, addCloudProvider} = props;
    if (tab === ADD_CLOUD_PROVIDER_TAB_KEY) {
      addCloudProvider();
      return;
    }
    await changeServerType(tab);
  };

  const loadNewSession = useCallback(
    async (caps, attachSessId = null) => {
      if (isCapabilitySetEmpty(caps) && !attachSessId) {
        return showError(new Error(t('noCapsFound', {url: LINKS.ADD_CAPS_DOCS})), {secs: 0});
      }
      if (await newSession(_.cloneDeep(caps), attachSessId)) {
        navigate('/inspector', {replace: true});
        window.parent.postMessage(
          {
            type: NORMAL_WINDOW_MESSAGE_EVENT,
            data: 'sessionEstablished',
            sessionId: window.AppLiveSessionId,
            lookupAttempts: lookupStatsRef.current.attempts,
            lookupMs: lookupStatsRef.current.elapsedMs,
          },
          WINDOW_MESSAGE_TARGET_ORIGIN,
        );
        return true;
      }
      return false;
    },
    [navigate, newSession, showError, t],
  );

  useEffect(() => {
    (async () => {
      try {
        bindWindowClose();
        switchTabs(SESSION_BUILDER_TABS.ATTACH_TO_SESSION);
        await getSavedSessions();
        await setVisibleProviders();
        await setSavedServerParams();
        await setLocalServerParams();
        await setPortFromUrl();
        initFromQueryString(loadNewSession);
        await initFromSessionFile();
      } catch (e) {
        log.error(e);
      }
    })();
  }, [
    // none of these will actually change, since they are coming from Redux
    bindWindowClose,
    getSavedSessions,
    initFromQueryString,
    initFromSessionFile,
    loadNewSession,
    setLocalServerParams,
    setPortFromUrl,
    setSavedServerParams,
    setVisibleProviders,
    switchTabs,
  ]);

  // On mount: if AppLive URL params are present, keep looking for the running session until
  // exactly one appears (the device's Appium session can still be starting), then auto-attach below
  useEffect(() => {
    if (!checkIfAllParamsPresent()) {
      return undefined;
    }
    const startedAt = Date.now();
    let cancel = () => {};
    const start = (firstDelayMs) => {
      cancel = pollForAppLiveSession({
        firstDelayMs,
        lookup: getRunningSessions,
        isDone: () => hasAutoAttachedRef.current,
        maxMs: Math.max(0, APPLIVE_SESSION_LOOKUP.MAX_MS - (Date.now() - startedAt)),
        onAttempt: (stats) => {
          lookupStatsRef.current = stats;
        },
        onStatus: postLookupStatus,
      });
    };
    restartLookupRef.current = () => {
      if (Date.now() - startedAt >= APPLIVE_SESSION_LOOKUP.MAX_MS) {
        return false;
      }
      cancel();
      start(APPLIVE_SESSION_LOOKUP.INTERVAL_MS);
      return true;
    };
    start(100);
    return () => {
      restartLookupRef.current = null;
      cancel();
    };
  }, [getRunningSessions]);

  // Auto-attach: when exactly 1 session is found by the lookup above, attach automatically
  useEffect(() => {
    // Deduplicate by session ID — fetchAllSessions merges 3 endpoints so the same
    // session can appear multiple times (e.g. both /appium/sessions and /sessions on Appium 1.x)
    const uniqueSessions = [...new Map(runningAppiumSessions.map((s) => [s.id, s])).values()];
    if (!hasAutoAttachedRef.current && checkIfAllParamsPresent() && uniqueSessions.length === 1) {
      hasAutoAttachedRef.current = true;
      (async () => {
        let attached = false;
        try {
          attached = await loadNewSession(null, uniqueSessions[0].id);
        } catch (e) {
          log.error(e);
        }
        if (attached) {
          return;
        }
        attachFailuresRef.current += 1;
        // a transient attach failure gets another try (up to 3 in all) while the lookup budget lasts
        hasAutoAttachedRef.current = false;
        const retrying =
          attachFailuresRef.current < APPLIVE_SESSION_LOOKUP.MAX_ATTACH_ATTEMPTS &&
          !!restartLookupRef.current &&
          restartLookupRef.current();
        if (!retrying) {
          hasAutoAttachedRef.current = true;
        }
        postLookupStatus(LOOKUP_STATUS.ATTACH_FAILED, {...lookupStatsRef.current, final: !retrying});
      })();
    }
  }, [loadNewSession, runningAppiumSessions]);

  return [
    <Spin size="large" spinning={!!newSessionLoading} key="main">
      <div className={styles.sessionContainer}>
        <div className={styles.sessionHeader}>
          <Tabs
            activeKey={serverType}
            onChange={(tab) => handleSelectServerTab(tab)}
            className={styles.serverTabs}
            items={[
              {
                label: t('Appium Server'),
                key: SERVER_TYPES.REMOTE,
                children: <ServerTabCustom {...props} />,
              },
              ..._(visibleProviders).map((providerName) => {
                const provider = CloudProviders[providerName];
                if (!provider) {
                  return true;
                }
                return {
                  label: <div>{provider.tabhead()}</div>,
                  key: providerName,
                  children: provider.tab(props),
                };
              }),
              {
                label: <span className="addCloudProviderTab">{t('Select Cloud Providers')}</span>,
                key: ADD_CLOUD_PROVIDER_TAB_KEY,
              },
            ].filter((tab) => tab.key === SERVER_TYPES.REMOTE)}
          />
          <AppSettings />
        </div>
        <AdvancedServerParams {...props} />
        <Tabs
          activeKey={tabKey}
          onChange={switchTabs}
          className={styles.scrollingTabCont}
          items={[
            {
              label: t('Capability Builder'),
              key: SESSION_BUILDER_TABS.CAPS_BUILDER,
              className: styles.scrollingTab,
              children: <CapabilityEditor {...props} />,
            },
            {
              label: (
                <span>
                  {t('Saved Capability Sets')}{' '}
                  <Badge count={savedSessions.length} offset={[0, -3]} />
                </span>
              ),
              key: SESSION_BUILDER_TABS.SAVED_CAPS,
              className: styles.scrollingTab,
              children: <SavedCapabilitySets {...props} />,
            },
            {
              label: t('Attach to Session'),
              key: SESSION_BUILDER_TABS.ATTACH_TO_SESSION,
              className: styles.scrollingTab,
              children: <AttachToSession {...props} />,
            },
          ].filter((tab) => tab.key === SESSION_BUILDER_TABS.ATTACH_TO_SESSION)}
        />
        <Divider />
        <div className={styles.sessionFooter}>
          <Button
            type="link"
            className={styles.desiredCapsLink}
            icon={<IconLink size={16} />}
            onClick={() =>
              openLink(`https://github.com/appium/appium-inspector/releases/tag/v${APPIUM_INSPECTOR_VERSION}`)
            }
          >
            {`Appium Inspector v${APPIUM_INSPECTOR_VERSION}`}
          </Button>
          {!isAttaching && (
            <Space.Compact>
              {capsUUID && (
                <Button
                  onClick={() =>
                    saveSession({server, serverType, caps, name: capsName, uuid: capsUUID})
                  }
                  disabled={!isCapsDirty || isEditingDesiredCaps}
                >
                  {t('Save')}
                </Button>
              )}
              <Button onClick={requestSaveAsModal} disabled={isEditingDesiredCaps}>
                {t('saveAs')}
              </Button>
            </Space.Compact>
          )}
          {!isAttaching && (
            <Button
              type={BUTTON.PRIMARY}
              id="btnStartSession"
              disabled={isEditingDesiredCaps}
              onClick={() => loadNewSession(caps)}
              className={styles.startSessionBtn}
            >
              {t('startSession')}
            </Button>
          )}
          {isAttaching && (
            <Button
              type={BUTTON.PRIMARY}
              disabled={!attachSessId}
              onClick={() => loadNewSession(null, attachSessId)}
            >
              {t('attachToSession')}
            </Button>
          )}
        </div>
      </div>
    </Spin>,
    <CloudProviderSelector key="CloudProviderSelector" {...props} />,
  ];
};

export default Session;
