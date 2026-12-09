import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildGenerateLeadEvent,
  claimTallySubmission,
  consumeConfirmedAuditReceipt,
  parseTallySubmissionMessage,
  processTallySubmissionEvent,
  pushGenerateLeadEvent,
  storeConfirmedAuditReceipt,
} from "../src/lib/tally-conversion.mjs";
import { verifySyntheticTallyReceipt } from "./verify-synthetic-tally-receipt.mjs";
import {
  buildRollbackRequest,
  homepageTitleText,
  isValidHomepageTitle,
  selectLastKnownGoodDeployment,
  verifyProduction,
} from "./post-deploy-safety.mjs";

const AUDIT_FORM_ID = "2Evezg";
const LEAD_MAGNET_FORM_ID = "Xxg9Kd";
const INDEXNOW_KEY = "ae30d3d7-a441-4846-a8fc-59e36bdc205a";

function tallyEvent(overrides = {}) {
  return {
    origin: "https://tally.so",
    data: JSON.stringify({
      event: "Tally.FormSubmitted",
      payload: {
        id: "submission_abc123",
        formId: AUDIT_FORM_ID,
        formName: "Book a Free Google Audit",
      },
    }),
    ...overrides,
  };
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

function response(status, body) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html" },
  });
}

test("accepts only the official Tally success message from an allowed origin and form", () => {
  const parsed = parseTallySubmissionMessage(tallyEvent(), {
    allowedFormIds: [AUDIT_FORM_ID],
  });
  assert.deepEqual(parsed, {
    submissionId: "submission_abc123",
    formId: AUDIT_FORM_ID,
    formName: "Book a Free Google Audit",
  });
  assert.equal(
    parseTallySubmissionMessage(tallyEvent({ origin: "https://example.com" }), {
      allowedFormIds: [AUDIT_FORM_ID],
    }),
    null,
  );
  assert.equal(
    parseTallySubmissionMessage(tallyEvent(), { allowedFormIds: ["wrong"] }),
    null,
  );
  assert.equal(
    parseTallySubmissionMessage(
      {
        origin: "https://tally.so",
        data: JSON.stringify({
          event: "Tally.FormPageView",
          payload: { id: "submission_abc123", formId: AUDIT_FORM_ID },
        }),
      },
      { allowedFormIds: [AUDIT_FORM_ID] },
    ),
    null,
  );
});

test("one Tally submission ID produces one generate_lead claim", () => {
  const storage = memoryStorage();
  const parsed = parseTallySubmissionMessage(tallyEvent(), {
    allowedFormIds: [AUDIT_FORM_ID],
  });
  assert.equal(claimTallySubmission(storage, parsed.submissionId), true);
  assert.equal(claimTallySubmission(storage, parsed.submissionId), false);
  assert.deepEqual(
    buildGenerateLeadEvent(parsed, {
      formName: "Book a Free Google Audit",
      pagePath: "/contact/",
    }),
    {
      event: "generate_lead",
      form_id: AUDIT_FORM_ID,
      form_name: "Book a Free Google Audit",
      submission_id: "submission_abc123",
      event_id: "submission_abc123.generate_lead",
      lead_source: "tally_embed",
      page_path: "/contact/",
    },
  );
});

test("accepts the canonical lead-magnet form ID", () => {
  const event = tallyEvent();
  const message = JSON.parse(event.data);
  message.payload.formId = LEAD_MAGNET_FORM_ID;
  assert.equal(
    parseTallySubmissionMessage(
      { ...event, data: JSON.stringify(message) },
      { allowedFormIds: [LEAD_MAGNET_FORM_ID] },
    )?.formId,
    LEAD_MAGNET_FORM_ID,
  );
});

test("thank-you confirmation requires a fresh verified receipt and consumes it once", () => {
  const storage = memoryStorage();
  const submission = {
    submissionId: "submission_abc123",
    formId: AUDIT_FORM_ID,
  };
  assert.equal(consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID, 1_000), null);
  assert.equal(storeConfirmedAuditReceipt(storage, submission, 1_000), true);
  assert.deepEqual(consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID, 2_000), {
    ...submission,
    confirmedAt: 1_000,
  });
  assert.equal(consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID, 2_000), null);

  storeConfirmedAuditReceipt(storage, submission, 1_000);
  assert.equal(
    consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID, 31 * 60 * 1_000),
    null,
  );
});

