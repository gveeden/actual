import express from 'express';

import { requestLoggerMiddleware } from '#util/middlewares';

const app = express();
app.use(requestLoggerMiddleware);
app.use(express.json());

app.post('/exchange', async (req, res) => {
  const { code, redirectUri, clientId, clientSecret } = req.body as {
    code?: string;
    redirectUri?: string;
    clientId?: string;
    clientSecret?: string;
  };
  console.log(
    '[TrueLayer Server] Starting exchange for code:',
    code?.substring(0, 10) + '...',
  );
  try {
    const response = await fetch('https://auth.truelayer.com/connect/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId ?? '',
        client_secret: clientSecret ?? '',
        redirect_uri: redirectUri ?? '',
        code: code ?? '',
      }),
    });
    const data = (await response.json()) as {
      error?: string;
      error_description?: string;
    };
    if (!response.ok) {
      console.error('[TrueLayer Server] Exchange failed:', {
        status: response.status,
        data,
      });
      return res.send({
        status: 'error',
        reason: data.error_description || data.error || 'Exchange failed',
        data,
      });
    }
    console.log('[TrueLayer Server] Exchange successful');
    res.send({ status: 'ok', data });
  } catch (err) {
    console.error('[TrueLayer Server] Unexpected error:', err);
    res.send({
      status: 'error',
      reason: err instanceof Error ? err.message : String(err),
    });
  }
});

app.post('/refresh', async (req, res) => {
  const { clientId, clientSecret, refreshToken } = req.body as {
    clientId?: string;
    clientSecret?: string;
    refreshToken?: string;
  };
  console.log('[TrueLayer Server] Refreshing token...');
  try {
    const response = await fetch('https://auth.truelayer.com/connect/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId ?? '',
        client_secret: clientSecret ?? '',
        refresh_token: refreshToken ?? '',
      }),
    });
    const data = (await response.json()) as {
      error?: string;
      error_description?: string;
    };
    if (!response.ok) {
      console.error('[TrueLayer Server] Refresh failed:', {
        status: response.status,
        data,
      });
      return res.send({
        status: 'error',
        reason: data.error_description || data.error || 'Refresh failed',
        data,
      });
    }
    console.log('[TrueLayer Server] Refresh successful');
    res.send({ status: 'ok', data });
  } catch (err) {
    console.error('[TrueLayer Server] Unexpected error:', err);
    res.send({
      status: 'error',
      reason: err instanceof Error ? err.message : String(err),
    });
  }
});

app.post('/proxy', async (req, res) => {
  const { url, method, body, token } = req.body as {
    url?: string;
    method?: string;
    body?: unknown;
    token?: string;
  };
  if (!url) {
    return res.send({ status: 'error', reason: 'Missing url' });
  }
  console.log(`[TrueLayer Server] Proxying ${method || 'GET'} to ${url}`);
  try {
    const response = await fetch(url, {
      method: method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token ?? ''}`,
      },
      body: body
        ? typeof body === 'string'
          ? body
          : JSON.stringify(body)
        : undefined,
    });
    const responseText = await response.text();
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(responseText) as Record<string, unknown>;
    } catch {
      data = { text: responseText };
    }
    if (!response.ok) {
      console.error('[TrueLayer Server] Proxy request failed:', {
        status: response.status,
        url,
        data,
      });
      return res.send({
        status: 'error',
        reason:
          (typeof data.error_description === 'string' &&
            data.error_description) ||
          (typeof data.error === 'string' && data.error) ||
          'Proxy request failed',
        data,
      });
    }
    res.send({ status: 'ok', data });
  } catch (err) {
    console.error('[TrueLayer Server] Proxy exception:', err);
    res.send({
      status: 'error',
      reason: err instanceof Error ? err.message : String(err),
    });
  }
});

export { app as handlers };
