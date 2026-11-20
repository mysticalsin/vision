globalThis.degradePage = async function degradePage(payload) {
  const random = (function mulberry32(start) {
    let state = start >>> 0;
    return function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  })(payload.seed);
  const image = new Image();
  image.src = 'data:image/png;base64,' + payload.bytes;
  await image.decode();
  const radians = (payload.skew * Math.PI) / 180;
  const sin = Math.abs(Math.sin(radians));
  const cos = Math.abs(Math.cos(radians));
  const width = Math.ceil(image.width * cos + image.height * sin);
  const height = Math.ceil(image.width * sin + image.height * cos);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate(radians);
  if (payload.blur > 0) ctx.filter = 'blur(' + payload.blur + 'px)';
  ctx.drawImage(image, -image.width / 2, -image.height / 2);
  ctx.restore();
  const frame = ctx.getImageData(0, 0, width, height);
  const data = frame.data;
  for (let i = 0; i < data.length; i += 4) {
    const delta = (random() + random() + random() - 1.5) * payload.noise;
    data[i] = Math.max(0, Math.min(255, data[i] + delta));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + delta));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + delta));
  }
  ctx.putImageData(frame, 0, 0);
  return canvas.toDataURL('image/jpeg', payload.quality / 100);
};
