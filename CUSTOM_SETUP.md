# Custom Actual Budget Fork (`gveeden/actual`)

This fork tracks upstream [`actualbudget/actual`](https://github.com/actualbudget/actual) and layers Gerald's custom widgets and TrueLayer bank sync cleanly on top of upstream `master`.

## Git Remotes & Branch Layout
- `origin` → `git@github.com:actualbudget/actual.git` (upstream)
- `fork` → `git@github.com:gveeden/actual.git` (this fork)
- `fork/archive-old-master` → archived pre-26.12 fork history (`cc3d76af`)
- `fork/master` (local branch `custom-widgets`) → upstream `master` + clean custom commits on top

## Custom Features Included
1. **Future Money widget** (`future-money-card`)
   - `packages/desktop-client/src/components/reports/reports/FutureMoney.tsx`
   - `packages/desktop-client/src/components/reports/reports/FutureMoneyCard.tsx`
   - `packages/desktop-client/src/components/reports/graphs/FutureMoneyGraph.tsx`
   - `packages/desktop-client/src/components/reports/spreadsheets/future-money-spreadsheet.ts`
2. **Comparison widget** (`comparison-card`)
   - `packages/desktop-client/src/components/reports/reports/Comparison.tsx`
   - `packages/desktop-client/src/components/reports/reports/ComparisonCard.tsx`
   - `packages/desktop-client/src/components/reports/spreadsheets/comparison-spreadsheet.ts`
3. **TrueLayer bank sync** (`trueLayer`)
   - Sync server proxy routes (`/truelayer/{exchange,refresh,proxy}`): `packages/sync-server/src/app-truelayer.ts`, mounted in `packages/sync-server/src/app.ts`
   - Backend client & handlers (`truelayer-*`, `trueLayerBatchSync`, `syncAccount`): `packages/loot-core/src/server/accounts/truelayer.ts`, `sync.ts`, `app.ts`, `server-config.ts`
   - Client UI & callback route (`/truelayer/auth_callback`, Settings → General → TrueLayer Bank Sync, Bank Sync provider, link modal): `packages/desktop-client/src/components/TrueLayerCallback.tsx`, `components/modals/TrueLayerExternalMsgModal.tsx`, `components/settings/TrueLayer.tsx`, `hooks/useTrueLayerStatus.ts`, `components/banksync/useBuiltInBankSyncProviders.ts`, `components/modals/SelectLinkedAccountsModal.tsx`, `accounts/mutations.ts`
4. **Sankey**: uses upstream's built-in Sankey report directly (no custom fork needed).

## How to Pull Upstream Updates & Deploy to `hestia`

1. **Rebase onto latest upstream:**
   ```bash
   git fetch origin
   git rebase origin/master
   git push --force-with-lease fork HEAD:master
   ```

2. **Upload source to `hestia` and build image:**
   ```bash
   COPYFILE_DISABLE=1 tar --exclude='.git' --exclude='node_modules' -czf - . \
     | ssh gerald@100.76.40.0 'rm -rf /home/gerald/src/actual-26.12 && mkdir -p /home/gerald/src/actual-26.12 && tar -xzf - -C /home/gerald/src/actual-26.12'
   ssh gerald@100.76.40.0 'cd /home/gerald/src/actual-26.12 && docker build -f sync-server.Dockerfile -t actual-custom:26.12 .'
   ```

3. **ALWAYS test against a throwaway copy first** (Actual DB migrations are forward-only!):
   ```bash
   ssh gerald@100.76.40.0 '
     cp -a /opt/stacks/actual/actual-data /home/gerald/actual-test-data
     docker run -d --name actual-test --user 1000:1000 -p 127.0.0.1:5008:5006 \
       -v /home/gerald/actual-test-data:/data actual-custom:26.12
   '
   ssh -N -L 5008:127.0.0.1:5008 gerald@100.76.40.0
   # Open http://localhost:5008 in an incognito window to verify sync + widgets
   ```

4. **Backup & deploy to production (`/opt/stacks/actual`):**
   ```bash
   ssh gerald@100.76.40.0 '
     /home/gerald/.local/bin/actual-backup.sh
     cp -a /opt/stacks/actual/actual-data /home/gerald/backups/actual-pre-upgrade-$(date +%Y%m%d-%H%M%S)
     cd /opt/stacks/actual && docker compose up -d --force-recreate actual_server
   '
   ```
   *Note:* Keep `user: "1000:1000"` on `actual_server` so `/opt/stacks/actual/actual-data` stays readable by `gerald`'s backup scripts.
