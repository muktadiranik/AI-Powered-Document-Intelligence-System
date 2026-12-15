import { useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  localAccessTokenRequestSchema,
  localAccessTokenResponseSchema,
  localAccessTokenConfigurationSchema,
} from '@docintel/contracts';
import type { z } from 'zod';
import { ApiClient } from '../client.js';
import { useConnection } from '../session.js';
import { ErrorBox, FieldError, Loading } from '../ui.js';

export function AccessTokenPage() {
  const connection = useConnection();
  const navigate = useNavigate();
  const pending = useRef<ApiClient | null>(null);
  const form = useForm({
    resolver: zodResolver(localAccessTokenRequestSchema),
    defaultValues: { accessCode: '', role: 'reviewer' as const },
  });
  const resetForm = form.reset;
  useEffect(() => {
    pending.current?.close();
    resetForm();
  }, [connection.session, resetForm]);
  useEffect(() => () => pending.current?.close(), []);
  const configuration = useQuery({
    queryKey: ['local-token-configuration'],
    queryFn: ({ signal }) =>
      new ApiClient('').get('/auth/access-token', localAccessTokenConfigurationSchema, signal),
    retry: false,
  });
  const issue = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async (value: z.output<typeof localAccessTokenRequestSchema>) => {
      const client = new ApiClient('');
      pending.current = client;
      try {
        const result = await client.post(
          '/auth/access-token',
          value,
          localAccessTokenResponseSchema,
        );
        // Credentials live only in the session client, never in mutation result data.
        form.reset();
        connection.connect({
          client: new ApiClient(result.accessToken, result.identity.organizationId),
          identity: result.identity,
        });
        void navigate('/documents', { replace: true });
      } finally {
        client.close();
        pending.current = null;
      }
    },
    onSettled: (_data, _error, variables) => {
      variables.accessCode = '';
    },
    onError: () => form.resetField('accessCode'),
  });
  return (
    <section className="panel connect-panel">
      <p className="eyebrow">LOCAL DEVELOPMENT</p>
      <h1>Get an access token</h1>
      <p className="muted">Use your local access code to connect as a seeded development user.</p>
      {configuration.isPending && <Loading label="Checking local authentication…" />}
      {configuration.isError && <ErrorBox error={configuration.error} />}
      {configuration.data?.enabled === false && (
        <p role="status">
          Local token generation is unavailable. For a local setup, run{' '}
          <code>npm run local:access-code</code> and restart the API. Production and OIDC
          environments do not issue local tokens.
        </p>
      )}
      {configuration.data?.enabled && (
        <form className="form-stack" onSubmit={form.handleSubmit((value) => issue.mutate(value))}>
          <label htmlFor="local-access-code">Local access code</label>
          <input
            id="local-access-code"
            type="password"
            autoComplete="off"
            maxLength={256}
            {...form.register('accessCode')}
            aria-invalid={!!form.formState.errors.accessCode}
          />
          <FieldError text={form.formState.errors.accessCode?.message} />
          <label htmlFor="local-role">Local user role</label>
          <select id="local-role" {...form.register('role')} disabled={issue.isPending}>
            {configuration.data.roles.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
          <FieldError text={form.formState.errors.role?.message} />
          <p className="footnote">
            Expires after {configuration.data.expiresIn / 60} minutes. The access code can sign in
            to all three local roles, including admin; keep it private.
          </p>
          <button disabled={issue.isPending}>
            {issue.isPending ? 'Generating…' : 'Generate token and connect'}
          </button>
        </form>
      )}
      {issue.isError && <ErrorBox error={issue.error} />}
      <p className="footnote">
        Find <code>LOCAL_TOKEN_ACCESS_CODE</code> in your private local <code>.env</code>. Use the
        separate access code, never the JWT signing secret. Tokens stay in memory and are cleared on
        reload.
      </p>
      <Link to="/documents">Connect with an existing token</Link>
    </section>
  );
}
