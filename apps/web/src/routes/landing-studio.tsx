import { LandingStudio } from '@/components/landings/LandingStudio';
import { PageHeader } from '@/components/shell/PageHeader';

/** Landing page studio. A person without `bid` does not reach this page. */
export default function LandingStudioPage() {
  return (
    <>
      <PageHeader
        title="Landing page studio"
        description="Write the customer context. The studio generates one page, with the film on it."
      />
      <div data-testid="landing-studio-page" className="grid min-w-0 gap-8">
        <LandingStudio />
      </div>
    </>
  );
}
