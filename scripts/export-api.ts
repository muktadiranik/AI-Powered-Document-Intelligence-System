import { mkdir, writeFile } from 'node:fs/promises';
import { format, resolveConfig } from 'prettier';
import { z } from 'zod';
import { openApi } from '../apps/api/src/http-contracts.js';
import {
  searchRequestSchema,
  searchResponseSchema,
  reviewRequestSchema,
  apiErrorSchema,
  backgroundTaskSchema,
  localAccessTokenRequestSchema,
  localAccessTokenResponseSchema,
  localAccessTokenConfigurationSchema,
  authenticationConfigurationSchema,
  googleChallengeRequestSchema,
  googleChallengeSchema,
  googleSignInRequestSchema,
  googleSignInResponseSchema,
  browserSessionSchema,
} from '@docintel/contracts';
await mkdir('packages/contracts/api/v1', { recursive: true });
const save = async (path: string, value: unknown) =>
  writeFile(
    path,
    await format(JSON.stringify(value), { ...(await resolveConfig(path)), parser: 'json' }),
  );
await save('docs/openapi.json', openApi());
for (const [name, schema] of Object.entries({
  searchRequest: searchRequestSchema,
  searchResponse: searchResponseSchema,
  reviewRequest: reviewRequestSchema,
  error: apiErrorSchema,
  backgroundTask: backgroundTaskSchema,
  localAccessTokenRequest: localAccessTokenRequestSchema,
  localAccessTokenResponse: localAccessTokenResponseSchema,
  localAccessTokenConfiguration: localAccessTokenConfigurationSchema,
  authenticationConfiguration: authenticationConfigurationSchema,
  googleChallengeRequest: googleChallengeRequestSchema,
  googleChallenge: googleChallengeSchema,
  googleSignInRequest: googleSignInRequestSchema,
  googleSignInResponse: googleSignInResponseSchema,
  browserSession: browserSessionSchema,
}))
  await save(
    `packages/contracts/api/v1/${name}.schema.json`,
    z.toJSONSchema(schema, { io: 'input' }),
  );
