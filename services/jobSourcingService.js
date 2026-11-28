/**
 * Job Sourcing Service
 * Aggregates external job listings from multiple APIs:
 * - Adzuna (requires APP_ID and APP_KEY)
 * - Findwork (requires Bearer token)
 * - JSearch via RapidAPI (requires RAPIDAPI_KEY)
 * - Remotive (public JSON)
 * - Arbeitnow (public JSON)
 * - LLM (Claude + live web search, requires ANTHROPIC_API_KEY — see
 *   fetchLLMJobs below. Unlike the sources above, this one costs money per
 *   call, so it is deliberately left OUT of the default "no sources given"
 *   list; it only runs when a caller explicitly asks for sources=llm.)
 */

const axios = require("axios");
const Anthropic = require("@anthropic-ai/sdk");
const xss = require("xss");
const cache = require("../utils/cache");
const PROFESSIONS = require("../constants/professions");

// Bounds every outbound call to a third-party job API. Without this, axios
// waits indefinitely by default — a single hung upstream API would hang
// the whole /external-jobs request along with it.
const EXTERNAL_API_TIMEOUT_MS = 8000;

/**
 * Build a stable cache key for external job fetches.
 * Only the parameters that actually affect the upstream requests are
 * included — page/limit/jobType/minSalary/maxSalary are applied AFTER the
 * fetch (pagination + filtering), so they must not bust the cache.
 * @param {Object} params - Search parameters
 * @param {Array<string>|null} sources - Sources being fetched
 * @returns {string} Stable cache key
 */
const getCacheKey = (params = {}, sources = null) =>
  JSON.stringify({
    keywords: params.keywords || "",
    location: params.location || "",
    category: params.category || "",
    remote: !!params.remote,
    days: params.days ? parseInt(params.days, 10) || 30 : 30,
    sources: sources ? [...sources].sort() : null,
  });

/**
 * Check if a job posting is recent (within specified days)
 * @param {string} postedAt - Job posting date string
 * @param {number} days - Number of days to consider as recent (default: 30)
 * @returns {boolean} True if job is recent
 */
const isRecentJob = (postedAt, days = 30) => {
  if (!postedAt) return false;

  const jobDate = new Date(postedAt);
  if (isNaN(jobDate.getTime())) return false;

  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - days);

  return jobDate >= cutoffDate;
};

/**
 * Filter jobs to only include recent postings
 * @param {Array} jobs - Array of job objects
 * @param {number} days - Number of days to consider as recent (default: 30)
 * @returns {Array} Filtered array of recent jobs
 */
const filterRecentJobs = (jobs, days = 30) => {
  return jobs.filter((job) => isRecentJob(job.postedAt, days));
};

/**
 * HTML -> readable plain text.
 * External APIs return descriptions as raw HTML (<p>, <li>, <br>) and some
 * return it entity-encoded (&lt;p&gt;). The frontend renders descriptions as
 * plain text, so any markup left in would show up as literal tags. This turns
 * block tags into line breaks / bullets, drops every other tag, and decodes
 * entities (&amp;, &nbsp;, &#39;, German umlauts ...).
 */
const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’",
  ldquo: "“", rdquo: "”", bull: "•", middot: "·", euro: "€",
  pound: "£", copy: "©", reg: "®", trade: "™", szlig: "ß",
  auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü",
  eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", ntilde: "ñ",
};

const decodeEntities = (str) =>
  str.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, entity) => {
    if (entity[0] === "#") {
      const code =
        entity[1].toLowerCase() === "x"
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    }
    return NAMED_ENTITIES[entity] ?? match;
  });