test("trusted callback integration emits and receipts exactly once without downstream effects", () => {
  assert.deepEqual(verifySyntheticTallyReceipt(), {
    status: "PASS",
    mode: "isolated-local-synthetic",
    formId: AUDIT_FORM_ID,
    submissionId: "synthetic_receipt_20260813",
    acceptedCallbacks: 1,
    rejectedDuplicateCallbacks: 1,
    dataLayerEvents: 1,
    receiptConsumptions: 1,
    networkRequests: 0,
    tallySubmissions: 0,
    externalWrites: 0,
  });
});

test("trusted callback integration rejects a different iframe source", () => {
  const storage = memoryStorage();
  const result = processTallySubmissionEvent(
    { ...tallyEvent(), source: {} },
    {
      expectedSource: {},
      formId: AUDIT_FORM_ID,
      storage,
      pageClaims: new Set(),
      dataLayer: [],
      pagePath: "/contact/",
    },
  );
  assert.equal(result, null);
});

test("trusted callback keeps the business receipt but suppresses measurement without consent", () => {
  const storage = memoryStorage();
  const dataLayer = [];
  const source = {};
  const result = processTallySubmissionEvent(
    { ...tallyEvent(), source },
    {
      expectedSource: source,
      formId: AUDIT_FORM_ID,
      confirmsAudit: true,
      storage,
      pageClaims: new Set(),
      dataLayer,
      measurementConsent: false,
      pagePath: "/contact/",
    },
  );
  assert.ok(result?.receiptStored);
  assert.equal(result.analyticsEvent, null);
  assert.equal(dataLayer.length, 0);
});

function processTrusted(event, overrides = {}) {
  const source = event.source ?? {};
  return processTallySubmissionEvent(
    { ...event, source },
    {
      expectedSource: source,
      formId: AUDIT_FORM_ID,
      confirmsAudit: true,
      storage: memoryStorage(),
      pageClaims: new Set(),
      dataLayer: [],
      measurementConsent: true,
      pagePath: "/contact/",
      ...overrides,
    },
  );
}

test("audit generate_lead waits for the trusted success receipt after redirect", () => {
  const dataLayer = [];
  const storage = memoryStorage();
  const pageClaims = new Set();
  const source = {};
  const options = {
    expectedSource: source,
    formId: AUDIT_FORM_ID,
    formName: "Book a Free Google Audit",
    confirmsAudit: true,
    storage,
    pageClaims,
    dataLayer,
    measurementConsent: true,
    pagePath: "/contact/",
  };

  const beforeSuccess = [
    {
      origin: "https://tally.so",
      source,
      data: JSON.stringify({
        event: "Tally.FormLoaded",
        payload: { formId: AUDIT_FORM_ID },
      }),
    },
    {
      origin: "https://tally.so",
      source,
      data: JSON.stringify({
        event: "Tally.FormPageView",
        payload: { formId: AUDIT_FORM_ID, page: 1 },
      }),
    },
    {
      origin: "https://tally.so",
      source,
      data: JSON.stringify({
        event: "Tally.FormSubmitted",
        payload: { id: "bad", formId: AUDIT_FORM_ID },
      }),
    },
  ];

  for (const event of beforeSuccess) {
    assert.equal(processTallySubmissionEvent(event, options), null);
  }
  assert.equal(dataLayer.length, 0);

  const success = processTallySubmissionEvent({ ...tallyEvent(), source }, options);
  assert.equal(success?.analyticsEvent, null);
  assert.equal(dataLayer.length, 0);
  assert.ok(consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID, Date.now(), {
    dataLayer,
    measurementConsent: true,
  }));
  assert.equal(dataLayer.length, 1);
  assert.deepEqual(dataLayer[0], {
    event: "generate_lead",
    form_id: AUDIT_FORM_ID,
    form_name: "Book a Free Google Audit",
    submission_id: "submission_abc123",
    event_id: "submission_abc123.generate_lead",
    lead_source: "tally_embed",
    page_path: "/contact/",
  });

  assert.equal(
    processTallySubmissionEvent({ ...tallyEvent(), source }, options),
    null,
  );
  assert.equal(dataLayer.length, 1);
  assert.equal(consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID, Date.now(), {
    dataLayer,
    measurementConsent: true,
  }), null);
  assert.equal(dataLayer.length, 1);
});

