// Cloudflare R2 storage configuration: endpoint, public URLs, and S3-client settings.
describe('config/storage (Cloudflare R2)', () => {
  const load = (env) => {
    jest.resetModules();
    jest.doMock('../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
    ['R2_ACCOUNT_ID', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME', 'API_PUBLIC_URL'].forEach((k) => delete process.env[k]);
    Object.assign(process.env, env);
    return require('../config/storage');
  };
  const base = { R2_ACCOUNT_ID: 'acct123', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_BUCKET_NAME: 'uploads', API_PUBLIC_URL: 'https://api.example.com' };

  test('builds the R2 endpoint from the account id', () => {
    expect(load(base).r2Endpoint).toBe('https://acct123.r2.cloudflarestorage.com');
  });

  test('an explicit R2_ENDPOINT (jurisdiction bucket) wins', () => {
    expect(load({ ...base, R2_ENDPOINT: 'https://acct123.eu.r2.cloudflarestorage.com' }).r2Endpoint).toBe('https://acct123.eu.r2.cloudflarestorage.com');
  });

  test('file addresses point at this API (the bucket stays private), ignoring a trailing slash', () => {
    const { fileUrl } = load({ ...base, API_PUBLIC_URL: 'https://api.example.com/' });
    expect(fileUrl('avatars/a.png')).toBe('https://api.example.com/api/files/avatars/a.png');
  });

  test('without API_PUBLIC_URL the address of the incoming request is used', () => {
    const { API_PUBLIC_URL, ...noBase } = base; // eslint-disable-line no-unused-vars
    const { fileUrl } = load(noBase);
    const req = { protocol: 'https', get: () => 'api.myapp.com' };
    expect(fileUrl('avatars/a.png', req)).toBe('https://api.myapp.com/api/files/avatars/a.png');
  });

  test('only avatars and logos count as public images; resumes never do', () => {
    const { isPublicImageKey, isResumeKey } = load(base);
    expect(isPublicImageKey('avatars/1-ab-me.png')).toBe(true);
    expect(isPublicImageKey('company-logos/1-ab-logo.webp')).toBe(true);
    expect(isPublicImageKey('resumes/1-ab-cv.pdf')).toBe(false);
    expect(isPublicImageKey('avatars/../resumes/cv.pdf')).toBe(false);
    expect(isResumeKey('resumes/1-ab-cv.pdf')).toBe(true);
    expect(isResumeKey('avatars/1-ab-me.png')).toBe(false);
  });

  test('keyFromUrl recovers the storage key from addresses saved by older versions', () => {
    const { keyFromUrl } = load(base);
    expect(keyFromUrl('https://pub-abc.r2.dev/avatars/1-ab-me.png')).toBe('avatars/1-ab-me.png');
    expect(keyFromUrl('https://acct.r2.cloudflarestorage.com/voraq-user-files/resumes/1-ab-cv.pdf')).toBe('resumes/1-ab-cv.pdf');
    expect(keyFromUrl('http://localhost:5000/api/files/company-logos/1-ab-l.png')).toBe('company-logos/1-ab-l.png');
    expect(keyFromUrl('https://example.com/something/else.pdf')).toBeNull();
    expect(keyFromUrl(null)).toBeNull();
  });

  test('warns when R2 is not configured', () => {
    load({});
    expect(require('../utils/logger').logger.warn).toHaveBeenCalledWith(expect.stringMatching(/R2 is not fully configured/));
  });

  test('uses R2 settings: region "auto" and path-style addressing', async () => {
    const { s3Client } = load(base);
    expect(await s3Client.config.region()).toBe('auto');
    expect(s3Client.config.forcePathStyle).toBe(true);
  });

  test('the upload service is available', () => {
    load(base);
    const { generateUploadUrl } = require('../services/uploadService');
    expect(typeof generateUploadUrl).toBe('function');
  });

  // Regression: utils/logger exports { logger, ... }. The storage code once imported the whole
  // module and called logger.info() on it, which threw AFTER a successful upload and made every
  // upload fail. This test uses the REAL logger and a local S3-compatible server to prove an upload completes.
  describe('real upload through the real logger (no mocks)', () => {
    const http = require('http');
    let server; let seen;

    beforeAll((done) => {
      server = http.createServer((req, res) => {
        const chunks = []; req.on('data', (c) => chunks.push(c));
        req.on('end', () => { seen = { method: req.method, url: req.url, headers: req.headers, bytes: Buffer.concat(chunks).length }; res.writeHead(200, { ETag: '"x"' }); res.end(); });
      }).listen(0, done);
    });
    afterAll((done) => { server.close(done); });

    test('uploadFileBuffer stores the file and returns this API\'s address for it', async () => {
      jest.resetModules();
      jest.dontMock('../utils/logger');
      ['R2_ACCOUNT_ID', 'R2_ENDPOINT'].forEach((k) => delete process.env[k]);
      Object.assign(process.env, {
        R2_ENDPOINT: `http://127.0.0.1:${server.address().port}`, R2_ACCESS_KEY_ID: 'AKIAEXAMPLE0000000000',
        R2_SECRET_ACCESS_KEY: 'secretexample', R2_BUCKET_NAME: 'jobseek-uploads', API_PUBLIC_URL: 'https://api.example.com',
      });
      const { uploadFileBuffer } = require('../services/uploadService');

      const result = await uploadFileBuffer(Buffer.alloc(2048, 1), 'me.png', 'image/png', 'avatars');

      expect(seen.method).toBe('PUT');
      expect(seen.url).toMatch(/^\/jobseek-uploads\/avatars\/.+me\.png/); // path-style: /<bucket>/<key>
      expect(seen.bytes).toBe(2048);
      expect(seen.headers.authorization).toMatch(/AWS4-HMAC-SHA256/);
      expect(Object.keys(seen.headers).filter((h) => h.startsWith('x-amz-checksum'))).toEqual([]); // R2 rejects default checksums
      expect(result.publicUrl).toMatch(/^https:\/\/api\.example\.com\/api\/files\/avatars\/.+me\.png$/);
    });
  });
});
