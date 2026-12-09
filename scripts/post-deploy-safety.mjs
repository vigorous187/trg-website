import { pathToFileURL } from "node:url";

const DEFAULT_BASE_URL = "https://torontorestaurantgrowth.ca";
const DEFAULT_PROJECT = "torontorestaurantgrowth";
const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const INDEXNOW_KEY = "ae30d3d7-a441-4846-a8fc-59e36bdc205a";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const APPROVED_HOMEPAGE_TITLES = new Set([
  "Restaurant Marketing Agency Toronto | Local SEO & Maps",
]);

// BaseLayout fallback. It contains "Restaurant Marketing", so the phrase
// check alone would treat a missing homepage title as healthy.
const DEFAULT_HOMEPAGE_TITLES = new Set([
  "toronto restaurant growth | restaurant marketing agency",
]);

const ERROR_HOMEPAGE_TITLE =
  /^(?:untitled|astro|error|not found|page not found|access denied|just a moment\.{0,3}|attention required!?(?:\s*\|\s*cloudflare)?|(?:404|500|502|503|522|523|524)(?:\s+.+)?|bad gateway|service unavailable|internal server error|connection timed out)$/i;

const ERROR_HOMEPAGE_TITLE_PHRASE =
  /\b(?:404|500|502|503|522|523|524)\b|\b(?:bad gateway|service unavailable|page not found|just a moment|attention required|connection timed out|cloudflare)\b/i;

function decodeTitle(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : _;
    })
    .replace(/&#(\d+);/g, (entity, num) => {
      const code = Number(num);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : entity;
    })
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0*39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function homepageTitleText(html) {
  const match = String(html).match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return match ? decodeTitle(match[1]) : "";
}

export function isValidHomepageTitle(title) {
  const text = String(title ?? "").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (DEFAULT_HOMEPAGE_TITLES.has(text.toLowerCase())) return false;
  if (ERROR_HOMEPAGE_TITLE.test(text) || ERROR_HOMEPAGE_TITLE_PHRASE.test(text)) return false;
  if (APPROVED_HOMEPAGE_TITLES.has(text)) return true;
  return /restaurant marketing/i.test(text);
}

async function fetchText(fetchImpl, url) {
  const response = await fetchImpl(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
    headers: { "User-Agent": "TRG post-deploy verification" },
  });
  return { response, text: await response.text() };
}

