import { useParams } from 'react-router';
import { AnswerScreen } from '@/components/bids/AnswerScreen';

/** The PowerPoint, shown as slides, with the file to download. */
export default function BidSlidesPage() {
  const { id = '' } = useParams();
  return (
    <AnswerScreen
      id={id}
      title="PowerPoint"
      description="Each slide is in the file as well."
      layout="slides"
      showWhen={() => true}
      download={{ href: `/api/bids/${id}/answers/pptx`, label: 'Download the PowerPoint' }}
      testId="powerpoint"
    />
  );
}
