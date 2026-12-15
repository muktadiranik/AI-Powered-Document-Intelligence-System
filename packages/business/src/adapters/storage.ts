import {
  S3Client,
  HeadBucketCommand,
  GetBucketVersioningCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  ListMultipartUploadsCommand,
  AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { uuidSchema } from '@docintel/contracts';
import type { Config } from '../config.js';

export function createStorage(config: Config) {
  const clientOptions = {
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED' as const,
    responseChecksumValidation: 'WHEN_REQUIRED' as const,
    credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY },
    requestHandler: new NodeHttpHandler({ connectionTimeout: 2000, requestTimeout: 2500 }),
  };
  const client = new S3Client(clientOptions);
  const Bucket = config.S3_BUCKET;
  const dataClient = new S3Client({
    ...clientOptions,
    requestHandler: new NodeHttpHandler({
      connectionTimeout: 3000,
      requestTimeout: Math.max(config.UPLOAD_TIMEOUT_MS, config.UNIT_TIMEOUT_MS + 5000),
    }),
  });
  return {
    client,
    streamUpload(key: string, body: Readable) {
      const upload = new Upload({
        client: dataClient,
        params: { Bucket, Key: key, Body: body, ContentType: 'application/octet-stream' },
        queueSize: 1,
        partSize: 5 * 1024 * 1024,
        leavePartsOnError: false,
      });
      return { done: () => upload.done(), abort: () => upload.abort() };
    },
    async reference(key: string, method: 'GET' | 'PUT', versionId?: string, expiresIn = 120) {
      const command =
        method === 'GET'
          ? new GetObjectCommand({ Bucket, Key: key, VersionId: versionId })
          : new PutObjectCommand({ Bucket, Key: key, ContentType: 'application/json' });
      const signed = new URL(await getSignedUrl(client, command, { expiresIn }));
      return {
        bucket: Bucket,
        key,
        authorization: signed.search.slice(1),
        expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
      };
    },
    async verifyArtifact(
      key: string,
      versionId: string,
      digest: string,
      byteLength: number,
      maxBytes: number,
      abortSignal?: AbortSignal,
    ) {
      if (byteLength > maxBytes) throw new Error('Artifact exceeds its budget');
      const head = await dataClient.send(
        new HeadObjectCommand({ Bucket, Key: key, VersionId: versionId }),
        abortSignal ? { abortSignal } : {},
      );
      if (head.ContentLength !== byteLength) throw new Error('Artifact length mismatch');
      const response = await dataClient.send(
        new GetObjectCommand({ Bucket, Key: key, VersionId: versionId }),
        abortSignal ? { abortSignal } : {},
      );
      if (!response.Body) throw new Error('Artifact body missing');
      let bytes = 0;
      const chunks: Uint8Array[] = [];
      const hash = createHash('sha256');
      for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          (response.Body as Readable).destroy();
          throw new Error('Artifact exceeds budget');
        }
        hash.update(chunk);
        chunks.push(chunk);
      }
      if (bytes !== byteLength || hash.digest('hex') !== digest)
        throw new Error('Artifact hash mismatch');
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    },
    readObject(key: string, versionId?: string, range?: string) {
      return dataClient.send(
        new GetObjectCommand({ Bucket, Key: key, VersionId: versionId, Range: range }),
      );
    },
    async cleanupKey(organizationId: string, documentId: string, key: string) {
      uuidSchema.parse(organizationId);
      uuidSchema.parse(documentId);
      if (
        !key.startsWith(`organizations/${organizationId}/documents/${documentId}/`) ||
        !/^[a-zA-Z0-9/_.-]+$/.test(key) ||
        key.includes('..')
      )
        throw new Error('Unsafe cleanup key');
      let keyMarker: string | undefined;
      let versionMarker: string | undefined;
      do {
        const result = await dataClient.send(
          new ListObjectVersionsCommand({
            Bucket,
            Prefix: key,
            KeyMarker: keyMarker,
            VersionIdMarker: versionMarker,
            MaxKeys: 1000,
          }),
        );
        for (const item of [...(result.Versions ?? []), ...(result.DeleteMarkers ?? [])])
          if (item.Key === key && item.VersionId)
            await dataClient.send(
              new DeleteObjectCommand({ Bucket, Key: key, VersionId: item.VersionId }),
            );
        keyMarker = result.IsTruncated ? result.NextKeyMarker : undefined;
        versionMarker = result.NextVersionIdMarker;
      } while (keyMarker);
      let uploadMarker: string | undefined;
      let uploadKeyMarker: string | undefined;
      do {
        const result = await dataClient.send(
          new ListMultipartUploadsCommand({
            Bucket,
            Prefix: key,
            KeyMarker: uploadKeyMarker,
            UploadIdMarker: uploadMarker,
          }),
        );
        for (const item of result.Uploads ?? [])
          if (item.Key === key && item.UploadId)
            await dataClient.send(
              new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: item.UploadId }),
            );
        uploadKeyMarker = result.IsTruncated ? result.NextKeyMarker : undefined;
        uploadMarker = result.NextUploadIdMarker;
      } while (uploadKeyMarker);
    },
    async ready() {
      await client.send(new HeadBucketCommand({ Bucket }));
      const versioning = await client.send(new GetBucketVersioningCommand({ Bucket }));
      if (versioning.Status !== 'Enabled') throw new Error('Bucket versioning is required');
    },
    async roundTrip(organizationId: string, jobId: string) {
      uuidSchema.parse(organizationId);
      uuidSchema.parse(jobId);
      const Key = `organizations/${organizationId}/diagnostics/${jobId}.txt`;
      const Body = 'docintel-foundation-check-v1';
      const uploaded = await client.send(
        new PutObjectCommand({ Bucket, Key, Body, ContentType: 'text/plain' }),
      );
      if (!uploaded.VersionId)
        throw new Error('Storage did not return an immutable object version');
      try {
        const downloaded = await client.send(
          new GetObjectCommand({ Bucket, Key, VersionId: uploaded.VersionId }),
        );
        if ((await downloaded.Body?.transformToString()) !== Body)
          throw new Error('Storage checksum check failed');
      } finally {
        await client.send(new DeleteObjectCommand({ Bucket, Key, VersionId: uploaded.VersionId }));
      }
    },
    async purgeDocument(organizationId: string, documentId: string, signal: AbortSignal) {
      uuidSchema.parse(organizationId);
      uuidSchema.parse(documentId);
      const Prefix = `organizations/${organizationId}/documents/${documentId}/`;
      // Re-list the first bounded page after deletion; never paginate through removed markers.
      for (let pages = 0; pages < 500; pages++) {
        signal.throwIfAborted();
        const batch = await dataClient.send(
          new ListObjectVersionsCommand({ Bucket, Prefix, MaxKeys: 1000 }),
          { abortSignal: signal },
        );
        const entries = [...(batch.Versions ?? []), ...(batch.DeleteMarkers ?? [])];
        for (const v of entries) {
          if (!v.Key?.startsWith(Prefix) || !v.VersionId) throw new Error('UNSAFE_PURGE_REFERENCE');
          await dataClient.send(
            new DeleteObjectCommand({ Bucket, Key: v.Key, VersionId: v.VersionId }),
            { abortSignal: signal },
          );
        }
        if (!entries.length) break;
        if (pages === 499) throw new Error('PURGE_OBJECT_LIMIT');
      }
      for (let pages = 0; pages < 500; pages++) {
        const uploads = await dataClient.send(
          new ListMultipartUploadsCommand({ Bucket, Prefix, MaxUploads: 1000 }),
          { abortSignal: signal },
        );
        for (const u of uploads.Uploads ?? []) {
          if (!u.Key?.startsWith(Prefix) || !u.UploadId) throw new Error('UNSAFE_PURGE_REFERENCE');
          await dataClient.send(
            new AbortMultipartUploadCommand({ Bucket, Key: u.Key, UploadId: u.UploadId }),
            { abortSignal: signal },
          );
        }
        if (!uploads.Uploads?.length) return;
      }
      throw new Error('PURGE_MULTIPART_LIMIT');
    },
    close: () => {
      client.destroy();
      dataClient.destroy();
    },
  };
}
export type Storage = ReturnType<typeof createStorage>;
