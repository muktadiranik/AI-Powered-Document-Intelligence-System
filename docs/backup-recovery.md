# Backup, restore and recovery

## Local encrypted snapshot

`ops:backup` is a **local Compose** quiescent backup. It drains/stops API, workers,
processor and web, stops MinIO, takes a PostgreSQL custom-format dump and a raw
MinIO volume archive, then restarts the original services in `finally`. It never
overwrites a database or deletes the source volume. Stop external writers as well;
the script cannot quiesce clients outside this Compose project.

Unlike a simple S3 mirror, the MinIO volume snapshot preserves object **version IDs**
referenced by immutable database rows, IAM metadata and delete markers. It requires
the recorded MinIO format/image and a single local named data volume. It is not a
portable managed-S3 or distributed-cluster backup protocol. Production needs the
storage vendor's consistent version-preserving snapshot/export and a tested key/
reference remapping procedure if versions cannot be preserved.

Provide a random independent 32-byte hex encryption key via a secret manager or
private key file. Keep it outside the backup directory and escrow it independently.
The CLI streams binary data directly through Node AES-256-GCM to ciphertext; it
does not run PostgreSQL binary output through PowerShell text pipelines or write
plaintext dumps/archives on the host. Separate HKDF keys protect data and the
signed manifest. Each payload has a random nonce, authentication tag and checksum.
The manifest records table counts and exact image identities, without passwords.

```powershell
# Obtain the key from your secret manager; never print it or put it in command arguments.
$env:BACKUP_ENCRYPTION_KEY = (Get-Content -LiteralPath C:\Private\backup-key.hex -Raw).Trim()
npm run ops:backup -- --quiesce-local-stack --output .cache/backups/manual-snapshot
npm run ops:restore-drill -- .cache/backups/manual-snapshot
Remove-Item Env:\BACKUP_ENCRYPTION_KEY
```

`npm run ops:backup-drill` is a separately runnable local verification convenience:
it generates a test key in `.cache/backup-keys`, writes ciphertext under
`.cache/backups`, and executes an isolated restore. The key is deliberately not
placed beside its backup. These directories are ignored by Git and Docker builds.
Windows ACLs, encrypted disks, independent key escrow, backup access/expiry and
off-host replication remain operator responsibilities; do not treat a local key
file as a production vault.

## Isolated restore verification

The restore CLI authenticates the manifest before acting. It creates a new random
`docintel-restore-…` project, private internal network and **new** volumes; it exposes
no host ports and never connects applications to the restored dataset. It restores
the original-format MinIO archive, initializes PostgreSQL roles from the separately
provided local secrets, restores with `pg_restore`, then compares every public-table
row count and streams/hash-checks all referenced document/artifact/source-job object
versions. The temporary project and volumes are removed in `finally` after verifying
their isolated name/prefix. A machine-readable `restore-report.json` records results.

Have the recorded OCI image identities available from trusted builds/registries.
The local drill uses images already present in Docker; archive/sign the required
images and build inputs in a real recovery plan. PostgreSQL dump does not escrow
database roles/passwords, storage credentials, TLS keys, provider credentials or
external KMS keys. Preserve/provision them separately. Restore integrity tests do
not establish an application's full disaster-recovery RPO/RTO or live-provider state.

There is intentionally **no automatic in-place production restore command**. A
production procedure must: isolate traffic/writers; preserve the current broken
state; authenticate/decrypt the chosen backup; restore into a replacement instance;
verify schema, rows and original object versions; apply current deletion journals;
resolve uncertain provider reservations; run readiness and representative processing/
search/reconciliation checks; obtain the deployment owner's cutover approval; then
retain the old instance for the approved rollback window. Do not test restoration
by replacing the only live database/volume.

## Deleted data and backups

Application deletion does not edit older snapshots, PostgreSQL WAL/PITR archives,
filesystem snapshots, logs, replicas lagging deletion, exported files or client
copies. PostgreSQL MVCC/deleted disk blocks also do not promise secure overwrite.
Define a documented backup lifetime and legal-hold policy; destroy expired snapshots
and their encryption keys according to that policy. Crypto-erasure is meaningful
only if all copies of the applicable key are controlled.

Keep the **current minimal deletion ledger independently from data backups**, under
an approved retention/access policy. Before exposing an older restore, reconcile its
document UUIDs against that journal and reapply tombstones/purges, including object
versions, search indexes and derived comparisons. Otherwise restoration can resurrect
data deleted after the snapshot. The isolated drill deliberately does not advertise
restored data or replace the current ledger. External journal replication and legal
retention enforcement are deployment responsibilities, not implemented scheduling
or compliance guarantees.

## Recovery and reprocessing

Redis/BullMQ can be rebuilt from pending outbox records and expired database leases;
queue contents alone are not the recovery record. Workers fence late attempts,
preserve successful units, retry transient failures with bounds and expose exhausted
failures. Restore a dependency first, inspect readiness/errors, then use failed-unit
retry. Use full reprocess to create a new run/version when parser/model/options change;
do not overwrite successful historical extraction or corrected values. Budget records
for unknown provider outcomes remain conservative: do not refund them just because a
worker or Redis was lost. Reconcile unknown usage with provider records.

## Migrations and rollback

Run `npm run db:migrate` (or Compose's newly built `migrate` service) once per release
with the owner identity before updated workers/API. Application/dispatcher roles
cannot run migrations. Review SQL, test a fresh database and a restored populated
database, back up first, and use expand/contract changes for mixed deployments.
New operational migrations are explicit transactions. Never rewrite an applied
migration or use `migrate reset` against retained data.

Use a forward corrective migration for schema/function fixes. `migrate resolve`
changes migration bookkeeping; it does **not** undo SQL. Confirm database state and
perform a reviewed rollback/forward repair before marking a failed attempt resolved.
The operational development trial hit a run-version uniqueness constraint; PostgreSQL
rolled back its batch, which was verified before resolving/reapplying it. No existing
document data was removed. The later dependent-purge adjustment is a separate migration.

An old application binary may be incompatible with new contracts, triggers or
schema. Plan application rollback separately from database/data rollback, retain
required columns until the rollback window closes, and test image/schema combinations.
Private v2 timing/cache contracts require matching worker and processor deployments.

Official references: [PostgreSQL 17 backup options](https://www.postgresql.org/docs/17/backup.html)
and [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html).
