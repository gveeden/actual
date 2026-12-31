import * as db from '#server/db';
import { logger } from '#platform/server/log';
import { post } from '#server/post';
import { getServer } from '#server/server-config';

const BASE_URL = 'https://api.truelayer.com/data/v1';
const AUTH_URL = 'https://auth.truelayer.com/connect/token';
const NETWORK_TIMEOUT = 30000;
const ASYNC_POLL_INTERVAL_MS = 1500;
const ASYNC_MAX_POLL_ATTEMPTS = 20;

const inFlightRefreshes = new Map<string, Promise<string | null>>();

export type TrueLayerMe = {
  credentials_id: string;
  client_id: string;
  provider: {
    display_name: string;
    provider_id: string;
    logo_uri?: string;
  };
};

export type TrueLayerAccount = {
  update_timestamp: string;
  account_id: string;
  account_type: 'TRANSACTION' | 'SAVINGS' | 'BUSINESS_TRANSACTION' | 'BUSINESS_SAVINGS';
  currency: string;
  display_name: string;
  account_number: {
    number?: string;
    sort_code?: string;
    swift_bic?: string;
    iban?: string;
    routing_number?: string;
    bsb?: string;
  };
  provider: {
    provider_id: string;
  };
};

export type TrueLayerCard = {
  account_id: string;
  card_network: string;
  card_type: string;
  currency: string;
  display_name: string;
  partial_card_number: string;
  name_on_card: string;
  valid_from?: string;
  valid_to?: string;
  update_timestamp: string;
  provider: {
    provider_id: string;
  };
};

export type TrueLayerTransaction = {
  transaction_id: string;
  normalised_provider_transaction_id?: string;
  provider_transaction_id?: string;
  timestamp: string;
  description: string;
  amount: number;
  currency: string;
  transaction_type: 'DEBIT' | 'CREDIT';
  transaction_category: string;
  transaction_classification: string[];
  merchant_name?: string;
  running_balance?: {
    amount?: number;
    currency?: string;
  };
  meta?: {
    provider_transaction_category?: string;
    provider_reference?: string;
    provider_merchant_name?: string;
    provider_category?: string;
    address?: string;
    provider_id?: string;
    counter_party_preferred_name?: string;
    counter_party_iban?: string;
    user_comments?: string;
    debtor_account_name?: string;
    provider_source?: string;
  };
};

export class TrueLayerError extends Error {
  status?: number;
  code?: string;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const AUTH_ERROR_PATTERN =
  /\b(401|403|unauthorized|invalid_token|access_denied|expired_token|token[\s_-]?expired)\b/i;

function isAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }

  const record = err as Record<string, unknown>;
  if (
    record.status === 401 ||
    record.status === 403 ||
    record.statusCode === 401 ||
    record.statusCode === 403
  ) {
    return true;
  }

  for (const field of [record.reason, record.message, record.code, record.error]) {
    if (typeof field === 'string' && AUTH_ERROR_PATTERN.test(field)) {
      return true;
    }
  }

  return false;
}

type TrueLayerAsyncPendingResponse = {
  results_uri: string;
  status?: string;
  task_id?: string;
};

function isAsyncPendingPayload(
  result: unknown,
): result is TrueLayerAsyncPendingResponse {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return false;
  }
  const record = result as Record<string, unknown>;
  if (
    typeof record.results_uri !== 'string' ||
    record.results_uri.length === 0 ||
    Array.isArray(record.results)
  ) {
    return false;
  }
  if (record.status == null) {
    return true;
  }
  const status = String(record.status).toLowerCase();
  return status === 'queued' || status === 'running' || status === 'pending';
}

type TrueLayerErrorPayload = {
  error?: string;
  error_description?: string;
  status?: number | string;
};

function isErrorPayload(result: unknown): result is TrueLayerErrorPayload {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return false;
  }
  const record = result as Record<string, unknown>;
  if (typeof record.error === 'string' && record.error.length > 0) {
    return true;
  }
  if (
    typeof record.status === 'string' &&
    record.status.toLowerCase() === 'failed'
  ) {
    return true;
  }
  return false;
}

