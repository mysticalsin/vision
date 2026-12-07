import type { QueryClient } from '@tanstack/react-query';
import { Suspense, lazy as reactLazy, type ComponentType } from 'react';
import { Navigate, createBrowserRouter, useSearchParams, type RouteObject } from 'react-router';
import { hasSection } from '@vision/core';
import { fetchMe } from '@/lib/auth';
import { ME_KEY } from '@/lib/query';
import { RequireAdmin, RequireSection, RequireUser, Splash } from '@/components/guards';
import { AppShell } from '@/components/shell/AppShell';
import { staffRouteGates } from '@/components/shell/nav';
import { installStaleChunkReload, loadDefault } from '@/lib/stale-chunk';
import { NotFoundPage } from '@/routes/not-found';
import RouteError from '@/routes/route-error';

/** A page in its own lazily loaded module (default export). */
const lazyPage = (path: string, load: () => Promise<{ default: ComponentType }>): RouteObject => ({
  path,
  lazy: () => loadDefault(load),
});

/**
 * Defers importing a loader-gated route module until the route actually mounts (after `loader`
 * and parent auth guards succeed). Unlike a React Router `lazy()` that returns `() => null` on
 * 403/404 — which React Router caches permanently for the lifetime of the SPA — this stays unloaded
 * while denied and still loads normally after the user signs in or gains access.
 */
function lazyGatedComponent(load: () => Promise<{ default: ComponentType }>): ComponentType {
  let Lazy: ComponentType | null = null;
  return function GatedLazyRoute() {
    if (!Lazy) {
      Lazy = reactLazy(() => loadDefault(load).then((mod) => ({ default: mod.Component })));
    }
    return (
      <Suspense fallback={null}>
        <Lazy />
      </Suspense>
    );
  };
}

/** Pages for `staffRouteGates()`. The section is not stored here; the nav owns it. */
const STAFF_PAGE: Record<string, () => Promise<{ default: ComponentType }>> = {
  'videos/:id': () => import('@/routes/video'),
  customers: () => import('@/routes/customers'),
  'customers/:id': () => import('@/routes/customer'),
  anonymised: () => import('@/routes/anonymised'),
  search: () => import('@/routes/search'),
  screenings: () => import('@/routes/screenings'),
  'screenings/new': () => import('@/routes/screening-new'),
  'screenings/:id': () => import('@/routes/screening-detail'),
  documents: () => import('@/routes/documents'),
  'documents/new': () => import('@/routes/document-new'),
  'documents/:id': () => import('@/routes/document-detail'),
};

/**
 * `/` stays open: it sends someone without videos to their first section.
 * Every other staff page uses the section on its nav item, and is not found without it.
 */
const staffPages = (client: QueryClient): RouteObject[] => {
  const gates = staffRouteGates();
  const wanted = new Set(gates.map((gate) => gate.path));
  for (const path of Object.keys(STAFF_PAGE)) {
    if (!wanted.has(path)) throw new Error(`Staff page /${path} is not gated by the nav`);
  }
  return [
    {
      index: true,
      lazy: () => loadDefault(() => import('@/routes/home')),
    },
    ...gates.map(({ path, section }) => {
      const load = STAFF_PAGE[path];
      if (!load) throw new Error(`No page for staff route /${path}`);
      return {
        path,
        loader: () => assertSection(client, section),
        errorElement: <RouteError />,
        Component: lazyGatedComponent(load),
      };
    }),
  ];
};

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
  lazyPage('documents', () => import('@/routes/admin/documents')),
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

/** Exported so a test can call the same check the routes use. */
export async function assertSection(client: QueryClient, section: string): Promise<null> {
  const me = await client.ensureQueryData({
    queryKey: ME_KEY,
    queryFn: fetchMe,
    staleTime: 5 * 60_000,
  });
  if (!hasSection(me?.sections, section)) {
    // A signed-out caller still gets a plain 404. A signed-in caller lacks a real section.
    if (me) throw new Response(null, { status: 403, statusText: 'Forbidden' });
    throw new Response(null, { status: 404, statusText: 'Not Found' });
  }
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
    // Case-sensitive on purpose: /Sign-in/link and /sign-in/Link are not this page. They fall through to not-found.
    path: '/sign-in/link/:token',
    caseSensitive: true,
    lazy: () => loadDefault(() => import('@/routes/sign-in-link')),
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
    path: '/s/:token/privacy',
    caseSensitive: true,
    lazy: () => loadDefault(() => import('@/routes/viewer/ScreeningPrivacy')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    path: '/for/:customer',
    lazy: () => loadDefault(() => import('@/routes/customer-landing')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    path: '/p/:slug',
    lazy: () => loadDefault(() => import('@/routes/personalized-landing')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    path: '/d/:token',
    lazy: () => loadDefault(() => import('@/routes/doc-share')),
    HydrateFallback: Splash,
    errorElement: <RouteError />,
  },
  {
    path: '/files/:token',
    caseSensitive: true,
    lazy: () => loadDefault(() => import('@/routes/file-share')),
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
          ...staffPages(client),
          {
            path: 'bids',
            loader: () => assertSection(client, 'bid'),
            errorElement: <RouteError />,
            children: (
              [
                { index: true, load: () => import('@/routes/bids') },
                { path: 'studio', load: () => import('@/routes/landing-studio') },
                { path: 'facts', load: () => import('@/routes/facts') },
                { path: 'facts/new', load: () => import('@/routes/fact-new') },
                { path: 'facts/:id', load: () => import('@/routes/fact') },
                { path: 'new', load: () => import('@/routes/bid-new') },
                { path: ':id/page', load: () => import('@/routes/bid-page') },
                { path: ':id/slides', load: () => import('@/routes/bid-slides') },
                { path: ':id/document', load: () => import('@/routes/bid-document') },
                { path: ':id/review', load: () => import('@/routes/bid-review') },
                { path: ':id/ready', load: () => import('@/routes/bid-ready') },
                { path: ':id', load: () => import('@/routes/bid') },
              ] as const
            ).map((entry) => ({
              ...('index' in entry ? { index: true as const } : { path: entry.path }),
              Component: lazyGatedComponent(entry.load),
            })),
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
