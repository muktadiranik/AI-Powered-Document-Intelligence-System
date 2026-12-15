import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { resolve } from 'node:path';

const sources = [
  {
    name: 'minio',
    revision: '7aac2a2c5b7c882e68c1ce017d8256be2feea27f',
    sha256: '71794c2df26aad0cc99e8421c58b7aa2dd55969f979b0e7d1e931042e9fabcd6',
  },
  {
    name: 'mc',
    revision: '77f82e18b5401a65958f1619df6ebb994634bd88',
    sha256: '167415edd21bc29f5360943dac64272aa5cda0a39f3070b15cfeca671c43d975',
  },
];
const directory = resolve('.cache/sources');
await mkdir(directory, { recursive: true });
async function checksum(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
for (const source of sources) {
  const destination = resolve(directory, `${source.name}.tar.gz`);
  if (
    (await stat(destination).then(
      () => true,
      () => false,
    )) &&
    (await checksum(destination)) === source.sha256
  ) {
    console.log(`Verified cached ${source.name} source.`);
    continue;
  }
  const temporary = `${destination}.part`;
  let succeeded = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(
        `https://codeload.github.com/minio/${source.name}/tar.gz/${source.revision}`,
        { signal: AbortSignal.timeout(300000) },
      );
      if (!response.ok || !response.body) throw new Error('Source download failed');
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary));
      if ((await checksum(temporary)) !== source.sha256)
        throw new Error('Source archive checksum mismatch');
      await rm(destination, { force: true });
      await rename(temporary, destination);
      console.log(`Verified ${source.name} source revision ${source.revision}.`);
      succeeded = true;
      break;
    } catch (error) {
      await rm(temporary, { force: true });
      if (attempt === 3) throw error;
    }
  }
  if (!succeeded) throw new Error(`Could not prepare ${source.name}`);
}