function resolveResultsUri(resultsUri: string): string {
  if (/^https?:\/\//i.test(resultsUri)) {
    return resultsUri;
  }
  return new URL(resultsUri, BASE_URL).toString();
}

async function pollAsyncResults<T>(
  initialResultsUri: string,
  accessToken: string,
  connectionId?: string,
): Promise<T> {
  let pollUrl = resolveResultsUri(initialResultsUri);

  for (let attempt = 1; attempt <= ASYNC_MAX_POLL_ATTEMPTS; attempt++) {
    await delay(ASYNC_POLL_INTERVAL_MS);
    logger.info(
      `Polling TrueLayer async results (attempt ${attempt}/${ASYNC_MAX_POLL_ATTEMPTS}) for ${connectionId || 'default'}: ${pollUrl}`,
    );

    const currentToken = (await getTrueLayerToken(connectionId)) || accessToken;
    const pollResult = await request<T>(
      pollUrl,
      { method: 'GET' },
      currentToken,
      connectionId,
      false,
      true,
    );

    if (isAsyncPendingPayload(pollResult)) {
      pollUrl = resolveResultsUri(pollResult.results_uri);
      continue;
    }

    return pollResult;
  }

  throw new TrueLayerError(
    `TrueLayer async request timed out waiting for results after ${ASYNC_MAX_POLL_ATTEMPTS} attempts`,
    504,
    'ASYNC_TIMEOUT',
  );
}

async function request<T>(
  url: string,
  options: RequestInit,
  accessToken: string,
  connectionId?: string,
  isRetry = false,
  isPoll = false,
): Promise<T> {
  const server = getServer();
  if (!server) {
    throw new Error('Server not configured');
  }

  logger.info(
    `[v2] TrueLayer proxy request for connection ${connectionId || 'default'} to ${url}`,
  );

  let result: unknown;
  try {
    result = await post(
      server.TRUELAYER_SERVER + '/proxy',
      {
        url,
        method: options.method || 'GET',
        body: options.body,
        token: accessToken,
      },
      {},
      NETWORK_TIMEOUT,
    );
  } catch (err: unknown) {
    if (isAuthError(err) && !isRetry) {
      // Token expired or access denied, attempt refresh
      logger.info(
        `TrueLayer request failed with auth error for ${connectionId || 'default'}, attempting to refresh token...`,
      );
      const newToken = await refreshTrueLayerToken(connectionId);
      if (newToken) {
        return request<T>(url, options, newToken, connectionId, true, isPoll);
      }
    }
    throw err;
  }

  logger.info(
    `TrueLayer proxy request to ${url} returned: ${JSON.stringify(result)}`,
  );

  if (isErrorPayload(result)) {
    if (isAuthError(result) && !isRetry) {
      logger.info(
        `TrueLayer returned auth error payload for ${connectionId || 'default'}, attempting to refresh token...`,
      );
      const newToken = await refreshTrueLayerToken(connectionId);
      if (newToken) {
        return request<T>(url, options, newToken, connectionId, true, isPoll);
      }
    }
    const statusNum =
      typeof result.status === 'number' ? result.status : undefined;
    throw new TrueLayerError(
      result.error_description || result.error || 'TrueLayer request failed',
      statusNum,
      result.error,
    );
  }

  if (!isPoll && isAsyncPendingPayload(result)) {
    logger.info(
      `TrueLayer returned async status (${result.status || 'pending'}) for ${url}; polling ${result.results_uri}`,
    );
    return pollAsyncResults<T>(result.results_uri, accessToken, connectionId);
  }

  return result as T;
}

export async function getConnections(): Promise<string[]> {
  const row = await db.first<{ value: string }>(
    "SELECT value FROM preferences WHERE id = 'truelayer-all-connections'",
  );
  if (!row?.value) {
    // Migration: check if legacy token exists
    const legacyToken = await db.first(
      "SELECT value FROM preferences WHERE id = 'truelayer-access-token'",
    );
    return legacyToken ? ['legacy'] : [];
  }
  try {
    return JSON.parse(row.value);
  } catch (e) {
    return [];
  }
}