async function fetchSameOriginScripts(fetchImpl, baseUrl, html) {
  const origin = new URL(baseUrl).origin;
  const queue = [];
  const visited = new Set();
  const scripts = [];
  for (const match of html.matchAll(/<script\b[^>]+src=["']([^"']+)["']/gi)) {
    const url = new URL(match[1], baseUrl);
    if (url.origin === origin && url.pathname.startsWith("/_astro/")) {
      queue.push(url);
    }
  }

  while (queue.length && visited.size < 30) {
    const url = queue.shift();
    if (visited.has(url.href)) continue;
    visited.add(url.href);

    const source = (await fetchText(fetchImpl, url.href)).text;
    scripts.push(source);
    for (const match of source.matchAll(/(?:from\s*|import\s*\()\s*["']([^"']+\.js)["']/g)) {
      const dependency = new URL(match[1], url);
      if (
        dependency.origin === origin &&
        dependency.pathname.startsWith("/_astro/") &&
        !visited.has(dependency.href)
      ) {
        queue.push(dependency);
      }
    }
  }
  return scripts.join("\n");
}

export async function verifyProduction({
  baseUrl = DEFAULT_BASE_URL,
  profile = "release",
  expectedCommit = "",
  fetchImpl = fetch,
} = {}) {
  const base = baseUrl.replace(/\/$/, "");
  const missingPath = `/__trg_post_deploy_${Date.now()}`;
  const [home, contact, resource, thankYou, robots, sitemap, missing] = await Promise.all([
    fetchText(fetchImpl, `${base}/`),
    fetchText(fetchImpl, `${base}/contact/`),
    fetchText(fetchImpl, `${base}/resources/google-review-response-templates/`),
    fetchText(fetchImpl, `${base}/contact/thank-you/`),
    fetchText(fetchImpl, `${base}/robots.txt`),
    fetchText(fetchImpl, `${base}/sitemap-index.xml`),
    fetchText(fetchImpl, `${base}${missingPath}`),
  ]);

  assert(home.response.status === 200, `Homepage returned ${home.response.status}`);
  assert(isValidHomepageTitle(homepageTitleText(home.text)), "Homepage title is invalid");
  assert(home.text.includes("GTM-WH4XSW4L"), "GTM container is missing");
  assert(
    home.text.includes('rel="canonical" href="https://torontorestaurantgrowth.ca/"'),
    "Homepage canonical is invalid",
  );
  for (const [path, page] of [["/", home], ["/contact/", contact], ["/resources/google-review-response-templates/", resource]]) {
    assert(/<title>[^<]+<\/title>/i.test(page.text), `${path} title is missing`);
    assert(/<meta\s+name=["']description["']\s+content=["'][^"']+["']/i.test(page.text), `${path} description is missing`);
    assert(page.text.includes(`rel="canonical" href="${base}${path}"`), `${path} canonical is invalid`);
    for (const match of page.text.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) JSON.parse(match[1]);
  }

  assert(contact.response.status === 200, `Contact page returned ${contact.response.status}`);
  assert(contact.text.includes("https://tally.so/embed/2Evezg"), "Audit Tally embed is missing");
  assert(resource.response.status === 200, `Resource page returned ${resource.response.status}`);
  assert(resource.text.includes("https://tally.so/embed/Xxg9Kd"), "Lead-magnet Tally embed is missing");

  assert(thankYou.response.status === 200, `Thank-you page returned ${thankYou.response.status}`);
  assert(thankYou.text.includes('content="noindex, follow"'), "Thank-you page is indexable");
  assert(
    thankYou.text.includes('rel="canonical" href="https://torontorestaurantgrowth.ca/contact/"'),
    "Thank-you canonical is invalid",
  );

  assert(robots.response.status === 200, `robots.txt returned ${robots.response.status}`);
  assert(
    /^\s*Sitemap:\s*https:\/\/torontorestaurantgrowth\.ca\/sitemap-index\.xml\s*$/im.test(robots.text),
    "robots.txt sitemap directive is invalid",
  );
  assert(sitemap.response.status === 200, `Sitemap returned ${sitemap.response.status}`);
  assert(/<sitemapindex\b/i.test(sitemap.text), "Sitemap index is invalid");
  assert(missing.response.status === 404, `Unknown URL returned ${missing.response.status}`);

  const checks = [
    "homepage_metadata",
    "gtm_container",
    "contact_tally_embed",
    "resource_tally_embed",
    "thank_you_index_contract",
    "robots_sitemap",
    "sitemap_index",
    "real_404",
    "representative_page_quality",
  ];

  if (profile === "release") {
    const [indexNow, release] = await Promise.all([
      fetchText(fetchImpl, `${base}/${INDEXNOW_KEY}.txt`),
      fetchText(fetchImpl, `${base}/release.json`),
    ]);
    assert(indexNow.response.status === 200, `IndexNow key returned ${indexNow.response.status}`);
    assert(indexNow.text === `${INDEXNOW_KEY}\n`, "IndexNow key response is not exact");
    assert(release.response.status === 200, `Release identity returned ${release.response.status}`);
    let releaseIdentity;
    try {
      releaseIdentity = JSON.parse(release.text);
    } catch {
      throw new Error("Release identity is not valid JSON");
    }
    assert(typeof releaseIdentity.commit === "string", "Release commit identity is missing");
    if (expectedCommit) {
      assert(
        releaseIdentity.commit === expectedCommit,
        `Expected release ${expectedCommit}, found ${releaseIdentity.commit}`,
      );
    }
    assert(home.text.includes("event: 'email_click'"), "email_click contract is missing");

    const contactScripts = await fetchSameOriginScripts(
      fetchImpl,
      `${base}/contact/`,
      contact.text,
    );
    assert(contact.text.includes('data-tally-form-id="2Evezg"'), "Allowed audit form ID is missing");
    assert(resource.text.includes('data-tally-form-id="Xxg9Kd"'), "Allowed lead-magnet form ID is missing");
    assert(contactScripts.includes("Tally.FormSubmitted"), "Tally success listener is missing");
    assert(contactScripts.includes("https://tally.so"), "Tally origin allowlist is missing");
    assert(contactScripts.includes("submission_id"), "Submission ID contract is missing");
    assert(contactScripts.includes("event_id"), "Canonical conversion event ID is missing");
    assert(contactScripts.includes("generate_lead"), "generate_lead contract is missing");
    assert(!thankYou.text.includes("data-tally-embed"), "Thank-you page can count a direct visit");
    checks.push("email_click", "tally_confirmed_lead", "indexnow_key", "release_identity");
  }

  return { baseUrl: base, profile, checks };
}

export async function verifyProductionWithRetry({
  retries = 6,
  delayMs = 5_000,
  ...options
} = {}) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      return await verifyProduction(options);
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        console.error(
          `Production verification attempt ${attempt}/${retries} failed: ${error.message}`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

export function selectLastKnownGoodDeployment(deployments) {
  return (
    deployments.find(
      (deployment) =>
        deployment?.environment === "production" &&
        deployment?.is_skipped !== true &&
        deployment?.latest_stage?.status === "success" &&
        typeof deployment?.id === "string" &&
        deployment.id,
    ) ?? null
  );
}

function cloudflareUrl(accountId, projectName, suffix = "") {
  assert(accountId, "Missing CLOUDFLARE_ACCOUNT_ID");
  assert(projectName, "Missing Cloudflare Pages project name");
  return `${CLOUDFLARE_API}/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(projectName)}/deployments${suffix}`;
}

async function cloudflareJson(fetchImpl, url, options) {
  const response = await fetchImpl(url, options);
  const body = await response.json();
  if (!response.ok || body.success !== true) {
    const message = body.errors?.[0]?.message || `Cloudflare API HTTP ${response.status}`;
    throw new Error(message);
  }
  return body.result;
}

export async function captureLastKnownGood({
  accountId,
  apiToken,
  projectName = DEFAULT_PROJECT,
  fetchImpl = fetch,
}) {
  assert(apiToken, "Missing CLOUDFLARE_API_TOKEN");
  const deployments = await cloudflareJson(
    fetchImpl,
    `${cloudflareUrl(accountId, projectName)}?env=production&per_page=20`,
    { headers: { Authorization: `Bearer ${apiToken}` } },
  );
  const deployment = selectLastKnownGoodDeployment(deployments);
  assert(deployment, "No successful production deployment is available for rollback");
  return deployment;
}

export function buildRollbackRequest({
  accountId,
  apiToken,
  projectName = DEFAULT_PROJECT,
  deploymentId,
}) {
  assert(apiToken, "Missing CLOUDFLARE_API_TOKEN");
  assert(deploymentId, "Missing last-known-good deployment ID");
  return {
    url: cloudflareUrl(
      accountId,
      projectName,
      `/${encodeURIComponent(deploymentId)}/rollback`,
    ),
    options: {
      method: "POST",
      headers: { Authorization: `Bearer ${apiToken}` },
    },
  };
}

export async function rollbackToDeployment({ fetchImpl = fetch, ...options }) {
  const request = buildRollbackRequest(options);
  return cloudflareJson(fetchImpl, request.url, request.options);
}

function argValue(name, fallback) {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

async function main() {
  const command = process.argv[2];
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  const projectName = argValue("project", DEFAULT_PROJECT);

  if (command === "verify") {
    const result = await verifyProductionWithRetry({
      baseUrl: argValue("base-url", DEFAULT_BASE_URL),
      profile: argValue("profile", "release"),
      expectedCommit: argValue("expected-commit", ""),
      retries: Number(argValue("retries", "6")),
      delayMs: Number(argValue("delay-ms", "5000")),
    });
    console.log(`Production verification passed (${result.checks.length} critical checks).`);
    return;
  }

  if (command === "capture") {
    const deployment = await captureLastKnownGood({ accountId, apiToken, projectName });
    process.stdout.write(deployment.id);
    return;
  }

  if (command === "rollback") {
    const deploymentId = argValue("deployment-id");
    if (process.argv.includes("--dry-run")) {
      const request = buildRollbackRequest({
        accountId,
        apiToken,
        projectName,
        deploymentId,
      });
      console.log(`Dry run: ${request.options.method} ${request.url}`);
      return;
    }
    const deployment = await rollbackToDeployment({
      accountId,
      apiToken,
      projectName,
      deploymentId,
    });
    console.log(`Rollback requested for deployment ${deployment.id || deploymentId}.`);
    return;
  }

  throw new Error("Usage: post-deploy-safety.mjs <verify|capture|rollback>");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(`Post-deploy safety failed: ${error.message}`);
    process.exit(1);
  });
}
