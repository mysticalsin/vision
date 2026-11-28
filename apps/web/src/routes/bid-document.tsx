import { useParams } from 'react-router';
import { AnswerScreen } from '@/components/bids/AnswerScreen';

/** The Word proposal, shown on the page, with the file to download. */
export default function BidDocumentPage() {
  const { id = '' } = useParams();
  return (
    <AnswerScreen
      id={id}
      title="Word proposal"
      description="The Word file holds the picture and the video. The plain text holds the same words."
      layout="document"
      showWhen={(block) => block === 'ready'}
      download={{ href: `/api/bids/${id}/answers/docx`, label: 'Download the Word proposal' }}
      also={{ href: `/api/bids/${id}/answers/txt`, label: 'Download the plain text' }}
      testId="word-proposal"
    />
  );
}