const htmlToText = (input) => {
  if (typeof input !== "string" || !input) return "";
  let text = input;

  // Entity-encoded HTML: decode once so the tags become real tags to strip.
  if (/&lt;\/?[a-z][^&]*&gt;/i.test(text)) text = decodeEntities(text);

  text = text
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|ul|ol|table|tr|section|article|blockquote)>/gi, "\n\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/li>/gi, "")
    .replace(/<[^>]+>/g, "");

  return decodeEntities(text)
    .replace(/\r/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

/**
 * Sanitize string to prevent XSS attacks
 * @param {string} str - String to sanitize
 * @returns {string} Sanitized string
 */
const sanitizeString = (str) => {
  if (typeof str !== "string") return str;
  return xss(str, {
    whiteList: {}, // No HTML tags allowed
    stripIgnoreTag: true,
    stripIgnoreTagBody: ["script"],
  });
};

/**
 * Sanitize job object recursively
 * @param {Object} job - Job object to sanitize
 * @returns {Object} Sanitized job object
 */
const sanitizeJob = (job) => {
  const sanitized = { ...job };

  const stringFields = [
    "title",
    "company",
    "location",
    "category",
    "profession",
    "applyUrl",
  ];
  stringFields.forEach((field) => {
    if (sanitized[field]) {
      sanitized[field] = sanitizeString(sanitized[field]);
    }
  });

  // Descriptions are converted to plain text (the frontend renders them as
  // text, so React escapes everything and no markup can execute).
  sanitized.description = htmlToText(job.description);

  // Sanitize arrays of strings
  if (sanitized.tags && Array.isArray(sanitized.tags)) {
    sanitized.tags = sanitized.tags.map((tag) => sanitizeString(tag));
  }

  return sanitized;
};

/**
 * Profession Mapping
 * Translates each external source's own category/tag values to the internal
 * taxonomy (constants/professions.js) at ingestion time — never at query time.
 * Anything that can't be mapped falls into "Other" instead of being dropped
 * or left untagged.
 */
const PROFESSION = Object.fromEntries(PROFESSIONS.map((p) => [p, p]));
const { Other: OTHER_PROFESSION } = PROFESSION;

// Exact, per-source dictionaries: source label (lowercased) -> taxonomy value.
// Used first; the generic keyword matcher below catches everything else.
const PROFESSION_DICT = {
  adzuna: {
    "it jobs": PROFESSION["Software Engineering & IT"],
    "software & web development jobs": PROFESSION["Software Engineering & IT"],
    "telecoms jobs": PROFESSION["Software Engineering & IT"],
    "accounting & finance jobs": PROFESSION["Finance & Accounting"],
    "healthcare & nursing jobs": PROFESSION["Healthcare"],
    "teaching jobs": PROFESSION["Education"],
    "sales jobs": PROFESSION["Marketing & Sales"],
    "marketing, advertising & pr jobs": PROFESSION["Marketing & Sales"],
    "pr, advertising & marketing jobs": PROFESSION["Marketing & Sales"],
    "retail jobs": PROFESSION["Marketing & Sales"],
    "legal jobs": PROFESSION["Legal"],
    "hr & recruitment jobs": PROFESSION["Human Resources"],
    "creative & design jobs": PROFESSION["Design & Creative"],
    "engineering jobs": PROFESSION["Engineering (Non-Software)"],
    "trade & construction jobs": PROFESSION["Engineering (Non-Software)"],
    "manufacturing jobs": PROFESSION["Engineering (Non-Software)"],
    "maintenance jobs": PROFESSION["Engineering (Non-Software)"],
    "customer services jobs": PROFESSION["Customer Support"],
    "admin jobs": PROFESSION["Operations & Admin"],
    "consultancy jobs": OTHER_PROFESSION,
    "graduate jobs": OTHER_PROFESSION,
    "social work jobs": OTHER_PROFESSION,
    "travel jobs": OTHER_PROFESSION,
    "other/general jobs": OTHER_PROFESSION,
  },
  findwork: {
    backend: PROFESSION["Software Engineering & IT"],
    frontend: PROFESSION["Software Engineering & IT"],
    "full-stack": PROFESSION["Software Engineering & IT"],
    "web development": PROFESSION["Software Engineering & IT"],
    "software development": PROFESSION["Software Engineering & IT"],
    devops: PROFESSION["Software Engineering & IT"],
    cloud: PROFESSION["Software Engineering & IT"],
    security: PROFESSION["Software Engineering & IT"],
    "data science": PROFESSION["Software Engineering & IT"],
    "machine learning": PROFESSION["Software Engineering & IT"],
    "mobile development": PROFESSION["Software Engineering & IT"],
    design: PROFESSION["Design & Creative"],
    marketing: PROFESSION["Marketing & Sales"],
    sales: PROFESSION["Marketing & Sales"],
    "customer support": PROFESSION["Customer Support"],
    finance: PROFESSION["Finance & Accounting"],
    legal: PROFESSION["Legal"],
    hr: PROFESSION["Human Resources"],
    other: OTHER_PROFESSION,
  },
  remotive: {
    "software development": PROFESSION["Software Engineering & IT"],
    "devops / sysadmin": PROFESSION["Software Engineering & IT"],
    "devops/sysadmin": PROFESSION["Software Engineering & IT"],
    data: PROFESSION["Software Engineering & IT"],
    qa: PROFESSION["Software Engineering & IT"],
    product: PROFESSION["Software Engineering & IT"],
    design: PROFESSION["Design & Creative"],
    marketing: PROFESSION["Marketing & Sales"],
    sales: PROFESSION["Marketing & Sales"],
    "customer support": PROFESSION["Customer Support"],
    "finance / legal": PROFESSION["Finance & Accounting"],
    "finance/legal": PROFESSION["Finance & Accounting"],
    "accounting / finance": PROFESSION["Finance & Accounting"],
    "accounting/finance": PROFESSION["Finance & Accounting"],
    "hr / talent": PROFESSION["Human Resources"],
    "hr/talent": PROFESSION["Human Resources"],
    copywriting: PROFESSION["Writing & Content"],
    writing: PROFESSION["Writing & Content"],
    education: PROFESSION["Education"],
    "medical & health": PROFESSION["Healthcare"],
    business: OTHER_PROFESSION,
    "non tech": OTHER_PROFESSION,
    other: OTHER_PROFESSION,
  },
};

// Generic keyword rules applied over a source's (category + tags) after the
// exact dictionaries miss. Maintains the "never left untagged" guarantee.
const PROFESSION_KEYWORD_RULES = [
  [
    /software|developer|programming|backend|frontend|full-stack|fullstack|devops|sysadmin|'it | it |engineer|engineering|code|data (science|engineer)|machine learning|ai\b|cloud|security|qa\b|web\b|mobile\b/,
    PROFESSION["Software Engineering & IT"],
  ],
  [
    /design|creative|ui\/ux|ux\b|artistic|graphic/,
    PROFESSION["Design & Creative"],
  ],
  [
    /marketing|sales|advertis|campaign|seo|growth|business development|retail/,
    PROFESSION["Marketing & Sales"],
  ],
  [
    /customer support|customer service|support (agent|specialist)|helpdesk|call center/,
    PROFESSION["Customer Support"],
  ],
  [
    /account|finance|banking|accountancy|audit|tax\b|payroll|bookkeeping/,
    PROFESSION["Finance & Accounting"],
  ],
  [
    /hr\b|human resource|recruitment|talent|people ops|hiring/,
    PROFESSION["Human Resources"],
  ],
  [
    /admin|operation|office (manager|admin)|executive (assistant|admin)|coordinat|logistics|facilit/,
    PROFESSION["Operations & Admin"],
  ],
  [
    /health|medical|nursing|clinical|pharma|patient|doctor|nurse/,
    PROFESSION["Healthcare"],
  ],
  [
    /teacher|teaching|education|tutor|training|curriculum|academic/,
    PROFESSION["Education"],
  ],
  [
    /write|writing|copywrit|content|editing|editorial|journalism|translator|blog/,
    PROFESSION["Writing & Content"],
  ],
  [/legal|law\b|attorney|paralegal|compliance|contract/, PROFESSION["Legal"]],
  [
    /civil|mechanical|electrical|construction|machin|manufactur|maintenance|architect/,
    PROFESSION["Engineering (Non-Software)"],
  ],
];

const canonicalKey = (label) =>
  String(label || "")
    .toLowerCase()
    .trim();

/**
 * Map a single external job to the internal profession taxonomy.
 * Order: exact source dictionary -> generic keyword rules -> "Other".
 * @param {string} source - External source name
 * @param {string} category - Source category label
 * @param {Array<string>} tags - Source tags
 * @param {string} title - Job title
 * @returns {string} A profession from constants/professions.js
 */
const mapSourceProfession = (source, category, tags = [], title = "") => {
  const dict = PROFESSION_DICT[source] || {};
  const direct = dict[canonicalKey(category)];
  if (direct) return direct;

  const haystack =
    `${category || ""} ${tags.join(" ") || ""} ${title || ""}`.toLowerCase();

  for (const [pattern, profession] of PROFESSION_KEYWORD_RULES) {
    if (pattern.test(haystack)) return profession;
  }

  return OTHER_PROFESSION;
};

/**
 * Normalize job data from various APIs to unified schema
 * @param {Object} job - Raw job data from external API
 * @param {string} source - API source name
 * @returns {Object} Normalized job object
 */
const normalizeJob = (job, source) => {
  const normalized = {
    id: null,
    title: "",
    company: "",
    location: "",
    description: "",
    jobType: "Full-time",
    salary: null,
    applyUrl: "",
    source: source,
    postedAt: null,
    category: "",
    profession: "",
    tags: [],
    remote: false,
  };

  switch (source) {
    case "adzuna":
      normalized.id = job.id || job.job_id;
      normalized.title = job.title || "";
      normalized.company = job.company?.display_name || "";
      normalized.location = job.location?.display_name || "";
      normalized.description = job.description || "";
      normalized.jobType = mapAdzunaContractType(job.contract_type);
      normalized.salary = parseAdzunaSalary(
        job.salary_min,
        job.salary_max,
        job.salary_currency,
      );
      normalized.applyUrl = job.redirect_url || job.url || "";
      normalized.postedAt = job.created || job.posted_at;
      normalized.category = job.category?.label || "";
      normalized.tags = job.tags || [];
      normalized.remote =
        job.location?.display_name?.toLowerCase().includes("remote") || false;
      break;

    case "findwork":
      normalized.id = job.id || job.slug;
      normalized.title = job.role || job.title || "";
      normalized.company = job.company_name || "";
      normalized.location = job.location || "";
      normalized.description = job.text || job.description || "";
      normalized.jobType = mapFindworkEmploymentType(job.employment_type);
      normalized.salary = job.salary
        ? { min: null, max: null, currency: "USD", text: job.salary }
        : null;
      normalized.applyUrl = job.url || job.apply_url || "";
      normalized.postedAt = job.posted_at || job.published_at;
      normalized.category = job.category || "";
      normalized.tags = job.tags || [];
      normalized.remote = job.remote || false;
      break;

    case "jsearch":
      normalized.id = job.job_id || job.job_id;
      normalized.title = job.job_title || "";
      normalized.company = job.employer_name || "";
      normalized.location = job.job_location || "";
      normalized.description = job.job_description || "";
      normalized.jobType = mapJSearchJobType(job.job_employment_type);
      normalized.salary = parseJSearchSalary(
        job.job_min_salary,
        job.job_max_salary,
        job.job_salary_currency,
      );
      normalized.applyUrl = job.job_apply_link || job.job_google_link || "";
      normalized.postedAt = job.job_posted_at_datetime_utc;
      normalized.category = job.job_category || "";
      normalized.tags = job.job_highlights?.Qualifications || [];
      normalized.remote = job.job_is_remote || false;
      break;

    case "remotive":
      normalized.id = job.id || job.slug;
      normalized.title = job.title || "";
      normalized.company = job.company_name || "";
      normalized.location = job.candidate_required_location || "Remote";
      normalized.description = job.description || "";
      normalized.jobType = mapRemotiveJobType(job.job_type);
      normalized.salary = job.salary
        ? { min: null, max: null, currency: "USD", text: job.salary }
        : null;
      normalized.applyUrl = job.url || job.apply_url || "";
      normalized.postedAt = job.publication_date || job.created_at;
      normalized.category = job.category || "";
      normalized.tags = job.tags || [];
      normalized.remote = true; // Remotive is exclusively remote
      break;

    case "remoteok":
      normalized.id = job.id || job.slug;
      normalized.title = job.position || job.title || "";
      normalized.company = job.company || "";
      normalized.location = job.location || "Remote";
      normalized.description = job.description || "";
      normalized.jobType = "Full-time"; // RemoteOK doesn't expose a contract-type field
      normalized.salary =
        job.salary_min || job.salary_max
          ? { min: job.salary_min || null, max: job.salary_max || null, currency: "USD" }
          : job.salaryMin || job.salaryMax
            ? { min: job.salaryMin || null, max: job.salaryMax || null, currency: "USD" }
            : null;
      normalized.applyUrl = job.url || job.apply_url || job.applyUrl || "";
      normalized.postedAt = job.date || null;
      normalized.category = job.tags?.[0] || "";
      normalized.tags = job.tags || [];
      normalized.remote = true; // RemoteOK is exclusively remote listings
      break;

    case "arbeitnow": {
      normalized.id = job.slug || job.id;
      normalized.title = job.title || "";
      normalized.company = job.company_name || "";
      normalized.location = job.location || "";
      normalized.description = job.description || "";
      normalized.jobType = job.job_types?.[0]
        ? mapArbeitnowJobType(job.job_types[0])
        : "Full-time";
      normalized.salary = job.salary
        ? { min: null, max: null, currency: "USD", text: job.salary }
        : null;
      normalized.applyUrl = job.url || job.apply_url || "";
      // Arbeitnow's created_at is a Unix timestamp in SECONDS, not an ISO
      // string — new Date() only understands milliseconds for a numeric input,
      // so this must be multiplied by 1000 or every job fails the "is this
      // recent" check and gets silently dropped.
      const rawPostedAt = job.created_at ?? job.published_at;
      normalized.postedAt =
        typeof rawPostedAt === "number"
          ? new Date(rawPostedAt * 1000).toISOString()
          : rawPostedAt;
      normalized.category = job.tags?.[0] || "";
      normalized.tags = job.tags || [];
      normalized.remote = job.remote || false;
      break;
    }

    case "llm":
      // Claude has already been prompted (see fetchLLMJobs) to return
      // objects shaped close to this schema, so this case is mostly
      // pass-through/defaulting rather than field-name remapping.
      normalized.id = job.id || job.applyUrl;
      normalized.title = job.title || "";
      normalized.company = job.company || "";
      normalized.location = job.location || "";
      normalized.description = job.description || "";
      normalized.jobType = job.jobType || "Full-time";
      normalized.salary =
        job.salaryMin || job.salaryMax
          ? {
              min: job.salaryMin ?? null,
              max: job.salaryMax ?? null,
              currency: job.salaryCurrency || "USD",
            }
          : null;
      normalized.applyUrl = job.applyUrl || "";
      normalized.postedAt = job.postedAt || null;
      normalized.category = job.category || "";
      normalized.tags = Array.isArray(job.tags) ? job.tags : [];
      normalized.remote = !!job.remote;
      break;

    default:
      throw new Error(`Unknown source: ${source}`);
  }

  // Tag the job with an internal taxonomy profession at ingestion time.
  normalized.profession = mapSourceProfession(
    source,
    normalized.category,
    normalized.tags,
    normalized.title,
  );

  // Sanitize the normalized job to prevent XSS
  return sanitizeJob(normalized);
};

/**
 * Map Adzuna contract types to standard job types
 */
const mapAdzunaContractType = (contractType) => {
  const typeMap = {
    full_time: "Full-time",
    part_time: "Part-time",
    contract: "Contract",
    permanent: "Full-time",
    temporary: "Contract",
    internship: "Contract",
  };
  return typeMap[contractType?.toLowerCase()] || "Full-time";
};

/**
 * Map Findwork employment types to standard job types
 */
const mapFindworkEmploymentType = (employmentType) => {
  const typeMap = {
    "full-time": "Full-time",
    "part-time": "Part-time",
    contract: "Contract",
    freelance: "Contract",
  };
  return typeMap[employmentType?.toLowerCase()] || "Full-time";
};

/**
 * Map JSearch employment types to standard job types
 */
const mapJSearchJobType = (jobType) => {
  if (!jobType) return "Full-time";
  const type = jobType.toLowerCase();
  if (type.includes("full")) return "Full-time";
  if (type.includes("part")) return "Part-time";
  if (type.includes("contract") || type.includes("freelance"))
    return "Contract";
  if (type.includes("remote")) return "Remote";
  return "Full-time";
};

/**
 * Map Remotive job types to standard job types
 */
const mapRemotiveJobType = (jobType) => {
  const typeMap = {
    "full-time": "Full-time",
    "part-time": "Part-time",
    contract: "Contract",
    freelance: "Contract",
  };
  return typeMap[jobType?.toLowerCase()] || "Full-time";
};

/**
 * Map Arbeitnow job types to standard job types
 */
const mapArbeitnowJobType = (jobType) => {
  const typeMap = {
    "full-time": "Full-time",
    "part-time": "Part-time",
    contract: "Contract",
    freelance: "Contract",
  };
  return typeMap[jobType?.toLowerCase()] || "Full-time";
};

/**
 * Parse Adzuna salary data
 */
const parseAdzunaSalary = (min, max, currency = "USD") => {
  if (!min && !max) return null;
  return {
    min: min || null,
    max: max || null,
    currency: currency || "USD",
    text: max ? `${currency} ${min} - ${max}` : `${currency} ${min}`,
  };
};

/**
 * Parse JSearch salary data
 */
const parseJSearchSalary = (min, max, currency = "USD") => {
  if (!min && !max) return null;
  return {
    min: min || null,
    max: max || null,
    currency: currency || "USD",
    text: max ? `${currency} ${min} - ${max}` : `${currency} ${min}`,
  };
};

/**
 * Fetch jobs from Adzuna API
 * @param {Object} params - Search parameters
 * @returns {Promise<Array>} Normalized jobs
 */
const fetchAdzunaJobs = async (params = {}) => {
  try {
    const {
      keywords = "",
      location = "",
      page = 1,
      limit = 10,
      days = 30,
    } = params;

    const appId = process.env.ADZUNA_APP_ID;
    const appKey = process.env.ADZUNA_APP_KEY;

    // Guard: skip the request entirely if credentials are missing
    if (!appId || !appKey) {
      console.warn(
        "Adzuna API credentials not configured — skipping Adzuna fetch",
      );
      return [];
    }

    const url = `https://api.adzuna.com/v1/api/jobs/us/search/${encodeURIComponent(page)}`;

    let response;
    try {
      response = await axios.get(url, {
        params: {
          app_id: appId,
          app_key: appKey,
          what: keywords,
          where: location,
          "content-type": "application/json",
          results_per_page: limit,
          days_old: days,
        },
        // Force axios to treat non-2xx as errors even if the body is HTML
        validateStatus: (status) => status >= 200 && status < 300,
        timeout: EXTERNAL_API_TIMEOUT_MS,
      });
    } catch (axiosError) {
      // Adzuna sometimes returns an Nginx HTML error page instead of JSON.
      // Detect that case and log a clean message instead of propagating the parse error.
      const contentType = axiosError.response?.headers?.["content-type"] || "";
      if (contentType.includes("text/html")) {
        console.warn(
          "Adzuna returned an HTML error page — likely a bad API key or rate limit. Status:",
          axiosError.response?.status,
        );
      } else {
        console.error("Adzuna request failed:", axiosError.message);
      }
      return [];
    }

    if (response.data?.results) {
      const jobs = response.data.results.map((job) =>
        normalizeJob(job, "adzuna"),
      );
      return filterRecentJobs(jobs, days);
    }
    return [];
  } catch (error) {
    console.error("Error processing Adzuna jobs:", error.message);
    return [];
  }
};

/**
 * Fetch jobs from Findwork API
 * @param {Object} params - Search parameters
 * @returns {Promise<Array>} Normalized jobs
 */
const fetchFindworkJobs = async (params = {}) => {
  try {
    const {
      keywords = "",
      location = "",
      remote = false,
      page = 1,
      days = 30,
    } = params;

    const apiKey = process.env.FINDWORK_API_KEY;

    if (!apiKey) {
      console.warn("Findwork API key not configured");
      return [];
    }

    const url = "https://www.findwork.dev/api/jobs/";
    const response = await axios.get(url, {
      headers: {
        Authorization: `Token ${apiKey}`,
      },
      params: {
        search: keywords,
        location: location,
        remote: remote,
        page: page,
      },
      timeout: EXTERNAL_API_TIMEOUT_MS,
    });

    if (response.data?.results) {
      const jobs = response.data.results.map((job) =>
        normalizeJob(job, "findwork"),
      );
      return filterRecentJobs(jobs, days);
    }
    return [];
  } catch (error) {
    console.error(
      "Error fetching Findwork jobs:",
      error.message,
      error.response?.data,
    );
    return [];
  }
};

/**
 * Fetch jobs from Remotive API (public)
 * @param {Object} params - Search parameters
 * @returns {Promise<Array>} Normalized jobs
 */
const fetchRemotiveJobs = async (params = {}) => {
  try {
    const { keywords = "", category = "", days = 30 } = params;

    let url = "https://remotive.com/api/remote-jobs";
    if (category) {
      url += `?category=${encodeURIComponent(category)}`;
    }

    const response = await axios.get(url, { timeout: EXTERNAL_API_TIMEOUT_MS });

    if (response.data?.jobs) {
      let jobs = response.data.jobs;

      // Filter by keywords if provided
      if (keywords) {
        const keywordLower = keywords.toLowerCase();
        jobs = jobs.filter(
          (job) =>
            job.title?.toLowerCase().includes(keywordLower) ||
            job.company_name?.toLowerCase().includes(keywordLower) ||
            job.description?.toLowerCase().includes(keywordLower),
        );
      }

      const normalizedJobs = jobs.map((job) => normalizeJob(job, "remotive"));
      return filterRecentJobs(normalizedJobs, days);
    }
    return [];
  } catch (error) {
    console.error("Error fetching Remotive jobs:", error.message);
    return [];
  }
};

/**
 * Fetch jobs from RemoteOK's public API — free, no key required.
 * RemoteOK's terms ask that results are attributed back to remoteok.com
 * when displayed (see the note above the "remote" tag in normalizeJob's
 * "remoteok" case, and keep a visible "via RemoteOK" / link on the job
 * card in the UI, the same as you'd credit any other external source).
 * @param {Object} params - Search parameters
 * @returns {Promise<Array>} Normalized jobs
 */
const fetchRemoteOKJobs = async (params = {}) => {
  try {
    const { keywords = "", days = 30 } = params;

    const url = "https://remoteok.com/api";
    const response = await axios.get(url, {
      timeout: EXTERNAL_API_TIMEOUT_MS,
      headers: { "User-Agent": "voraq-job-board/1.0" },
    });

    if (Array.isArray(response.data)) {
      // The very first element of a RemoteOK response is a legal/terms
      // notice, not a job — it has no "id", so filter it out rather than
      // slicing off index 0 (safer if that ever moves or is omitted).
      let jobs = response.data.filter((job) => job && job.id);

      if (keywords) {
        const keywordLower = keywords.toLowerCase();
        jobs = jobs.filter(
          (job) =>
            job.position?.toLowerCase().includes(keywordLower) ||
            job.company?.toLowerCase().includes(keywordLower) ||
            (job.tags || []).some((t) => t.toLowerCase().includes(keywordLower)),
        );
      }

      const normalizedJobs = jobs.map((job) => normalizeJob(job, "remoteok"));
      return filterRecentJobs(normalizedJobs, days);
    }
    return [];
  } catch (error) {
    console.error("Error fetching RemoteOK jobs:", error.message);
    return [];
  }
};

/**
 * Fetch jobs from Arbeitnow API (public)
 * @param {Object} params - Search parameters
 * @returns {Promise<Array>} Normalized jobs
 */
const fetchArbeitnowJobs = async (params = {}) => {
  try {
    const { keywords = "", days = 30 } = params;

    const url = "https://www.arbeitnow.com/api/job-board-api";
    const response = await axios.get(url, { timeout: EXTERNAL_API_TIMEOUT_MS });

    if (response.data?.data) {
      let jobs = response.data.data;

      // Filter by keywords if provided
      if (keywords) {
        const keywordLower = keywords.toLowerCase();
        jobs = jobs.filter(
          (job) =>
            job.title?.toLowerCase().includes(keywordLower) ||
            job.company_name?.toLowerCase().includes(keywordLower) ||
            job.description?.toLowerCase().includes(keywordLower),
        );
      }

      const normalizedJobs = jobs.map((job) => normalizeJob(job, "arbeitnow"));
      return filterRecentJobs(normalizedJobs, days);
    }
    return [];
  } catch (error) {
    console.error("Error fetching Arbeitnow jobs:", error.message);
    return [];
  }
};

// A separate, longer-lived cache from aggregateJobs' own 5-minute cache
// (see utils/cache.js DEFAULT_TTL). Every cache miss here is a paid web
// search plus a token-metered completion, so it is worth holding onto
// results far longer than the free/rate-limited sources do. Override with
// LLM_JOB_CACHE_TTL_MS if an hour is too long or too short for your traffic.
const LLM_CACHE_TTL_MS = parseInt(process.env.LLM_JOB_CACHE_TTL_MS, 10) || 60 * 60 * 1000;

let anthropicClient = null;
const getAnthropicClient = () => {
  if (!anthropicClient) {
    anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return anthropicClient;
};

/**
 * Fetch jobs using Claude with live web search, instead of a job-board API.
 * Claude is instructed to report ONLY roles it actually finds via search —
 * never to invent listings from memory — and to return them as JSON matching
 * (most of) the normalizeJob "llm" shape above.
 * @param {Object} params - Search parameters
 * @returns {Promise<Array>} Normalized jobs
 */
const fetchLLMJobs = async (params = {}) => {
  const { keywords = "", location = "", category = "", remote = false, limit = 10 } = params;

  if (!process.env.ANTHROPIC_API_KEY) {
    console.warn("ANTHROPIC_API_KEY not configured — skipping LLM job fetch");
    return [];
  }

  const cacheKey = `llm-jobs:${getCacheKey(params, ["llm"])}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const searchFor = [keywords, category].filter(Boolean).join(" ") || "jobs";
  const whereFor = remote ? "remote" : location || "any location";

  const prompt = `Search the web for up to ${Math.min(limit, 10)} real, currently open job
listings for "${searchFor}" (${whereFor}). Use your web search tool — do not
rely on anything you already know, job postings go stale in days.

Only include a listing if a search result actually shows it as open right
now. If you are not sure a field is correct, omit it rather than guessing —
never invent a company, URL, or salary.

Respond with ONLY a JSON array (no markdown fences, no commentary), where
each item has this shape:
{
  "title": string, "company": string, "location": string,
  "description": string (2-3 sentences), "jobType": "Full-time"|"Part-time"|"Contract"|"Internship",
  "applyUrl": string (the exact URL from the search result),
  "postedAt": string|null (ISO date, only if you actually saw one),
  "category": string, "tags": string[], "remote": boolean,
  "salaryMin": number|null, "salaryMax": number|null, "salaryCurrency": string|null
}
If you find nothing, respond with [].`;

  try {
    const response = await getAnthropicClient().messages.create({
      model: "claude-sonnet-5",
      max_tokens: 4096,
      messages: [{ role: "user", content: prompt }],
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }],
    });

    const textBlocks = response.content.filter((b) => b.type === "text").map((b) => b.text);
    const raw = textBlocks.join("\n").trim().replace(/^```(?:json)?|```$/g, "").trim();

    let items;
    try {
      items = JSON.parse(raw);
    } catch (parseErr) {
      console.error("LLM job fetch: could not parse response as JSON:", parseErr.message);
      return [];
    }
    if (!Array.isArray(items)) return [];

    // Deliberately NOT run through filterRecentJobs like the other sources:
    // search-result snippets rarely carry a clean, parseable posted date, so
    // filtering on postedAt here would silently drop most or all results.
    // Recency is instead enforced by the prompt itself ("currently open").
    const jobs = items
      .filter((item) => item && item.title && item.applyUrl)
      .map((item) => normalizeJob(item, "llm"));

    cache.set(cacheKey, jobs, LLM_CACHE_TTL_MS);
    return jobs;
  } catch (error) {
    console.error("Error fetching LLM-sourced jobs:", error.message);
    return [];
  }
};

// ---------------------------------------------------------------------
// Multi-user protection for external sources
// ---------------------------------------------------------------------
// The 5-minute aggregate cache above already stops repeat traffic for a
// search that's already cached. These two layers cover what it can't:

// 1. In-flight de-duplication. If many users search the exact same
// not-yet-cached query within the same moment, without this every one of
// them triggers their own full round of upstream calls before the first
// response comes back and gets cached. Concurrent callers for the same
// cache key now share one in-flight promise instead.
const inFlightAggregates = new Map();

// 2. A per-source call ceiling, independent of how many distinct
// (uncacheable) searches are running. This is what actually keeps you
// under each API's own rate limit when many different users are
// searching many different things at once — the cache alone can't, since
// each unique search is its own cache entry.
//
// Defaults are deliberately conservative placeholders, NOT verified
// numbers from any provider. Check Adzuna/Findwork/JSearch's own
// dashboards for your plan's real limit and set these env vars to match
// (with a little headroom); the public feeds (Remotive/Arbeitnow/
// RemoteOK) can safely run higher since they're free and generous.
// This limiter is per Node process/in-memory — correct for a single
// server instance. If you ever run more than one instance behind a load
// balancer, each instance counts separately, so move this to a shared
// store (e.g. Redis) at that point for a true combined limit.
const RATE_LIMIT_PER_MIN = {
  adzuna: parseInt(process.env.ADZUNA_RATE_LIMIT_PER_MIN, 10) || 30,
  findwork: parseInt(process.env.FINDWORK_RATE_LIMIT_PER_MIN, 10) || 30,
  remotive: parseInt(process.env.REMOTIVE_RATE_LIMIT_PER_MIN, 10) || 60,
  arbeitnow: parseInt(process.env.ARBEITNOW_RATE_LIMIT_PER_MIN, 10) || 60,
  remoteok: parseInt(process.env.REMOTEOK_RATE_LIMIT_PER_MIN, 10) || 60,
  llm: parseInt(process.env.LLM_RATE_LIMIT_PER_MIN, 10) || 10,
};
const sourceCallTimestamps = new Map(); // source -> array of call times (ms)

const isUnderRateLimit = (source) => {
  const limit = RATE_LIMIT_PER_MIN[source];
  if (!limit) return true; // no configured ceiling for this source
  const windowStart = Date.now() - 60_000;
  const recent = (sourceCallTimestamps.get(source) || []).filter((t) => t > windowStart);
  sourceCallTimestamps.set(source, recent);
  return recent.length < limit;
};

const recordSourceCall = (source) => {
  const recent = sourceCallTimestamps.get(source) || [];
  recent.push(Date.now());
  sourceCallTimestamps.set(source, recent);
};

/**
 * Aggregate jobs from all configured sources
 * @param {Object} params - Search parameters
 * @param {Array<string>} sources - Specific sources to fetch from (optional)
 * @returns {Promise<Object>} Aggregated jobs by source
 */
// Stale-while-revalidate tier. The 5-minute cache above is about freshness;
// this one is purely about latency. Every successful result is ALSO kept
// here, much longer, so that once a search has succeeded even once, a
// later caller whose 5-minute cache has expired gets served instantly from
// here while a real fetch quietly refreshes both caches in the background
// — instead of that caller paying the full external round trip.
//
// In practice this doesn't change how OFTEN the external APIs get called
// for a given search: before, a request after the 5-minute cache expired
// triggered one live fetch and the caller waited on it; now it still
// triggers exactly one fetch (still deduped and rate-limited exactly as
// before), the only difference is that caller doesn't have to wait for it.
const STALE_CACHE_TTL_MS = parseInt(process.env.EXTERNAL_JOBS_STALE_TTL_MS, 10) || 24 * 60 * 60 * 1000;

/**
 * Aggregate jobs from all configured sources
 * @param {Object} params - Search parameters
 * @param {Array<string>} sources - Specific sources to fetch from (optional)
 * @returns {Promise<Object>} Aggregated jobs by source
 */
/**
 * Lookup registry for external jobs.
 * External jobs have no database row, so the job detail page needs a way to
 * get ONE job by id. Every job that passes through aggregateJobs is remembered
 * here (24h), keyed by "source:id", so a click from any list/page/filter can be
 * resolved — not only jobs that happen to be in the first page of one query.
 */
const JOB_REGISTRY_TTL_MS = 24 * 60 * 60 * 1000;
const JOB_REGISTRY_MAX = 5000;
const jobRegistry = new Map();

const registerJobs = (resultsBySource) => {
  const stamp = Date.now();
  Object.values(resultsBySource || {}).forEach((jobs) => {
    (jobs || []).forEach((job) => {
      if (!job || job.id == null || !job.source) return;
      const key = `${job.source}:${job.id}`;
      jobRegistry.delete(key); // refresh insertion order
      jobRegistry.set(key, { job, stamp });
    });
  });
  while (jobRegistry.size > JOB_REGISTRY_MAX) {
    jobRegistry.delete(jobRegistry.keys().next().value);
  }
};

const lookupRegistry = (id, source) => {
  const valid = (entry) => entry && Date.now() - entry.stamp < JOB_REGISTRY_TTL_MS;
  if (source) {
    const entry = jobRegistry.get(`${source}:${id}`);
    return valid(entry) ? entry.job : null;
  }
  for (const entry of jobRegistry.values()) {
    if (String(entry.job.id) === String(id) && valid(entry)) return entry.job;
  }
  return null;
};

const aggregateJobs = async (params = {}, sources = null) => {
  const cacheKey = `external-jobs:${getCacheKey(params, sources)}`;
  const staleCacheKey = `external-jobs:stale:${getCacheKey(params, sources)}`;

  const cached = cache.get(cacheKey);
  if (cached) return cached;

  // Builds and runs the actual fetch — unchanged from before: same
  // fetchers, same in-flight registration, same per-source rate limiting.
  // The only new thing is that it also writes the long-lived stale copy.
  const startFetch = () => {
    const run = (async () => {
      const fetchers = {
        adzuna: fetchAdzunaJobs,
        findwork: fetchFindworkJobs,
        remotive: fetchRemotiveJobs,
        arbeitnow: fetchArbeitnowJobs,
        remoteok: fetchRemoteOKJobs,
        llm: fetchLLMJobs,
      };
      // "llm" is registered above (so an explicit sources=['llm'] request still
      // works) but left out of the implicit default list — it is the one paid
      // source, so it should only run when a caller opts in by name. Once you
      // trust its output, drop the .filter() below to make it a default source
      // like the rest.
      const allSources = Object.keys(fetchers).filter((s) => s !== "llm");
      const sourcesToFetch = (sources || allSources).filter((s) => fetchers[s]);

      // Fetch every source in parallel rather than one after another — a slow
      // or hanging API only costs its own timeout, not everyone else's turn
      // waiting behind it. Each fetcher already catches its own errors and
      // resolves to [] rather than throwing, but allSettled is a defensive
      // second layer in case that ever changes.
      const settled = await Promise.allSettled(
        sourcesToFetch.map((source) => {
          if (!isUnderRateLimit(source)) {
            console.warn(
              `Skipping ${source}: local rate limit reached for this minute — serving without it rather than risking the provider's real limit`,
            );
            return Promise.resolve([]);
          }
          recordSourceCall(source);
          return fetchers[source](params);
        }),
      );

      const results = {};
      sourcesToFetch.forEach((source, i) => {
        const outcome = settled[i];
        results[source] = outcome.status === "fulfilled" ? outcome.value : [];
        if (outcome.status === "rejected") {
          console.error(
            `Unexpected error fetching ${source} jobs:`,
            outcome.reason?.message || outcome.reason,
          );
        }
      });

      registerJobs(results);
      cache.set(cacheKey, results);
      cache.set(staleCacheKey, results, STALE_CACHE_TTL_MS);
      return results;
    })();

    inFlightAggregates.set(cacheKey, run);
    run.finally(() => inFlightAggregates.delete(cacheKey));
    return run;
  };

  // Someone else's request for this exact search is already in flight —
  // reuse it rather than starting a second, third, fourth... round of
  // identical upstream calls (unchanged behavior from before).
  const inFlight = inFlightAggregates.get(cacheKey);

  const stale = cache.get(staleCacheKey);
  if (stale) {
    // This search has succeeded before. Serve the last known-good result
    // immediately; make sure a refresh is running (start one only if
    // nothing is running already, so two near-simultaneous stale-serves
    // don't kick off two refreshes), but don't make THIS caller wait on it.
    if (!inFlight) startFetch().catch((err) => console.error("Background job refresh failed:", err.message));
    return stale;
  }

  // True cold start for this exact search — nothing to serve yet, so (as
  // before) wait on the live fetch.
  if (inFlight) return inFlight;
  return startFetch();
};