test("audit receipt cannot measure denied submissions or consent withdrawn before redirect", () => {
  for (const [atSubmission, atDestination] of [[false, true], [true, false], [false, false]]) {
    const storage = memoryStorage();
    const dataLayer = [];
    processTrusted(tallyEvent(), { storage, dataLayer, measurementConsent: atSubmission });
    const receipt = consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID, Date.now(), {
      dataLayer,
      measurementConsent: atDestination,
    });
    assert.ok(receipt, "Business confirmation must still be available");
    assert.equal(dataLayer.length, 0);
    assert.equal(consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID, Date.now(), {
      dataLayer,
      measurementConsent: true,
    }), null);
    assert.equal(dataLayer.length, 0, "Later consent must not replay this submission");
  }
});

test("resource success still emits immediately and never creates an audit receipt", () => {
  const storage = memoryStorage();
  const dataLayer = [];
  const event = tallyEvent();
  const message = JSON.parse(event.data);
  message.payload.formId = LEAD_MAGNET_FORM_ID;
  event.data = JSON.stringify(message);
  const result = processTrusted(event, {
    formId: LEAD_MAGNET_FORM_ID,
    confirmsAudit: false,
    storage,
    dataLayer,
    pagePath: "/resources/restaurant-seo-checklist/",
  });
  assert.equal(result?.analyticsEvent?.event, "generate_lead");
  assert.equal(dataLayer.length, 1);
  assert.equal(result.receiptStored, false);
  assert.equal(consumeConfirmedAuditReceipt(storage, AUDIT_FORM_ID), null);
});

test("generate_lead tracking no-ops if dataLayer is missing and still stores the receipt", () => {
  const source = {};
  const storage = memoryStorage();
  const result = processTallySubmissionEvent(
    { ...tallyEvent(), source },
    {
      expectedSource: source,
      formId: AUDIT_FORM_ID,
      confirmsAudit: true,
      storage,
      pageClaims: new Set(),
      measurementConsent: true,
      pagePath: "/contact/",
    },
  );
  assert.equal(result?.analyticsEvent, null);
  assert.equal(result?.receiptStored, true);
  assert.equal(pushGenerateLeadEvent(undefined, { event: "generate_lead" }), false);
  assert.equal(pushGenerateLeadEvent(null, { event: "generate_lead" }), false);
});

