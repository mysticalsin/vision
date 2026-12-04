import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { ApiError, isClientError, isTimedOutError } from './api';

export const ME_KEY = ['me'] as const;

/** A 401 anywhere means the session ended: forget the user so the route guards send them to sign in. */
function onUnauthenticated(
  client: QueryClient,
  error: unknown,
  key: readonly unknown[] | undefined,
) {
  if (error instanceof ApiError && error.status === 401 && key?.[0] !== ME_KEY[0]) {
    client.setQueryData(ME_KEY, null);
  }
}

export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => onUnauthenticated(client, error, query.queryKey),
    }),
    mutationCache: new MutationCache({
      onError: (error, _vars, _ctx, mutation) =>
        onUnauthenticated(client, error, mutation.options.mutationKey),
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (count, error) => !isClientError(error) && !isTimedOutError(error) && count < 2,
      },
    },
  });
  return client;
}
