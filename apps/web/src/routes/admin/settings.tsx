import { Navigate, useSearchParams } from 'react-router';
import { AiTab } from '@/components/admin/settings/AiTab';
import { CustomersTab } from '@/components/admin/settings/CustomersTab';
import { IgnoredTab } from '@/components/admin/settings/IgnoredTab';
import { RoomPolicyTab } from '@/components/admin/settings/RoomPolicyTab';
import { TaxonomyTab } from '@/components/admin/settings/TaxonomyTab';
import { PageHeader } from '@/components/shell/PageHeader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import McpConnectionsPage from '@/routes/admin/integrations-mcp';
import PrivacySecurityPage from '@/routes/admin/privacy-security';

const TABS = [
  { value: 'service-lines', label: 'Service lines' },
  { value: 'offers', label: 'Offers' },
  { value: 'use-cases', label: 'Use cases' },
  { value: 'customers', label: 'Customers' },
  { value: 'not-a-customer', label: 'Not a customer' },
  { value: 'rooms', label: 'Screening rooms' },
  { value: 'integrations', label: 'Integrations' },
  { value: 'privacy', label: 'Privacy and security' },
  { value: 'ai', label: 'AI provider' },
] as const;

type TabValue = (typeof TABS)[number]['value'];
const isTab = (v: string | null): v is TabValue => TABS.some((t) => t.value === v);

/** Everything an admin configures, one tab per list. The tab lives in the address (`?tab=customers`). */
export default function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  if (tabParam === 'domains') {
    return <Navigate to="/admin/settings?tab=privacy&part=staff-access" replace />;
  }
  if (tabParam === 'retention') {
    return <Navigate to="/admin/settings?tab=privacy&part=retention" replace />;
  }
  const tab: TabValue = isTab(tabParam) ? tabParam : 'service-lines';

  return (
    <>
      <PageHeader
        title="Settings"
        description="Service lines, customers, screening rooms, integrations, privacy, and the AI provider."
      />
      <Tabs
        value={tab}
        onValueChange={(next) => {
          const search = new URLSearchParams(params);
          if (next === 'service-lines') search.delete('tab');
          else search.set('tab', next);
          setParams(search, { replace: true });
        }}
      >
        <div className="-mx-4 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
          <TabsList aria-label="Settings" className="w-max">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent value="service-lines">
          <TaxonomyTab
            kind="service_line"
            noun="service line"
            plural="service lines"
            intro="The practice a video belongs to. Staff filter the library by service line. Drag a service line, or use the handle with the keyboard, to change the order they are listed in."
          />
        </TabsContent>
        <TabsContent value="offers">
          <TaxonomyTab
            kind="offer"
            noun="offer"
            plural="offers"
            intro="The commercial offer a video supports. A video has at most one offer."
          />
        </TabsContent>
        <TabsContent value="use-cases">
          <TaxonomyTab
            kind="use_case"
            noun="use case"
            plural="use cases"
            intro="What a video shows being done. A video can have several use cases."
          />
        </TabsContent>
        <TabsContent value="customers">
          <CustomersTab />
        </TabsContent>
        <TabsContent value="not-a-customer">
          <IgnoredTab />
        </TabsContent>
        <TabsContent value="rooms">
          <RoomPolicyTab />
        </TabsContent>
        <TabsContent value="integrations">
          <McpConnectionsPage headingLevel={2} />
        </TabsContent>
        <TabsContent value="privacy">
          <PrivacySecurityPage headingLevel={2} />
        </TabsContent>
        <TabsContent value="ai">
          <AiTab />
        </TabsContent>
      </Tabs>
    </>
  );
}
