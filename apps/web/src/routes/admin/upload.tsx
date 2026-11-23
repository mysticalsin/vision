import { PageHeader } from '@/components/shell/PageHeader';
import { Uploader } from '@/components/admin/Uploader';

/** Upload finished videos. Each one is processed, then waits in the review queue. */
export default function UploadPage() {
  return (
    <>
      <PageHeader
        title="Upload"
        description="Add finished videos to the library. Large files are sent in parts, so an interrupted upload carries on where it stopped."
      />
      <div className="max-w-3xl">
        <Uploader kind="final" />
      </div>
    </>
  );
}
