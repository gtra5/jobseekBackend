/**
 * Which websites may talk to this API.
 *
 * FRONTEND_URL can be one address or several separated by commas, e.g.
 *   FRONTEND_URL=https://voraq.com,https://www.voraq.com
 * A trailing slash is ignored ("https://voraq.com/" and "https://voraq.com" are the same),
 * because browsers send the origin WITHOUT a slash and an exact match is required.
 */
const DEV_ORIGINS = ['https://voraq-three.vercel.app','http://localhost:5173', 'http://localhost:5174', 'http://localhost:5175', 'https://voraq.pxxlspace.cv'];

const clean = (url) => String(url || '').trim().replace(/\/+$/, '');

const configuredOrigins = () => (process.env.FRONTEND_URL || '').split(',').map(clean).filter(Boolean);

const allowedOrigins = () => [...new Set([...configuredOrigins(), ...DEV_ORIGINS])];

/** The main website address, used when building links inside emails and payment redirects. */
const primaryFrontendUrl = () => configuredOrigins()[0] || DEV_ORIGINS[0];

module.exports = { allowedOrigins, primaryFrontendUrl, configuredOrigins };