export async function addConnection(connectionId: string): Promise<void> {
  const connections = await getConnections();
  if (!connections.includes(connectionId)) {
    connections.push(connectionId);
    await db.update('preferences', {
      id: 'truelayer-all-connections',
      value: JSON.stringify(connections),
    });
  }
}

export async function removeConnection(connectionId: string): Promise<void> {
  const connections = await getConnections();
  const updatedConnections = connections.filter(id => id !== connectionId);
  await db.update('preferences', {
    id: 'truelayer-all-connections',
    value: JSON.stringify(updatedConnections),
  });

  const suffix = getPrefSuffix(connectionId);
  await db.update('preferences', { id: `truelayer-access-token${suffix}`, value: null });
  await db.update('preferences', { id: `truelayer-refresh-token${suffix}`, value: null });
  await db.update('preferences', { id: `truelayer-expires-at${suffix}`, value: null });
}

export function getPrefSuffix(connectionId?: string) {
  if (!connectionId || connectionId === 'legacy') return '';
  // Sanitize ID for use in preference keys (remove slashes, equals, etc)
  return `-${connectionId.replace(/[^a-zA-Z0-9]/g, '')}`;
}

export async function refreshTrueLayerToken(
  connectionId?: string,
): Promise<string | null> {
  const suffix = getPrefSuffix(connectionId);
  const lockKey = suffix || 'legacy';

  const existingRefresh = inFlightRefreshes.get(lockKey);
  if (existingRefresh) {
    logger.info(
      `Joining in-flight TrueLayer token refresh for ${connectionId || 'default'}...`,
    );
    return existingRefresh;
  }

  const refreshPromise = (async (): Promise<string | null> => {
    const clientIdRow = await db.first<{ value: string }>(
      "SELECT value FROM preferences WHERE id = 'truelayer-client-id'",
    );
    const clientSecretRow = await db.first<{ value: string }>(
      "SELECT value FROM preferences WHERE id = 'truelayer-client-secret'",
    );
    const refreshTokenRow = await db.first<{ value: string }>(
      `SELECT value FROM preferences WHERE id = 'truelayer-refresh-token${suffix}'`,
    );

    const clientId = clientIdRow?.value;
    const clientSecret = clientSecretRow?.value;
    let refreshToken = refreshTokenRow?.value;

    // Auto-repair: If sanitized key missing, check for unsanitized key
    if (!refreshToken && connectionId && connectionId !== 'legacy') {
      const rawRow = await db.first<{ value: string }>(
        `SELECT value FROM preferences WHERE id = 'truelayer-refresh-token-${connectionId}'`,
      );
      if (rawRow?.value) {
        refreshToken = rawRow.value;
        logger.info(`Auto-repairing TrueLayer refresh token key for ${connectionId}`);
      }
    }

    if (!clientId || !clientSecret || !refreshToken) {
      logger.warn(
        `TrueLayer secrets or refresh token not configured for ${connectionId || 'default'} (key suffix: ${suffix}).`,
      );
      return null;
    }

    const server = getServer();
    if (!server) {
      throw new Error('Server not configured');
    }

    try {
      const data = (await post(
        server.TRUELAYER_SERVER + '/refresh',
        {
          clientId,
          clientSecret,
          refreshToken,
        },
        {},
        NETWORK_TIMEOUT,
      )) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };

      if (!data?.access_token) {
        logger.error(
          `TrueLayer refresh response missing access_token for ${connectionId || 'default'}.`,
        );
        return null;
      }

      const { access_token, refresh_token, expires_in } = data;
      const expiresInSeconds =
        typeof expires_in === 'number' &&
        Number.isFinite(expires_in) &&
        expires_in > 0
          ? expires_in
          : 3600;
      const expiresAt = Date.now() + expiresInSeconds * 1000;

      await db.update('preferences', {
        id: `truelayer-access-token${suffix}`,
        value: access_token,
      });
      if (refresh_token) {
        await db.update('preferences', {
          id: `truelayer-refresh-token${suffix}`,
          value: refresh_token,
        });
      }
      await db.update('preferences', {
        id: `truelayer-expires-at${suffix}`,
        value: expiresAt.toString(),
      });

      return access_token;
    } catch (err: unknown) {
      logger.error(
        `Unexpected error during TrueLayer refresh for ${connectionId || 'default'}:`,
        err,
      );
      return null;
    }
  })();

  inFlightRefreshes.set(lockKey, refreshPromise);
  try {
    return await refreshPromise;
  } finally {
    inFlightRefreshes.delete(lockKey);
  }
}

