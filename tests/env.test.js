// Startup checks (config/env.js) and the allowed website addresses (config/origins.js).
const good = {
  NODE_ENV: "production",
  MONGODB_URI: "mongodb+srv://u:p@c.mongodb.net/db",
  JWT_SECRET: "a".repeat(40),
  JWT_REFRESH_SECRET: "b".repeat(40),
  MESSAGE_ENCRYPTION_KEY: "c".repeat(64),
  FRONTEND_URL: "https://voraq.com",
  R2_ACCOUNT_ID: "acct",
  R2_ACCESS_KEY_ID: "k",
  R2_SECRET_ACCESS_KEY: "s",
  R2_BUCKET_NAME: "voraq-user-files",
  API_PUBLIC_URL: "https://api.voraq.com",
  EMAIL_USER: "x@y.com",
  EMAIL_PASS: "pw",
  PAYSTACK_SECRET_KEY: "sk",
  STRIPE_SECRET_KEY: "sk",
  STRIPE_WEBHOOK_SECRET: "whsec",
};

describe("config/env validateEnv", () => {
  const run = (env) => {
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = env.NODE_ENV;
    try {
      return require("../config/env").validateEnv(env);
    } finally {
      process.env.NODE_ENV = saved;
    }
  };

  test("a complete production setup passes with no warnings", () => {
    expect(run(good)).toEqual({ errors: [], warnings: [] });
  });

  test("production refuses to start without the chat encryption key, naming it", () => {
    const { MESSAGE_ENCRYPTION_KEY, ...env } = good; // eslint-disable-line no-unused-vars
    expect(() => run(env)).toThrow(/MESSAGE_ENCRYPTION_KEY/);
  });

  test("production refuses placeholder or identical JWT secrets", () => {
    expect(() =>
      run({
        ...good,
        JWT_SECRET: "replace_with_a_secure_random_string_xxxxxxxxxx",
      }),
    ).toThrow(/JWT_SECRET/);
    expect(() => run({ ...good, JWT_REFRESH_SECRET: good.JWT_SECRET })).toThrow(
      /must be different/,
    );
  });

  test("production refuses to start without FRONTEND_URL or API_PUBLIC_URL", () => {
    const { FRONTEND_URL, ...a } = good; // eslint-disable-line no-unused-vars
    const { API_PUBLIC_URL, ...b } = good; // eslint-disable-line no-unused-vars
    expect(() => run(a)).toThrow(/FRONTEND_URL/);
    expect(() => run(b)).toThrow(/API_PUBLIC_URL/);
  });

  test("missing email or payment keys only warn (the site can still start)", () => {
    const { EMAIL_PASS, PAYSTACK_SECRET_KEY, ...env } = good; // eslint-disable-line no-unused-vars
    const result = run(env);
    expect(result.errors).toEqual([]);
    expect(result.warnings.join(" ")).toMatch(/EMAIL_USER/);
    expect(result.warnings.join(" ")).toMatch(/PAYSTACK_SECRET_KEY/);
  });

  test("development never blocks startup; problems come back as warnings", () => {
    const result = run({
      NODE_ENV: "development",
      MONGODB_URI: "x",
      JWT_SECRET: "x",
      JWT_REFRESH_SECRET: "y",
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

describe("config/origins", () => {
  const load = (url) => {
    jest.resetModules();
    if (url === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = url;
    return require("../config/origins");
  };

  test("a trailing slash does not break the match (browsers send no slash)", () => {
    expect(load("https://voraq.com/").allowedOrigins()).toContain(
      "https://voraq.com",
    );
  });

  test("several websites can be listed with commas, and the first is the main one", () => {
    const o = load("https://voraq.com, https://www.voraq.com/");
    expect(o.allowedOrigins()).toEqual(
      expect.arrayContaining(["https://voraq.com", "https://www.voraq.com"]),
    );
    expect(o.primaryFrontendUrl()).toBe("https://voraq.com");
  });

  test("falls back to local development when FRONTEND_URL is not set", () => {
    expect(load(undefined).primaryFrontendUrl()).toBe(
      "npx jest --detectOpenHandles --forceExit",
    );
  });
});
