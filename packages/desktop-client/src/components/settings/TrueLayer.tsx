import React, { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Input } from '@actual-app/components/input';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import { send } from '@actual-app/core/platform/client/connection';

import { useSyncedPref } from '#hooks/useSyncedPref';

import { SettingsGroup } from './SettingsGroup';
import { SettingsRow } from './SettingsRow';

type TrueLayerConnection = {
  id: string;
  providerId: string;
  fullName: string;
};

export function TrueLayerSettings() {
  const { t } = useTranslation();
  const [clientId, setClientId] = useSyncedPref('truelayer-client-id');
  const [clientSecret, setClientSecret] = useSyncedPref(
    'truelayer-client-secret',
  );
  const [idInput, setIdInput] = useState(clientId || '');
  const [secretInput, setSecretInput] = useState(clientSecret || '');
  const [connections, setConnections] = useState<TrueLayerConnection[]>([]);

  useEffect(() => {
    setIdInput(clientId || '');
    setSecretInput(clientSecret || '');
  }, [clientId, clientSecret]);

  useEffect(() => {
    async function fetchConnections() {
      if (clientId && clientSecret) {
        try {
          const results = await send('truelayer-get-connections');
          setConnections(Array.isArray(results) ? results : []);
        } catch (e) {
          console.error('Failed to fetch TrueLayer connections:', e);
        }
      }
    }
    void fetchConnections();
  }, [clientId, clientSecret]);

  function onSave() {
    setClientId(idInput);
    setClientSecret(secretInput);
  }

  async function onDisconnect(id: string, name: string) {
    if (
      window.confirm(
        t('Are you sure you want to disconnect {{name}}?', { name }),
      )
    ) {
      await send('truelayer-disconnect', { connectionId: id });
      const results = await send('truelayer-get-connections');
      setConnections(Array.isArray(results) ? results : []);
    }
  }

  async function onResetAll() {
    if (
      window.confirm(
        t(
          'Are you sure you want to disconnect ALL TrueLayer bank connections? Your Client ID and Secret will be kept.',
        ),
      )
    ) {
      await send('truelayer-disconnect', { connectionId: 'all' });
      setConnections([]);
    }
  }

  return (
    <SettingsGroup
      title={t('TrueLayer Bank Sync')}
      description={t(
        'Enter your TrueLayer credentials to sync your bank accounts directly from your client. These credentials are synced across your devices.',
      )}
    >
      <SettingsRow
        title={t('Client ID')}
        control={
          <Input
            value={idInput}
            onChangeValue={setIdInput}
            type="text"
            style={{ width: 260 }}
          />
        }
      />
      <SettingsRow
        title={t('Client Secret')}
        control={
          <Input
            value={secretInput}
            onChangeValue={setSecretInput}
            type="password"
            style={{ width: 260 }}
          />
        }
      />
      <SettingsRow
        title={t('Credentials')}
        control={
          <Button variant="primary" onPress={onSave}>
            <Trans>Save</Trans>
          </Button>
        }
      />
      {connections.length > 0 && (
        <SettingsRow
          title={t('Connected banks')}
          description={
            <View style={{ gap: 8, marginTop: 8, width: '100%' }}>
              {connections.map(conn => (
                <View
                  key={conn.id}
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: 8,
                    backgroundColor: theme.tableBackground,
                    borderRadius: 4,
                    border: `1px solid ${theme.tableBorder}`,
                    gap: 10,
                  }}
                >
                  <View>
                    <Text style={{ fontWeight: 'bold' }}>
                      {conn.fullName || conn.providerId}
                    </Text>
                    <Text
                      style={{
                        fontSize: '0.8em',
                        color: theme.pageTextSubdued,
                      }}
                    >
                      {conn.id}
                    </Text>
                  </View>
                  <Button
                    onPress={() =>
                      void onDisconnect(
                        conn.id,
                        conn.fullName || conn.providerId,
                      )
                    }
                  >
                    <Trans>Disconnect</Trans>
                  </Button>
                </View>
              ))}
            </View>
          }
          control={
            <Button onPress={() => void onResetAll()}>
              <Trans>Reset All</Trans>
            </Button>
          }
        />
      )}
    </SettingsGroup>
  );
}
