/**
 * Turns a browser's "User-Agent" text into something a person can recognise in an email,
 * for example "Chrome on Windows" or "Safari on iPhone". Only the common cases are covered;
 * anything unknown falls back to a generic wording instead of showing raw technical text.
 */
const describeDevice = (userAgent) => {
  const ua = String(userAgent || '').slice(0, 400);
  if (!ua.trim()) return 'an unknown device';

  // Order matters: Edge, Opera and Samsung Internet all contain the word "Chrome", and Chrome contains "Safari".
  let browser = null;
  if (/Edg(e|A|iOS)?\//.test(ua)) browser = 'Microsoft Edge';
  else if (/OPR\/|Opera/.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser\//.test(ua)) browser = 'Samsung Internet';
  else if (/(Firefox|FxiOS)\//.test(ua)) browser = 'Firefox';
  else if (/(Chrome|CriOS)\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = 'Safari';
  else if (/curl|PostmanRuntime|axios|node-fetch|python-requests|okhttp/i.test(ua)) browser = 'an automated tool';

  // Android before Linux (Android UAs say "Linux"), and iPhone/iPad before Mac (iPad can say "Mac OS X").
  let os = null;
  if (/Windows/.test(ua)) os = 'Windows';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/iPhone/.test(ua)) os = 'iPhone';
  else if (/iPad/.test(ua)) os = 'iPad';
  else if (/Mac OS X|Macintosh/.test(ua)) os = 'Mac';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Linux/.test(ua)) os = 'Linux';

  if (browser && os) return `${browser} on ${os}`;
  return browser || os || 'an unknown device';
};

/** "::ffff:197.210.1.2" (an IPv4 address wrapped as IPv6) -> "197.210.1.2". Anything odd -> "unknown". */
const cleanIp = (ip) => {
  const value = String(ip || '').replace(/^::ffff:/i, '').trim();
  return /^[0-9a-f:.]{3,45}$/i.test(value) ? value : 'unknown';
};

module.exports = { describeDevice, cleanIp };