export async function getTrueLayerToken(
  connectionId?: string,
): Promise<string | null> {
  const suffix = getPrefSuffix(connectionId);
  const expiresAtRow = await db.first<{ value: string }>(
    `SELECT value FROM preferences WHERE id = 'truelayer-expires-at${suffix}'`,
  );
  let expiresAtStr = expiresAtRow?.value;

  // Auto-repair check
  if (!expiresAtStr && connectionId && connectionId !== 'legacy') {
    const rawRow = await db.first<{ value: string }>(
      `SELECT value FROM preferences WHERE id = 'truelayer-expires-at-${connectionId}'`,
    );
    expiresAtStr = rawRow?.value;
  }

  const parsedExpiresAt = expiresAtStr ? parseInt(expiresAtStr, 10) : 0;
  const expiresAt = Number.isFinite(parsedExpiresAt) ? parsedExpiresAt : 0;

  if (Date.now() >= expiresAt - 60000) {
    // Refresh if within 1 minute of expiring
    logger.info(
      `TrueLayer token proactively refreshing for ${connectionId || 'default'}...`,
    );
    return refreshTrueLayerToken(connectionId);
  }

  const accessTokenRow = await db.first<{ value: string }>(
    `SELECT value FROM preferences WHERE id = 'truelayer-access-token${suffix}'`,
  );
  let accessToken = accessTokenRow?.value;

  // Auto-repair check
  if (!accessToken && connectionId && connectionId !== 'legacy') {
    const rawRow = await db.first<{ value: string }>(
      `SELECT value FROM preferences WHERE id = 'truelayer-access-token-${connectionId}'`,
    );
    accessToken = rawRow?.value;
  }

  if (!accessToken) {
    logger.info(
      `TrueLayer access token missing for ${connectionId || 'default'}, attempting refresh...`,
    );
    return refreshTrueLayerToken(connectionId);
  }

  return accessToken;
}

export async function getMe(connectionId?: string): Promise<TrueLayerMe> {
  const token = await getTrueLayerToken(connectionId);
  if (!token) throw new Error('No access token');

  const res = await request<{ results: TrueLayerMe[] }>(
    `${BASE_URL}/me`,
    { method: 'GET' },
    token,
    connectionId,
  );
  return res.results[0];
}

export async function listAccounts(
  connectionId?: string,
): Promise<TrueLayerAccount[]> {
  const token = await getTrueLayerToken(connectionId);
  if (!token) throw new Error('No access token');

  const res = await request<{ results: TrueLayerAccount[] }>(
    `${BASE_URL}/accounts`,
    { method: 'GET' },
    token,
    connectionId,
  );
  return res.results;
}

export async function listCards(
  connectionId?: string,
): Promise<TrueLayerCard[]> {
  const token = await getTrueLayerToken(connectionId);
  if (!token) throw new Error('No access token');

  const res = await request<{ results: TrueLayerCard[] }>(
    `${BASE_URL}/cards`,
    { method: 'GET' },
    token,
    connectionId,
  );
  return res.results;
}

export type TrueLayerBalance = {
  currency: string;
  available: number;
  current: number;
  overdraft?: number;
  update_timestamp: string;
};

export async function getAccountBalance(
  accountId: string,
  connectionId?: string,
): Promise<TrueLayerBalance> {
  const token = await getTrueLayerToken(connectionId);
  if (!token) throw new Error('No access token');

  const res = await request<{ results: TrueLayerBalance[] }>(
    `${BASE_URL}/accounts/${accountId}/balance`,
    { method: 'GET' },
    token,
    connectionId,
  );
  return res.results[0];
}

export async function getCardBalance(
  cardId: string,
  connectionId?: string,
): Promise<TrueLayerBalance> {
  const token = await getTrueLayerToken(connectionId);
  if (!token) throw new Error('No access token');

  const res = await request<{ results: TrueLayerBalance[] }>(
    `${BASE_URL}/cards/${cardId}/balance`,
    { method: 'GET' },
    token,
    connectionId,
  );
  return res.results[0];
}

