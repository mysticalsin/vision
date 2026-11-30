import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';
import { LandingStudio } from '@/components/landings/LandingStudio';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';

/** Landing page studio. A person without `bid` does not reach this page. */
export default function LandingStudioPage() {
  return (
    <>
      <PageHeader
        title="Landing page studio"
        description="Preview live before building. Combine Vision films, proposals, files, and meeting notes into a tailored client briefing."
        actions={
          <Button asChild variant="secondary" size="sm">
            <Link to="/bids">
              <ArrowLeft aria-hidden="true" />
              <span>Bid Pipeline</span>
            </Link>
          </Button>
        }
      />
      <div data-testid="landing-studio-page" className="grid min-w-0 w-full gap-10">
        <LandingStudio fullStage />
      </div>
    </>
  );
}