/**
 * Get flattened list of all jobs from all sources
 * @param {Object} params - Search parameters
 * @param {Array<string>} sources - Specific sources to fetch from (optional)
 * @returns {Promise<Array>} Flattened array of all jobs
 */
const getAllJobs = async (params = {}, sources = null) => {
  const aggregated = await aggregateJobs(params, sources);
  const allJobs = [];

  Object.keys(aggregated).forEach((source) => {
    aggregated[source].forEach((job) => {
      allJobs.push(job);
    });
  });

  return allJobs;
};

/**
 * Find one external job by id (and optionally source).
 * 1) the registry, 2) on a miss (server restart, old bookmark) re-run a broad
 * fetch, which repopulates the registry, and look again.
 */
const findExternalJob = async (id, source = null) => {
  const sourceKey = source ? String(source).toLowerCase() : null;
  const found = lookupRegistry(id, sourceKey);
  if (found) return found;

  await aggregateJobs({ days: 90 }, sourceKey ? [sourceKey] : null).catch(() => null);
  return lookupRegistry(id, sourceKey);
};

/**
 * Get available categories from Remotive
 * @returns {Promise<Array>} List of categories
 */
const getRemotiveCategories = async () => {
  try {
    const url = "https://remotive.com/api/remote-jobs/categories";
    const response = await axios.get(url, { timeout: EXTERNAL_API_TIMEOUT_MS });
    return response.data?.categories || [];
  } catch (error) {
    console.error("Error fetching Remotive categories:", error.message);
    return [];
  }
};

/**
 * Get configuration status of all job sources
 * @returns {Object} Configuration status for each source
 */
const getSourceStatus = () => {
  return {
    adzuna: {
      configured: !!(process.env.ADZUNA_APP_ID && process.env.ADZUNA_APP_KEY),
    },
    findwork: {
      configured: !!process.env.FINDWORK_API_KEY,
    },
    remotive: {
      configured: true, // Public API, no credentials needed
    },
    arbeitnow: {
      configured: true, // Public API, no credentials needed
    },
    remoteok: {
      configured: true, // Public API, no credentials needed
    },
    llm: {
      configured: !!process.env.ANTHROPIC_API_KEY,
    },
  };
};

module.exports = {
  normalizeJob,
  mapSourceProfession,
  fetchAdzunaJobs,
  fetchFindworkJobs,
  fetchRemotiveJobs,
  fetchArbeitnowJobs,
  fetchRemoteOKJobs,
  fetchLLMJobs,
  aggregateJobs,
  getAllJobs,
  findExternalJob,
  htmlToText,
  getRemotiveCategories,
  getSourceStatus,
  isRecentJob,
  filterRecentJobs,
};