function buildTransactionsUrl(basePath: string, from?: string): string {
  const url = new URL(basePath);
  if (from) {
    url.searchParams.append('from', from);
  }
  return url.toString();
}

function extractTransactionsResults(
  payload: unknown,
  accountId: string,
): TrueLayerTransaction[] {
  if (Array.isArray(payload)) {
    return payload as TrueLayerTransaction[];
  }
  if (
    payload &&
    typeof payload === 'object' &&
    Array.isArray((payload as { results?: unknown }).results)
  ) {
    return (payload as { results: TrueLayerTransaction[] }).results;
  }
  throw new TrueLayerError(
    `Unexpected TrueLayer transactions response for account ${accountId}: missing results array`,
    undefined,
    'INVALID_RESPONSE',
  );
}

export async function getAccountTransactions(
  accountId: string,
  from?: string,
  connectionId?: string,
): Promise<TrueLayerTransaction[]> {
  const token = await getTrueLayerToken(connectionId);
  if (!token) throw new Error('No access token');

  const res = await request<{ results: TrueLayerTransaction[] }>(
    buildTransactionsUrl(`${BASE_URL}/accounts/${accountId}/transactions`, from),
    { method: 'GET' },
    token,
    connectionId,
  );
  return extractTransactionsResults(res, accountId);
}

export async function getCardTransactions(
  cardId: string,
  from?: string,
  connectionId?: string,
): Promise<TrueLayerTransaction[]> {
  const token = await getTrueLayerToken(connectionId);
  if (!token) throw new Error('No access token');

  const res = await request<{ results: TrueLayerTransaction[] }>(
    buildTransactionsUrl(`${BASE_URL}/cards/${cardId}/transactions`, from),
    { method: 'GET' },
    token,
    connectionId,
  );
  return extractTransactionsResults(res, cardId);
}

export async function downloadTrueLayerTransactions(
  accountId: string,
  from?: string,
  connectionId?: string,
) {
  const [type, id] = accountId.split(':');
  const isCard = type === 'card';
  const resource = isCard ? 'cards' : 'accounts';

  const token = await getTrueLayerToken(connectionId);
  if (!token) throw new Error('No access token');

  const transactionsUrl = buildTransactionsUrl(
    `${BASE_URL}/${resource}/${id}/transactions`,
    from,
  );
  const balanceUrl = `${BASE_URL}/${resource}/${id}/balance`;

  const [transactionsResponse, balance] = await Promise.all([
    request<{ results: TrueLayerTransaction[] }>(
      transactionsUrl,
      { method: 'GET' },
      token,
      connectionId,
    ),
    request<{ results: { current: number }[] }>(
      balanceUrl,
      { method: 'GET' },
      token,
      connectionId,
    ).catch(err => {
      logger.error(
        `TrueLayer balance request failed for ${isCard ? 'card' : 'account'} ${id}:`,
        err,
      );
      return { results: [] };
    }),
  ]);

  const truelayerTransactions = extractTransactionsResults(
    transactionsResponse,
    id,
  );

  const currentBalance =
    (balance as { results?: { current?: number }[] })?.results?.[0]?.current ??
    (Array.isArray(balance)
      ? (balance as { current?: number }[])[0]?.current
      : undefined) ??
    0;

  const mappedTransactions = truelayerTransactions.map(t => {
    const amount =
      t.transaction_type === 'DEBIT' ? -Math.abs(t.amount) : Math.abs(t.amount);
    return {
      transactionId: t.transaction_id,
      date: t.timestamp.split('T')[0],
      payeeName: t.merchant_name || t.description,
      notes: t.description,
      amount,
      transactionAmount: { amount },
      booked: true,
    };
  });

  logger.info(
    `downloadTrueLayerTransactions: Fetched ${mappedTransactions.length} transactions for account ${id} starting from ${from}. Current Balance: ${currentBalance}`,
  );

  return {
    transactions: mappedTransactions,
    balances: [],
    startingBalance: Math.round(currentBalance * 100),
  };
}
