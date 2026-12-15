// Runs inside a disposable Node container on the isolated restore network.
import pg from 'pg';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const s3 = new S3Client({
  endpoint: 'http://minio:9000',
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY,
    secretAccessKey: process.env.S3_SECRET_KEY,
  },
  maxAttempts: 2,
});
try {
  const tables = await pool.query(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
  );
  const counts = {};
  for (const { tablename } of tables.rows) {
    if (!/^[a-z_]+$/.test(tablename)) throw Error();
    counts[tablename] = (
      await pool.query(`SELECT count(*)::text AS n FROM public."${tablename}"`)
    ).rows[0].n;
  }
  const refs = (
    await pool.query(
      `SELECT "sourceKey" AS key,"sourceVersion" AS version,sha256 AS hash FROM documents WHERE "sourceKey" IS NOT NULL AND "sourceVersion" IS NOT NULL UNION SELECT "objectKey","objectVersion",sha256 FROM artifacts UNION SELECT "sourceKey","sourceVersion","sourceHash" FROM processing_jobs WHERE "sourceKey" IS NOT NULL AND "sourceVersion" IS NOT NULL`,
    )
  ).rows;
  let next = 0,
    verified = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < refs.length) {
        const r = refs[next++],
          object = await s3.send(
            new GetObjectCommand({
              Bucket: process.env.S3_BUCKET,
              Key: r.key,
              VersionId: r.version,
            }),
          );
        const hash = createHash('sha256');
        for await (const bytes of object.Body) hash.update(bytes);
        if (hash.digest('hex') !== r.hash) throw Error();
        verified++;
      }
    }),
  );
  console.log(
    JSON.stringify({ counts, referencedObjectVersions: refs.length, verifiedHashes: verified }),
  );
} catch {
  console.error('RESTORE_VERIFICATION_FAILED');
  process.exitCode = 1;
} finally {
  await pool.end();
  s3.destroy();
}
