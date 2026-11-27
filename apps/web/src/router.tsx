import type { QueryClient } from '@tanstack/react-query';
import type { ComponentType } from 'react';
import {
  Navigate,
  createBrowserRouter,
  useParams,
  useSearchParams,
  type RouteObject,
} from 'react-router';
import { fetchMe } from '@/lib/auth';
import { ME_KEY } from '@/lib/query';
import { RequireAdmin, RequireSection, RequireUser, Splash } from '@/components/guards';
import { AppShell } from '@/components/shell/AppShell';
import { installStaleChunkReload, loadDefault } from '@/lib/stale-chunk';
import { NotFoundPage } from '@/routes/not-found';
import RouteError from '@/routes/route-error';

/** A page in its own lazily loaded module (default export). */
const lazyPage = (path: string, load: () => Promise<{ default: ComponentType }>): RouteObject => ({
  path,
  lazy: () => loadDefault(load),
});

const staffPages = (): RouteObject[] => [
  {
    index: true,
    lazy: () => loadDefault(() => import('@/routes/home')),
  },
  lazyPage('customers', () => import('@/routes/customers')),
  lazyPage('customers/:id', () => import('@/routes/customer')),
  lazyPage('anonymised', () => import('@/routes/anonymised')),
  lazyPage('search', () => import('@/routes/search')),
  lazyPage('videos/:id', () => import('@/routes/video')),

  lazyPage('screenings', () => import('@/routes/screenings')),
  lazyPage('screenings/new', () => import('@/routes/screening-new')),
  lazyPage('screenings/:id', () => import('@/routes/screening-detail')),
];

const adminPages = (): RouteObject[] => [
  {
    index: true,
    lazy: () => loadDefault(() => import('@/routes/admin/dashboard')),
  },
  lazyPage('upload', () => import('@/routes/admin/upload')),
  lazyPage('review', () => import('@/routes/admin/review-queue')),
  lazyPage('review/:videoId', () => import('@/routes/admin/review')),
  lazyPage('videos', () => import('@/routes/admin/videos')),
  lazyPage('videos/:id', () => import('@/routes/admin/video-edit')),
  lazyPage('screenings', () => import('@/routes/admin/all-screenings')),
  lazyPage('analytics', () => import('@/routes/admin/analytics')),
  lazyPage('users', () => import('@/routes/admin/users')),
  lazyPage('settings', () => import('@/routes/admin/settings')),
  {
    path: 'integrations/mcp',
    Component: () => <Navigate to="/admin/settings?tab=integrations" replace />,
  },
  {
    path: 'privacy-security',
    Component: function PrivacyRedirect() {
      const [params] = useSearchParams();
      const next = new URLSearchParams(params);
      next.set('tab', 'privacy');
      return <Navigate to={`/admin/settings?${next.toString()}`} replace />;
    },
  },
  lazyPage('audit', () => import('@/routes/admin/audit')),
  lazyPage('privacy', () => import('@/routes/admin/privacy')),
];

async function assertSection(client: QueryClient, section: string): Promise<null> {
  const me = await client.ensureQueryData({
    queryKey: ME_KEY,
    queryFn: fetchMe,
    staleTime: 5 * 60_000,
  });
  if (!me?.sections?.includes(section))
    throw new Response(null, { status: 404, statusText: 'Not Found' });
  return null;
}

/** The loader runs in parallel with lazy modules, so each admin page checks the section before loading its code. */
function gateLazy(route: RouteObject, client: QueryClient, section: string): RouteObject {
  const load = route.lazy as (() => Promise<Partial<RouteObject>>) | undefined;
  if (!load) return route;
  return {
    ...route,
    lazy: async () => {
      await assertSection(client, section);
      return load();
    },
  } as RouteObject;
}

export const createRoutes = (client: QueryClient): RouteObject[] => [
  {
    path: '/sign-in',
    lazy: () => loadDefault(() => import('@/routes/sign-in')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    // Case-sensitive on purpose: share tokens are case-sensitive and `/S/...` must not open a screening.
    path: '/s/:token',
    caseSensitive: true,
    lazy: () => loadDefault(() => import('@/routes/viewer')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    path: '/l/:slug',
    caseSensitive: true,
    lazy: () => loadDefault(() => import('@/routes/landing-pack')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    path: '/l/:slug/privacy',
    caseSensitive: true,
    lazy: () => loadDefault(() => import('@/routes/landing-pack-privacy')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    path: '/s/:token/privacy',
    caseSensitive: true,
    lazy: () => loadDefault(() => import('@/routes/viewer/ScreeningPrivacy')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    element: <RequireUser />,
    HydrateFallback: Splash,
    children: [
      {
        element: <AppShell />,
        errorElement: <RouteError />,
        children: [
          ...staffPages(),
          {
            path: 'studio',
            element: <RequireSection section="studio" />,
            errorElement: <RouteError />,
            children: [
              {
                index: true,
                lazy: () => loadDefault(() => import('@/routes/studio')),
              },
              {
                path: 'documents',
                lazy: () => loadDefault(() => import('@/routes/studio-documents')),
              },
              {
                path: 'documents/:id',
                lazy: () => loadDefault(() => import('@/routes/studio-document')),
              },
              {
                path: 'landings',
                lazy: () => loadDefault(() => import('@/routes/studio-landings')),
              },
              {
                path: 'landings/:id',
                lazy: () => loadDefault(() => import('@/routes/studio-landing')),
              },
              {
                path: ':id',
                Component: function StudioDocumentRedirect() {
                  const { id = '' } = useParams();
                  return <Navigate to={`/studio/documents/${id}`} replace />;
                },
              },
            ],
          },
          {
            path: 'bids',
            loader: () => assertSection(client, 'bid'),
            lazy: async () => {
              await assertSection(client, 'bid');
              return { Component: (await import('@/routes/bids')).default };
            },
          },
          {
            path: 'knowledge',
            element: <RequireSection section="knowledge" />,
            errorElement: <RouteError />,
            children: [
              {
                index: true,
                lazy: () => loadDefault(() => import('@/routes/admin/knowledge')),
              },
              {
                path: ':id',
                lazy: () => loadDefault(() => import('@/routes/admin/knowledge-item')),
              },
            ],
          },
          {
            path: 'admin',
            children: [
              {
                element: <RequireAdmin />,
                loader: () => assertSection(client, 'platform.admin'),
                errorElement: <RouteError />,
                children: adminPages().map((route) => gateLazy(route, client, 'platform.admin')),
              },
              {
                path: 'access',
                element: <RequireSection section="access.admin" />,
                errorElement: <RouteError />,
                children: [
                  {
                    index: true,
                    lazy: () => loadDefault(() => import('@/routes/admin/access')),
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    path: '*',
    Component: NotFoundPage,
  },
];

export const createAppRouter = (client: QueryClient) => {
  installStaleChunkReload();
  return createBrowserRouter(createRoutes(client));
};
