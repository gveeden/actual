import React, { useEffect, useRef } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Paragraph } from '@actual-app/components/paragraph';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';

import { Modal, ModalCloseButton, ModalHeader } from '#components/common/Modal';
import { useSyncedPref } from '#hooks/useSyncedPref';

type TrueLayerExternalMsgModalProps = {
  onSuccess?: () => void;
  onClose?: () => void;
};

export function TrueLayerExternalMsgModal({
  onSuccess,
  onClose,
}: TrueLayerExternalMsgModalProps) {
  const { t } = useTranslation();

  const [clientId] = useSyncedPref('truelayer-client-id');
  const [clientSecret] = useSyncedPref('truelayer-client-secret');
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollingInFlightRef = useRef(false);

  const clearPollingInterval = () => {
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    pollingInFlightRef.current = false;
  };

  useEffect(() => {
    return () => {
      clearPollingInterval();
    };
  }, []);

  const handleClose = () => {
    clearPollingInterval();
    onClose?.();
  };

  const isConfigured = !!clientId && !!clientSecret;

  const onJump = () => {
    const redirectUri = window.location.origin + '/truelayer/auth_callback';
    const state = Math.random().toString(36).substring(7);
    localStorage.setItem('truelayer_auth_state', state);

    const authUrl = new URL('https://auth.truelayer.com/');
    authUrl.searchParams.append('response_type', 'code');
    authUrl.searchParams.append('client_id', clientId || '');
    authUrl.searchParams.append(
      'scope',
      'info accounts balance cards transactions direct_debits standing_orders offline_access',
    );
    authUrl.searchParams.append('redirect_uri', redirectUri);
    authUrl.searchParams.append(
      'providers',
      'uk-ob-all uk-oauth-all uk-cs-all ie-ob-all',
    );
    authUrl.searchParams.append('state', state);
    authUrl.searchParams.append('enable_reselection', 'true');
    authUrl.searchParams.append('enable_account_selection', 'true');

    const startedAt = Date.now();
    window.open(authUrl.toString(), '_blank');

    // Clear any prior polling interval before starting a new one
    clearPollingInterval();

    // Poll until the newly opened callback tab records completion
    intervalRef.current = setInterval(async () => {
      if (pollingInFlightRef.current) return;
      pollingInFlightRef.current = true;
      try {
        const completedRaw = localStorage.getItem('truelayer_auth_completed');
        const completedAt = completedRaw ? Number(completedRaw) : 0;
        if (completedAt >= startedAt) {
          clearPollingInterval();
          onSuccess?.();
        }
      } catch (err) {
        console.error('Error polling TrueLayer status:', err);
      } finally {
        pollingInFlightRef.current = false;
      }
    }, 1000);
  };

  return (
    <Modal
      name="truelayer-external-msg"
      onClose={handleClose}
      containerProps={{ style: { width: '30vw' } }}
    >
      {({ state }) => (
        <>
          <ModalHeader
            title={t('Link Your Bank via TrueLayer')}
            rightContent={<ModalCloseButton onPress={() => state.close()} />}
          />
          <View>
            <Paragraph style={{ fontSize: 15 }}>
              <Trans>
                To link your bank account, you will be redirected to TrueLayer
                to securely authenticate with your bank. Actual will not be able
                to withdraw funds from your accounts.
              </Trans>
            </Paragraph>

            {isConfigured ? (
              <View style={{ marginTop: 20 }}>
                <Button
                  variant="primary"
                  autoFocus
                  style={{
                    padding: '10px 0',
                    fontSize: 15,
                    fontWeight: 600,
                  }}
                  onPress={onJump}
                >
                  <Trans>Link bank in browser</Trans> &rarr;
                </Button>
              </View>
            ) : (
              <View style={{ marginTop: 20 }}>
                <Paragraph style={{ color: theme.errorText }}>
                  <Trans>
                    TrueLayer integration has not yet been configured. You need
                    to set your Client ID and Client Secret in Settings.
                  </Trans>
                </Paragraph>
                <Button
                  variant="primary"
                  onPress={() => {
                    state.close();
                    window.location.hash = '/settings'; // Simplistic jump, though better handled by navigation
                  }}
                >
                  <Trans>Go to Settings</Trans>
                </Button>
              </View>
            )}
          </View>
        </>
      )}
    </Modal>
  );
}
