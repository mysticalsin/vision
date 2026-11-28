/**
 * A PowerPoint and a Word proposal from the written answer.
 * Pictures and videos are stored in the package and referenced from the slides and the document.
 */

import type { ProposalDocument } from '@vision/core';
import JSZip from 'jszip';

export interface OfficeMedia {
  id: string;
  kind: 'image' | 'video';
  name: string;
  mediaType: 'image/png' | 'image/jpeg' | 'video/mp4';
  bytes: Uint8Array;
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export const PROPOSAL_DOCX_TYPE = DOCX;
export const PROPOSAL_PPTX_TYPE = PPTX;

/** A 1×1 PNG used only as a video poster when the answer has no picture of its own. */
const POSTER_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0x02, 0xfe, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const SLIDE_CX = 12_192_000;
const SLIDE_CY = 6_858_000;
const PICTURE_CX = 5_486_400;
const PICTURE_CY = 3_086_100;

function xmlText(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (char.length === 1 && code >= 0xd800 && code <= 0xdfff) continue;
    if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31)) continue;
    if (char === '&') out += '&amp;';
    else if (char === '<') out += '&lt;';
    else if (char === '>') out += '&gt;';
    else out += char;
  }
  return out;
}

function xmlAttr(value: string): string {
  return xmlText(value).replace(/"/g, '&quot;');
}

function extension(mediaType: OfficeMedia['mediaType']): string {
  if (mediaType === 'image/png') return 'png';
  if (mediaType === 'image/jpeg') return 'jpg';
  return 'mp4';
}

function mediaName(
  kind: 'image' | 'video',
  index: number,
  mediaType: OfficeMedia['mediaType'],
): string {
  return `${kind === 'image' ? 'image' : 'video'}${index}.${extension(mediaType)}`;
}

interface NamedMedia extends OfficeMedia {
  fileName: string;
}

function nameMedia(items: readonly OfficeMedia[]): NamedMedia[] {
  return items.map((item, index) => ({
    ...item,
    fileName: mediaName(item.kind, index + 1, item.mediaType),
  }));
}

function stemOf(name: string): string {
  const base = name.split('/').pop() ?? name;
  const dot = base.lastIndexOf('.');
  return (dot === -1 ? base : base.slice(0, dot)).toLowerCase();
}

/** The still named like the film. The first picture is only the fallback. */
function posterFor(videoName: string, images: readonly NamedMedia[]): NamedMedia | undefined {
  const stem = stemOf(videoName);
  return images.find((image) => stemOf(image.name) === stem) ?? images[0];
}

async function zipPackage(files: ReadonlyMap<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, body] of files) {
    if (typeof body === 'string') zip.file(name, body);
    else zip.file(name, body, { compression: 'STORE' });
  }
  const out = await zip.generateAsync({ type: 'uint8array' });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

function contentTypes(overrides: readonly string[], defaults: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
${defaults.join('\n')}
${overrides.join('\n')}
</Types>`;
}

function relationships(items: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${items.join('\n')}
</Relationships>`;
}

function rel(id: string, type: string, target: string): string {
  return `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
}

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function textLines(text: string): string[] {
  return text.split(/\r\n|\n|\r/);
}

function textShape(
  id: number,
  text: string,
  x: number,
  y: number,
  cx: number,
  cy: number,
  size: number,
  ink?: string,
): string {
  const fill = ink ? `<a:solidFill><a:srgbClr val="${ink}"/></a:solidFill>` : '';
  const runs = textLines(text)
    .map((line, index) => {
      const br = index === 0 ? '' : '<a:br/>';
      return `${br}<a:r><a:rPr lang="en-US" sz="${size}" dirty="0">${fill}</a:rPr><a:t xml:space="preserve">${xmlText(line)}</a:t></a:r>`;
    })
    .join('');
  return `<p:sp>
  <p:nvSpPr><p:cNvPr id="${id}" name="Text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
    <a:noFill/>
  </p:spPr>
  <p:txBody>
    <a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/>
    <a:lstStyle/>
    <a:p>${runs}</a:p>
  </p:txBody>
</p:sp>`;
}

function pictureShape(
  id: number,
  name: string,
  relId: string,
  video?: { link: string; embed: string },
): string {
  const nv = video
    ? `<p:cNvPr id="${id}" name="${xmlAttr(name)}"><a:hlinkClick r:id="" action="ppaction://media"/></p:cNvPr>
    <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
    <p:nvPr>
      <a:videoFile r:link="${video.link}"/>
      <p:extLst>
        <p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}">
          <p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="${video.embed}"/>
        </p:ext>
      </p:extLst>
    </p:nvPr>`
    : `<p:cNvPr id="${id}" name="${xmlAttr(name)}"/>
    <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
    <p:nvPr/>`;
  return `<p:pic>
  <p:nvPicPr>${nv}</p:nvPicPr>
  <p:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
  <p:spPr>
    <a:xfrm><a:off x="457200" y="1600200"/><a:ext cx="${PICTURE_CX}" cy="${PICTURE_CY}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
  </p:spPr>
