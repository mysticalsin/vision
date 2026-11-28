import { landingStudioChoice, visitorLabelFromLink } from '@vision/core';
import { useParams, useSearchParams } from 'react-router';
import { CustomerLanding } from '@/components/landings/CustomerLanding';

/** Public page. Amaris is part of Mantu. Montu is the customer. No sign-in. */
export default function CustomerLandingRoute() {
  const { customer = '' } = useParams();
  const [params] = useSearchParams();
  const choice = landingStudioChoice(params.get('film'), params.get('anon'));
  return (
    <CustomerLanding
      key={customer}
      slug={customer}
      videos={choice.video ? [choice.video] : []}
      anonymized={choice.anonymized}
      visitorLabel={visitorLabelFromLink(params.get('as'))}
    />
  );
}
