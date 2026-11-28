import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import type { ProposalDocument } from '@vision/core';
import { parseDocument } from '../knowledge/parse.js';
import { proposalDocx, proposalPptx, type OfficeMedia } from './office.js';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0x02, 0xfe, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const MP4 = Uint8Array.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
]);

const doc: ProposalDocument = {
  title: 'TEST Harbour bid',
  companyLabel: 'Mantu',
  sections: [
    { id: 'buyer', label: 'Buyer', value: 'TEST Harbour' },
    { id: 'price', label: 'Pricing', value: 'EUR 500 a day' },
  ],
  images: [{ id: 'pic', kind: 'image', name: 'harbour.png' }],
  videos: [{ id: 'clip', kind: 'video', name: 'harbour.mp4' }],
};

const media: OfficeMedia[] = [
  { id: 'pic', kind: 'image', name: 'harbour.png', mediaType: 'image/png', bytes: PNG },
  { id: 'clip', kind: 'video', name: 'harbour.mp4', mediaType: 'video/mp4', bytes: MP4 },
];

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

async function entries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const zip = await JSZip.loadAsync(bytes);
  const out = new Map<string, Uint8Array>();
  for (const [name, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    out.set(name, await file.async('uint8array'));
  }
  return out;
}

describe('proposal office files', () => {
  it('places the picture and the video in the Word proposal and keeps the field text', async () => {
    const bytes = await proposalDocx(doc, media);
    const text = await parseDocument(bytes, DOCX);
    expect(text).toContain('TEST Harbour');
    expect(text).toContain('EUR 500 a day');
    expect(text).toContain('harbour.png');
    expect(text).toContain('harbour.mp4');
    const files = await entries(bytes);
    expect(files.get('word/media/image1.png')).toEqual(PNG);
    expect(files.get('word/media/video1.mp4')).toEqual(MP4);
    const rels = new TextDecoder().decode(files.get('word/_rels/document.xml.rels'));
    expect(rels).toContain('relationships/image');
    expect(rels).toContain('relationships/video');
    expect(rels).toContain('media/video1.mp4');
  });

  it('keeps a two-line field on two lines in Word and on the slide', async () => {
    const lined: ProposalDocument = {
      title: 'The film',
      companyLabel: 'Amaris',
      sections: [{ id: 'film', label: 'Film', value: 'Talk to Data\n/landings/amaris.mp4' }],
      images: [],
      videos: [],
    };
    const word = new TextDecoder().decode(
      (await entries(await proposalDocx(lined, []))).get('word/document.xml'),
    );
    expect(word).toContain('<w:br/>');
    expect(word).not.toContain('Talk to Data\n/landings/amaris.mp4');
    const slides = await entries(await proposalPptx(lined, []));
    const slide = [...slides.entries()]
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .map(([, bytes]) => new TextDecoder().decode(bytes))
      .join('\n');
    expect(slide).toContain('<a:br/>');
    expect(slide).not.toContain('Talk to Data\n/landings/amaris.mp4');
    expect(await parseDocument(await proposalDocx(lined, []), DOCX)).toContain(
      '/landings/amaris.mp4',
    );
  });

  it('puts the field text in the notes of that slide', async () => {
    const files = await entries(await proposalPptx(doc, []));
    const notes = files.get('ppt/notesSlides/notesSlide2.xml');
    expect(notes).toBeDefined();
    expect(new TextDecoder().decode(notes)).toContain('TEST Harbour');
    expect(new TextDecoder().decode(files.get('ppt/slides/_rels/slide2.xml.rels'))).toContain(
      'notesSlide2.xml',
    );
  });

  it('places the picture and the video on slides and keeps the field text', async () => {
    const bytes = await proposalPptx(doc, media);
    const text = await parseDocument(bytes, PPTX);
    expect(text).toContain('TEST Harbour bid');
    expect(text).toContain('TEST Harbour');
    expect(text).toContain('EUR 500 a day');
    expect(text).toContain('harbour.mp4');
    const files = await entries(bytes);
    expect(files.get('ppt/media/image1.png')).toEqual(PNG);
    expect(files.get('ppt/media/video1.mp4')).toEqual(MP4);
    const slideRels = [...files.keys()].filter((name) => name.endsWith('.rels'));
    const joined = slideRels.map((name) => new TextDecoder().decode(files.get(name))).join('\n');
    expect(joined).toContain('relationships/video');
    expect(joined).toContain('media/video1.mp4');
    expect(joined).toContain('media/image1.png');
  });

  it('uses the film still as the video poster, not the first picture', async () => {
    const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    const still: OfficeMedia[] = [
      { id: 'logo', kind: 'image', name: 'symbol-white.png', mediaType: 'image/png', bytes: PNG },
      { id: 'still', kind: 'image', name: 'harbour.jpg', mediaType: 'image/jpeg', bytes: jpg },
      { id: 'clip', kind: 'video', name: 'harbour.mp4', mediaType: 'video/mp4', bytes: MP4 },
    ];
    const filmed: ProposalDocument = {
      ...doc,
      images: [
        { id: 'logo', kind: 'image', name: 'symbol-white.png' },
        { id: 'still', kind: 'image', name: 'harbour.jpg' },
      ],
    };
    const slides = await entries(await proposalPptx(filmed, still));
    const videoRels = [...slides.entries()]
      .filter(([name]) => name.endsWith('.rels'))
      .map(([, bytes]) => new TextDecoder().decode(bytes))
      .find((text) => text.includes('media/video1.mp4'));
    expect(videoRels).toBeDefined();
    expect(videoRels).toContain('media/image2.jpg');
    expect(videoRels).not.toContain('media/image1.png');
    const word = await entries(await proposalDocx(filmed, still));
    const rels = new TextDecoder().decode(word.get('word/_rels/document.xml.rels'));
    const document = new TextDecoder().decode(word.get('word/document.xml'));
    const jpgRel = /Id="(rId\d+)" Type="[^"]*\/image" Target="media\/image2\.jpg"/.exec(rels);
    const videoEmbed = /<a:videoFile r:link="rId\d+"[\s\S]*?r:embed="(rId\d+)"/.exec(document);
    expect(jpgRel?.[1]).toBeDefined();
    expect(videoEmbed?.[1]).toBe(jpgRel?.[1]);
  });

  it('paints a landing theme onto the slides and the document', async () => {
    const themed: ProposalDocument = {
      ...doc,
      theme: { background: '#17121A', highlight: '#F8F060', ink: '#FFFFFF' },
    };
    const slides = await entries(await proposalPptx(themed, []));
    const first = new TextDecoder().decode(slides.get('ppt/slides/slide1.xml'));
    expect(first).toContain('17121A');
    expect(first).toContain('F8F060');
    expect(first).toContain('FFFFFF');
    const plain = new TextDecoder().decode(
      (await entries(await proposalPptx(doc, []))).get('ppt/slides/slide1.xml'),
    );
    expect(plain).not.toContain('17121A');
    const word = await entries(await proposalDocx(themed, []));
    const document = new TextDecoder().decode(word.get('word/document.xml'));
    expect(document).toContain('17121A');
    expect(document).toContain('F8F060');
    expect(document).toContain('FFFFFF');
    expect(new TextDecoder().decode(word.get('word/settings.xml'))).toContain(
      'displayBackgroundShape',
    );
  });

  it('paints the theme on the picture slide and the film slide', async () => {
    const themed: ProposalDocument = {
      ...doc,
      theme: { background: '#17121A', highlight: '#F8F060', ink: '#FFFFFF' },
    };
    const files = await entries(await proposalPptx(themed, media));
    const slides = [...files.entries()]
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .map(([, bytes]) => new TextDecoder().decode(bytes));
    const picture = slides.find((slide) => slide.includes('harbour.png'));
    const film = slides.find((slide) => slide.includes('>Video</a:t>'));
    expect(picture).toBeDefined();
    expect(film).toBeDefined();
    for (const slide of [picture, film]) {
      expect(slide).toContain('17121A');
      expect(slide).toContain('F8F060');
      expect(slide).toContain('FFFFFF');
    }
    const plain = [...(await entries(await proposalPptx(doc, media))).entries()]
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .map(([, bytes]) => new TextDecoder().decode(bytes))
      .find((slide) => slide.includes('harbour.png'));
    expect(plain).not.toContain('17121A');
  });

  it('drops a broken character from the slides and the Word file', async () => {
    const broken: ProposalDocument = {
      ...doc,
      title: 'Keep \uD800this 😀',
      sections: [{ id: 'buyer', label: 'Buyer', value: 'Line \uD800two' }],
    };
    const slides = await entries(await proposalPptx(broken, []));
    const slide = new TextDecoder().decode(slides.get('ppt/slides/slide1.xml'));
    const word = new TextDecoder().decode(
      (await entries(await proposalDocx(broken, []))).get('word/document.xml'),
    );
    expect(slide).not.toContain('\uFFFD');
    expect(word).not.toContain('\uFFFD');
    expect(slide).toContain('Keep this');
    expect(slide).toContain('😀');
    expect(word).toContain('Keep this');
    expect(word).toContain('😀');
    expect(word).toContain('Line two');
    expect(await parseDocument(await proposalPptx(broken, []), PPTX)).toContain('Keep this');
    expect(await parseDocument(await proposalDocx(broken, []), DOCX)).toContain('Line two');
  });
});