test("generate_lead tracking hook never fetches, submits a lead, or calls gtag", async () => {
  const fetchCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (...args) => {
    fetchCalls.push(args);
    return Promise.resolve(new Response("unexpected fetch", { status: 500 }));
  };

  try {
    const dataLayer = [];
    const result = processTrusted(tallyEvent(), { dataLayer, confirmsAudit: false });
    assert.equal(result?.analyticsEvent?.event, "generate_lead");
    assert.equal(dataLayer.length, 1);
    assert.equal(fetchCalls.length, 0);
  } finally {
    if (originalFetch) globalThis.fetch = originalFetch;
    else delete globalThis.fetch;
  }

  const [conversionSource, embedSource] = await Promise.all([
    readFile(new URL("../src/lib/tally-conversion.mjs", import.meta.url), "utf8"),
    readFile(new URL("../src/components/TallyEmbed.astro", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(conversionSource, /\bfetch\s*\(/);
  assert.doesNotMatch(conversionSource, /\bgtag\s*\(/);
  assert.doesNotMatch(conversionSource, /sendBeacon/);
  assert.doesNotMatch(embedSource, /\bfetch\s*\(/);
  assert.doesNotMatch(embedSource, /gtag\s*\(\s*['"]event['"]/);
  assert.doesNotMatch(embedSource, /dataLayer\s*=\s*.*dataLayer\s*\|\|\s*\[\]/);
  assert.match(embedSource, /Tally\.FormSubmitted|processTallySubmissionEvent/);
});

test("IndexNow source key is exact", async () => {
  const key = await readFile(
    new URL(`../public/${INDEXNOW_KEY}.txt`, import.meta.url),
    "utf8",
  );
  assert.equal(key, `${INDEXNOW_KEY}\n`);
});

test("homepage title check accepts the live title and rejects breakage", () => {
  const encoded = "<title>Restaurant Marketing Agency Toronto | Local SEO &amp; Maps</title>";
  const liveTitle = "Restaurant Marketing Agency Toronto | Local SEO & Maps";
  assert.equal(homepageTitleText(encoded), liveTitle);
  assert.equal(isValidHomepageTitle(liveTitle), true);
  assert.equal(isValidHomepageTitle("Restaurant Marketing for independent restaurants"), true);

  for (const title of [
    "",
    "   ",
    "Toronto Restaurant Growth",
    "Toronto Restaurant Growth | Restaurant Marketing Agency",
    "Just a moment...",
    "Attention Required! | Cloudflare",
    "502 Bad Gateway",
    "Page Not Found",
    "Untitled",
  ]) {
    assert.equal(isValidHomepageTitle(title), false, title || "(empty)");
  }
  assert.equal(isValidHomepageTitle(homepageTitleText("<html></html>")), false);
});

test("production verification rejects a default homepage title", async () => {
  const fetchImpl = async () =>
    response(
      200,
      "<title>Toronto Restaurant Growth | Restaurant Marketing Agency</title>",
    );
  await assert.rejects(
    verifyProduction({ fetchImpl, profile: "baseline" }),
    /Homepage title is invalid/,
  );
});

test("production verification covers metadata, Tally success, IndexNow, crawl files, and 404", async () => {
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/") {
      return response(
        200,
        `<title>Restaurant Marketing Agency Toronto | Local SEO &amp; Maps</title><meta name="description" content="Restaurant marketing"><link rel="canonical" href="https://torontorestaurantgrowth.ca/"><script>GTM-WH4XSW4L;event: 'email_click'</script>`,
      );
    }
    if (path === "/contact/") {
      return response(
        200,
        '<title>Contact</title><meta name="description" content="Contact TRG"><link rel="canonical" href="https://torontorestaurantgrowth.ca/contact/"><iframe src="https://tally.so/embed/2Evezg" data-tally-form-id="2Evezg"></iframe><script src="/_astro/tally.js"></script>',
      );
    }
    if (path === "/resources/google-review-response-templates/") {
      return response(
        200,
        '<title>Review templates</title><meta name="description" content="Review templates"><link rel="canonical" href="https://torontorestaurantgrowth.ca/resources/google-review-response-templates/"><iframe src="https://tally.so/embed/Xxg9Kd" data-tally-form-id="Xxg9Kd"></iframe>',
      );
    }
    if (path === "/_astro/tally.js") {
      return response(
        200,
        'import { track } from "./tally-contract.js";track();',
      );
    }
    if (path === "/_astro/tally-contract.js") {
      return response(
        200,
        'const origin="https://tally.so";const event="Tally.FormSubmitted";dataLayer.push({event:"generate_lead",submission_id:"id",event_id:"id.generate_lead"})',
      );
    }
    if (path === "/contact/thank-you/") {
      return response(
        200,
        '<meta name="robots" content="noindex, follow"><link rel="canonical" href="https://torontorestaurantgrowth.ca/contact/">',
      );
    }
    if (path === "/robots.txt") {
      return response(
        200,
        "Sitemap: https://torontorestaurantgrowth.ca/sitemap-index.xml",
      );
    }
    if (path === "/sitemap-index.xml") {
      return response(200, "<sitemapindex></sitemapindex>");
    }
    if (path === `/${INDEXNOW_KEY}.txt`) {
      return response(200, `${INDEXNOW_KEY}\n`);
    }
    if (path === "/release.json") {
      return response(200, JSON.stringify({ commit: "release-sha", branch: "main" }));
    }
    if (path.startsWith("/__trg_post_deploy_")) return response(404, "not found");
    return response(500, "unexpected");
  };

  const result = await verifyProduction({ fetchImpl, expectedCommit: "release-sha" });
  assert.equal(result.checks.length, 13);
});

test("production verification fails closed on a different release commit", async () => {
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/") return response(200, '<title>Restaurant Marketing Agency Toronto | Local SEO &amp; Maps</title><meta name="description" content="Restaurant marketing"><link rel="canonical" href="https://torontorestaurantgrowth.ca/"><script>GTM-WH4XSW4L;event: \'email_click\'</script>');
    if (path === "/contact/") return response(200, '<title>Contact</title><meta name="description" content="Contact TRG"><link rel="canonical" href="https://torontorestaurantgrowth.ca/contact/"><iframe src="https://tally.so/embed/2Evezg" data-tally-form-id="2Evezg"></iframe><script src="/_astro/tally.js"></script>');
    if (path === "/resources/google-review-response-templates/") return response(200, '<title>Review templates</title><meta name="description" content="Review templates"><link rel="canonical" href="https://torontorestaurantgrowth.ca/resources/google-review-response-templates/"><iframe src="https://tally.so/embed/Xxg9Kd" data-tally-form-id="Xxg9Kd"></iframe>');
    if (path === "/_astro/tally.js") return response(200, 'const origin="https://tally.so";const event="Tally.FormSubmitted";dataLayer.push({event:"generate_lead",submission_id:"id",event_id:"id.generate_lead"})');
    if (path === "/contact/thank-you/") return response(200, '<meta name="robots" content="noindex, follow"><link rel="canonical" href="https://torontorestaurantgrowth.ca/contact/">');
    if (path === "/robots.txt") return response(200, "Sitemap: https://torontorestaurantgrowth.ca/sitemap-index.xml");
    if (path === "/sitemap-index.xml") return response(200, "<sitemapindex></sitemapindex>");
    if (path === `/${INDEXNOW_KEY}.txt`) return response(200, `${INDEXNOW_KEY}\n`);
    if (path === "/release.json") return response(200, JSON.stringify({ commit: "wrong-sha", branch: "main" }));
    if (path.startsWith("/__trg_post_deploy_")) return response(404, "not found");
    return response(500, "unexpected");
  };

  await assert.rejects(
    verifyProduction({ fetchImpl, expectedCommit: "expected-sha" }),
    /Expected release expected-sha, found wrong-sha/,
  );
});

test("rollback targets the current successful production deployment", () => {
  const selected = selectLastKnownGoodDeployment([
    { id: "preview", environment: "preview", latest_stage: { status: "success" } },
    { id: "failed", environment: "production", latest_stage: { status: "failure" } },
    { id: "good", environment: "production", latest_stage: { status: "success" } },
  ]);
  assert.equal(selected.id, "good");

  const request = buildRollbackRequest({
    accountId: "account",
    apiToken: "test-token",
    projectName: "torontorestaurantgrowth",
    deploymentId: "good",
  });
  assert.equal(request.options.method, "POST");
  assert.equal(
    request.url,
    "https://api.cloudflare.com/client/v4/accounts/account/pages/projects/torontorestaurantgrowth/deployments/good/rollback",
  );
});

test("production workflow releases only the exact current main tip", async () => {
  const workflow = await readFile(".github/workflows/deploy.yml", "utf8");

  assert.match(workflow, /SOURCE_COMMIT: \$\{\{ inputs\.source_commit \}\}/);
  assert.match(workflow, /\[\[ "\$SOURCE_COMMIT" =~ \^\[0-9a-f\]\{40\}\$ \]\]/);
  assert.match(
    workflow,
    /\+refs\/heads\/main:refs\/remotes\/origin\/main/,
  );
  assert.match(
    workflow,
    /test "\$\(git rev-parse HEAD\)" = "\$SOURCE_COMMIT"/,
  );
  assert.match(
    workflow,
    /test "\$\(git rev-parse origin\/main\)" = "\$SOURCE_COMMIT"/,
  );
  assert.doesNotMatch(workflow, /merge-base --is-ancestor/);

  assert.match(workflow, /post-deploy-safety\.mjs rollback --deployment-id=/);
  assert.match(workflow, /post-deploy-safety\.mjs verify --profile=baseline/);
  assert.match(workflow, /npm run indexnow:submit/);
  assert.match(workflow, /trg-indexnow-\$\{\{ inputs\.source_commit \}\}/);
});
