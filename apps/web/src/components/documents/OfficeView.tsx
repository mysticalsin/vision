import type { DocxBlock, OfficePreview, OfficeSheet, SlideBox } from '@vision/core';

export function OfficeView({ preview }: { preview: OfficePreview | null }) {
  if (!preview) return null;
  if (preview.kind === 'xlsx') {
    return (
      <SheetStack
        sheets={
          preview.sheets.length > 0 ? preview.sheets : [{ name: 'Sheet', rows: preview.rows }]
        }
      />
    );
  }
  if (preview.kind === 'pptx') return <SlideStack preview={preview} />;
  if (preview.blocks.length === 0 && preview.paragraphs.length === 0) {
    return <p className="p-4 text-sm">No preview</p>;
  }
  const blocks =
    preview.blocks.length > 0
      ? preview.blocks
      : preview.paragraphs.map((text) => ({ kind: 'paragraph' as const, text }));
  return (
    <article className="space-y-3 bg-white px-8 py-6 text-neutral-900">
      {blocks.map((block, index) => (
        <DocxBlockView key={index} block={block} />
      ))}
    </article>
  );
}

function DocxBlockView({ block }: { block: DocxBlock }) {
  if (block.kind === 'heading') {
    const Tag = block.level <= 1 ? 'h2' : 'h3';
    return <Tag className={block.level <= 1 ? 'text-xl' : 'text-lg'}>{block.text}</Tag>;
  }
  if (block.kind === 'table') {
    return (
      <table className="w-full border-collapse text-left text-sm">
        <tbody>
          {block.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="border border-neutral-300 px-2 py-1">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return <p className="text-sm leading-6">{block.text}</p>;
}

function SlideStack({ preview }: { preview: Extract<OfficePreview, { kind: 'pptx' }> }) {
  const frames =
    preview.frames.length > 0
      ? preview.frames
      : preview.slides.map((text) => ({
          boxes: [{ text, x: 0.08, y: 0.08, w: 0.84, h: 0.16 }],
        }));
  if (frames.length === 0) return <p className="p-4 text-sm">No preview</p>;
  return (
    <div>
      {frames.map((frame, index) => (
        <div
          key={index}
          className="relative aspect-video w-full border-b border-neutral-300 bg-white"
        >
          {frame.boxes.map((box, boxIndex) => (
            <SlideText key={boxIndex} box={box} />
          ))}
        </div>
      ))}
    </div>
  );
}

function SlideText({ box }: { box: SlideBox }) {
  return (
    <p
      className="absolute overflow-hidden whitespace-pre-wrap text-sm text-neutral-900"
      style={{
        left: `${box.x * 100}%`,
        top: `${box.y * 100}%`,
        width: `${Math.max(box.w, 0.05) * 100}%`,
        height: `${Math.max(box.h, 0.05) * 100}%`,
      }}
    >
      {box.text}
    </p>
  );
}

function SheetStack({ sheets }: { sheets: OfficeSheet[] }) {
  if (sheets.every((sheet) => sheet.rows.length === 0)) {
    return <p className="p-4 text-sm">No preview</p>;
  }
  return (
    <div className="space-y-6 overflow-auto bg-white p-4 text-neutral-900">
      {sheets.map((sheet) => (
        <table key={sheet.name} className="w-full border-collapse text-left text-sm">
          {sheets.length > 1 || sheet.name !== 'Sheet' ? (
            <caption className="mb-2 text-left">{sheet.name}</caption>
          ) : null}
          <tbody>
            {sheet.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex} className="border border-neutral-300 px-2 py-1">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </div>
  );
}
