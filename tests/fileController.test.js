// Avatars/logos are streamed from the private bucket; nothing else is served.
const { Readable } = require('stream');

const makeRes = () => {
  const res = { headers: {}, statusCode: 200, chunks: [] };
  res.set = (h, v) => { Object.assign(res.headers, typeof h === 'string' ? { [h]: v } : h); return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.ended = true; return res; };
  res.end = () => { res.ended = true; return res; };
  return res;
};

describe('fileController.serveImage', () => {
  let getObject;
  const load = () => {
    jest.resetModules();
    getObject = jest.fn();
    jest.doMock('../config/storage', () => ({
      getObject: (...a) => getObject(...a),
      isPublicImageKey: (k) => /^(avatars|company-logos)\/[A-Za-z0-9._-]{1,200}$/.test(k),
    }));
    jest.doMock('../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
    return require('../controllers/fileController');
  };

  test('refuses anything that is not an avatar or a logo (resumes are never public)', async () => {
    const { serveImage } = load();
    const res = makeRes();
    await serveImage({ params: { folder: 'resumes', name: '1-ab-cv.pdf' } }, res);
    expect(res.statusCode).toBe(404);
    expect(getObject).not.toHaveBeenCalled();
  });

  test('404 when the file is not in the bucket', async () => {
    const { serveImage } = load();
    getObject.mockRejectedValue(Object.assign(new Error('nope'), { name: 'NoSuchKey' }));
    const res = makeRes();
    await serveImage({ params: { folder: 'avatars', name: 'gone.png' } }, res);
    expect(res.statusCode).toBe(404);
  });

  test('streams the image with cache + cross-origin headers so <img> works from the website', async () => {
    const { serveImage } = load();
    getObject.mockResolvedValue({ Body: Readable.from([Buffer.from('PNGDATA')]), ContentType: 'image/png', ContentLength: 7 });
    const res = makeRes();
    // A writable "response" that collects the piped bytes.
    const { Writable } = require('stream');
    const sink = new Writable({ write(chunk, _e, cb) { res.chunks.push(chunk); cb(); } });
    Object.assign(sink, res, { set: res.set, status: res.status, json: res.json });
    sink.headers = res.headers;
    await serveImage({ params: { folder: 'avatars', name: '1-ab-me.png' }, fresh: false }, sink);
    await new Promise((r) => setImmediate(r));
    expect(res.headers['Content-Type']).toBe('image/png');
    expect(res.headers['Cross-Origin-Resource-Policy']).toBe('cross-origin');
    expect(res.headers['Cache-Control']).toMatch(/immutable/);
    expect(Buffer.concat(res.chunks).toString()).toBe('PNGDATA');
  });

  test('never lets a non-image type through (e.g. an HTML file renamed .png)', async () => {
    const { serveImage } = load();
    getObject.mockResolvedValue({ Body: Readable.from([Buffer.from('<script>')]), ContentType: 'text/html' });
    const { Writable } = require('stream');
    const sink = new Writable({ write(_c, _e, cb) { cb(); } });
    const headers = {};
    sink.set = (h, v) => { Object.assign(headers, typeof h === 'string' ? { [h]: v } : h); return sink; };
    await serveImage({ params: { folder: 'avatars', name: 'x.png' }, fresh: false }, sink);
    expect(headers['Content-Type']).toBe('application/octet-stream');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
  });
});