</p:pic>`;
}

function slideXml(shapes: string, background?: string): string {
  const ground = background
    ? `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${background}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    ${ground}
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapes}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

interface BuiltSlide {
  xml: string;
  rels: string[];
}

interface SlidePaint {
  background: string;
  highlight: string;
  ink: string;
}

function hexChannel(value: string): string | null {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  return match?.[1]?.toUpperCase() ?? null;
}

function slidePaint(theme: ProposalDocument['theme']): SlidePaint | null {
  if (!theme) return null;
  const background = hexChannel(theme.background);
  const highlight = hexChannel(theme.highlight);
  const ink = hexChannel(theme.ink);
  if (!background || !highlight || !ink) return null;
  return { background, highlight, ink };
}

function highlightRule(color: string): string {
  return `<p:sp>
  <p:nvSpPr><p:cNvPr id="4" name="Rule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="457200" y="1005840"/><a:ext cx="1828800" cy="45720"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
    <a:solidFill><a:srgbClr val="${color}"/></a:solidFill>
  </p:spPr>
</p:sp>`;
}

function notesXml(text: string): string {
  const runs = textLines(text)
    .map((line, index) => {
      const br = index === 0 ? '' : '<a:br/>';
      return `${br}<a:r><a:rPr lang="en-US" dirty="0"/><a:t xml:space="preserve">${xmlText(line)}</a:t></a:r>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p>${runs}</a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`;
}

function textSlide(title: string, body: string, paint: SlidePaint | null): BuiltSlide {
  const shapes = [
    textShape(2, title, 457_200, 365_760, 11_247_120, 640_080, 3200, paint?.ink),
    ...(paint ? [highlightRule(paint.highlight)] : []),
    ...(body === ''
      ? []
      : [textShape(3, body, 457_200, 1_188_720, 11_247_120, 4_572_000, 2000, paint?.ink)]),
  ];
  return { xml: slideXml(shapes.join('\n'), paint?.background), rels: [] };
}

function imageSlide(
  title: string,
  name: string,
  fileName: string,
  paint: SlidePaint | null,
): BuiltSlide {
  return {
    xml: slideXml(
      [
        textShape(2, title, 457_200, 274_320, 11_247_120, 548_640, 2800, paint?.ink),
        ...(paint ? [highlightRule(paint.highlight)] : []),
        textShape(3, name, 457_200, 822_960, 11_247_120, 365_760, 1400, paint?.ink),
        pictureShape(paint ? 5 : 4, name, 'rId1'),
      ].join('\n'),
      paint?.background,
    ),
    rels: [rel('rId1', `${REL_NS}/image`, `../media/${fileName}`)],
  };
}

function videoSlide(
  name: string,
  fileName: string,
  poster: string,
  paint: SlidePaint | null,
): BuiltSlide {
  return {
    xml: slideXml(
      [
        textShape(2, 'Video', 457_200, 274_320, 11_247_120, 548_640, 2800, paint?.ink),
        ...(paint ? [highlightRule(paint.highlight)] : []),
        textShape(3, name, 457_200, 822_960, 11_247_120, 365_760, 1400, paint?.ink),
        pictureShape(paint ? 5 : 4, name, 'rId1', { link: 'rId2', embed: 'rId3' }),
      ].join('\n'),
      paint?.background,
    ),
    rels: [
      rel('rId1', `${REL_NS}/image`, `../media/${poster}`),
      rel('rId2', `${REL_NS}/video`, `../media/${fileName}`),
      rel(
        'rId3',
        'http://schemas.microsoft.com/office/2007/relationships/media',
        `../media/${fileName}`,
      ),
    ],
  };
}

export async function proposalPptx(
  doc: ProposalDocument,
  media: readonly OfficeMedia[],
): Promise<Uint8Array> {
  const images = nameMedia(media.filter((item) => item.kind === 'image'));
  const videos = nameMedia(media.filter((item) => item.kind === 'video'));
  const files = new Map<string, string | Uint8Array>();
  for (const image of images) files.set(`ppt/media/${image.fileName}`, image.bytes);
  for (const video of videos) files.set(`ppt/media/${video.fileName}`, video.bytes);
  if (!images[0]) files.set('ppt/media/poster.png', POSTER_PNG);

  const paint = slidePaint(doc.theme);
  const slides: BuiltSlide[] = [
    textSlide(doc.title, doc.companyLabel, paint),
    ...doc.sections.map((section) => textSlide(section.label, section.value, paint)),
    ...images.map((image) => imageSlide('Picture', image.name, image.fileName, paint)),
    ...videos.map((video) =>
      videoSlide(
        video.name,
        video.fileName,
        posterFor(video.name, images)?.fileName ?? 'poster.png',
        paint,
      ),
    ),
  ];

  const textCount = 1 + doc.sections.length;
  slides.forEach((slide, index) => {
    const n = index + 1;
    if (n <= textCount) {
      const note =
        n === 1
          ? [doc.title, doc.companyLabel].filter((line) => line !== '').join('\n')
          : (doc.sections[n - 2]?.value ?? '');
      files.set(`ppt/notesSlides/notesSlide${n}.xml`, notesXml(note));
      slide.rels.push(rel('rId1', `${REL_NS}/notesSlide`, `../notesSlides/notesSlide${n}.xml`));
    }
    files.set(`ppt/slides/slide${n}.xml`, slide.xml);
    if (slide.rels.length > 0) {
      files.set(`ppt/slides/_rels/slide${n}.xml.rels`, relationships(slide.rels));
    }
  });

  const slideRels = slides.map((_, index) =>
    rel(`rId${index + 1}`, `${REL_NS}/slide`, `slides/slide${index + 1}.xml`),
  );
  files.set('ppt/_rels/presentation.xml.rels', relationships(slideRels));
  files.set(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">
  <p:sldIdLst>
${slides.map((_, index) => `    <p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join('\n')}
  </p:sldIdLst>
  <p:sldSz cx="${SLIDE_CX}" cy="${SLIDE_CY}"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`,
  );
  files.set(
    '_rels/.rels',
    relationships([rel('rId1', `${REL_NS}/officeDocument`, 'ppt/presentation.xml')]),
  );
  const overrides = [
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`,
    ...slides.map(
      (_, index) =>
        `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    ),
    ...slides
      .slice(0, 1 + doc.sections.length)
      .map(
        (_, index) =>
          `<Override PartName="/ppt/notesSlides/notesSlide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
      ),
  ];
  files.set(
    '[Content_Types].xml',
    contentTypes(overrides, [
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`,
      `<Default Extension="xml" ContentType="application/xml"/>`,
      `<Default Extension="png" ContentType="image/png"/>`,
      `<Default Extension="jpg" ContentType="image/jpeg"/>`,
      `<Default Extension="jpeg" ContentType="image/jpeg"/>`,
      `<Default Extension="mp4" ContentType="video/mp4"/>`,
    ]),
  );
  return zipPackage(files);
}

function docxParagraph(text: string, bold: boolean, ink?: string, rule?: string): string {
  const color = ink ? `<w:color w:val="${ink}"/>` : '';
  const props = bold
    ? `<w:rPr><w:b/><w:sz w:val="32"/>${color}</w:rPr>`
    : `<w:rPr><w:sz w:val="24"/>${color}</w:rPr>`;
  const border = rule
    ? `<w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="${rule}"/></w:pBdr></w:pPr>`
    : '';
  const runs = textLines(text)
    .map((line, index) => {
      const br = index === 0 ? '' : '<w:br/>';
      return `<w:r>${props}${br}<w:t xml:space="preserve">${xmlText(line)}</w:t></w:r>`;
    })
    .join('');
  return `<w:p>${border}${runs}</w:p>`;
}

function docxDrawing(id: number, name: string, imageRel: string, videoRel: string | null): string {
  const nv = videoRel
    ? `<pic:cNvPr id="${id}" name="${xmlAttr(name)}"><a:hlinkClick r:id="" action="ppaction://media"/></pic:cNvPr><pic:cNvPicPr/><pic:nvPr><a:videoFile r:link="${videoRel}"/></pic:nvPr>`
    : `<pic:cNvPr id="${id}" name="${xmlAttr(name)}"/><pic:cNvPicPr/><pic:nvPr/>`;
  return `<w:p><w:r><w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="${PICTURE_CX}" cy="${PICTURE_CY}"/>
      <wp:effectExtent l="0" t="0" r="0" b="0"/>
      <wp:docPr id="${id}" name="${xmlAttr(name)}"/>
      <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic>
            <pic:nvPicPr>${nv}</pic:nvPicPr>
            <pic:blipFill><a:blip r:embed="${imageRel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
            <pic:spPr>
              <a:xfrm><a:off x="0" y="0"/><a:ext cx="${PICTURE_CX}" cy="${PICTURE_CY}"/></a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            </pic:spPr>
          </pic:pic>
        </a:graphicData>
      </a:graphic>
    </wp:inline>
  </w:drawing></w:r></w:p>`;
}

export async function proposalDocx(
  doc: ProposalDocument,
  media: readonly OfficeMedia[],
): Promise<Uint8Array> {
  const images = nameMedia(media.filter((item) => item.kind === 'image'));
  const videos = nameMedia(media.filter((item) => item.kind === 'video'));
  const files = new Map<string, string | Uint8Array>();
  for (const image of images) files.set(`word/media/${image.fileName}`, image.bytes);
  for (const video of videos) files.set(`word/media/${video.fileName}`, video.bytes);
  if (!images[0]) files.set('word/media/poster.png', POSTER_PNG);

  const paint = slidePaint(doc.theme);
  const rels: string[] = [];
  const paragraphs: string[] = [
    docxParagraph(doc.title, true, paint?.ink, paint?.highlight),
    docxParagraph(doc.companyLabel, false, paint?.ink),
  ];
  let relCount = 1;
  let drawingId = 2;
  for (const section of doc.sections) {
    paragraphs.push(
      docxParagraph(section.label, true, paint?.ink),
      docxParagraph(section.value, false, paint?.ink),
    );
  }
  const imageRelByFile = new Map<string, string>();
  for (const image of images) {
    const id = `rId${relCount}`;
    relCount += 1;
    imageRelByFile.set(image.fileName, id);
    rels.push(rel(id, `${REL_NS}/image`, `media/${image.fileName}`));
    paragraphs.push(
      docxParagraph('Picture', true, paint?.ink),
      docxParagraph(image.name, false, paint?.ink),
    );
    paragraphs.push(docxDrawing(drawingId, image.name, id, null));
    drawingId += 1;
  }
  if (!images[0]) {
    const posterRel = `rId${relCount}`;
    relCount += 1;
    rels.push(rel(posterRel, `${REL_NS}/image`, 'media/poster.png'));
    imageRelByFile.set('poster.png', posterRel);
  }
  for (const video of videos) {
    const id = `rId${relCount}`;
    relCount += 1;
    rels.push(rel(id, `${REL_NS}/video`, `media/${video.fileName}`));
    const poster = posterFor(video.name, images);
    const posterRel = poster
      ? imageRelByFile.get(poster.fileName)
      : imageRelByFile.get('poster.png');
    paragraphs.push(
      docxParagraph('Video', true, paint?.ink),
      docxParagraph(video.name, false, paint?.ink),
    );
    paragraphs.push(docxDrawing(drawingId, video.name, posterRel ?? id, id));
    drawingId += 1;
  }

  if (paint) {
    const settingsId = `rId${relCount}`;
    rels.push(rel(settingsId, `${REL_NS}/settings`, 'settings.xml'));
    files.set(
      'word/settings.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:displayBackgroundShape/>
</w:settings>`,
    );
  }

  const ground = paint ? `<w:background w:color="${paint.background}"/>` : '';
  files.set(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  ${ground}
  <w:body>
    ${paragraphs.join('\n')}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`,
  );
  files.set('word/_rels/document.xml.rels', relationships(rels));
  files.set(
    '_rels/.rels',
    relationships([rel('rId1', `${REL_NS}/officeDocument`, 'word/document.xml')]),
  );
  files.set(
    '[Content_Types].xml',
    contentTypes(
      [
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`,
        ...(paint
          ? [
              `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>`,
            ]
          : []),
      ],
      [
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`,
        `<Default Extension="xml" ContentType="application/xml"/>`,
        `<Default Extension="png" ContentType="image/png"/>`,
        `<Default Extension="jpg" ContentType="image/jpeg"/>`,
        `<Default Extension="jpeg" ContentType="image/jpeg"/>`,
        `<Default Extension="mp4" ContentType="video/mp4"/>`,
      ],
    ),
  );
  return zipPackage(files);
}
