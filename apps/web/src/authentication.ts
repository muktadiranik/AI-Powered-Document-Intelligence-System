import { useQuery } from '@tanstack/react-query';
import { authenticationConfigurationSchema } from '@docintel/contracts';
import { ApiClient } from './client.js';
export function useAuthenticationConfiguration() {
  return useQuery({
    queryKey: ['authentication-configuration'],
    queryFn: ({ signal }) =>
      new ApiClient('').get('/auth/config', authenticationConfigurationSchema, signal),
    retry: false,
  });
}
