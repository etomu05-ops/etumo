const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const zlib = require("node:zlib");

const root = path.resolve(__dirname, "..");

function loadTypeScriptModule(relativePath, mocks = {}) {
  const filePath = path.join(root, relativePath);
  const source = fs.readFileSync(filePath, "utf8");
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  const mockRequire = (name) =>
    Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : require(name);
  new Function("require", "module", "exports", javascript)(
    mockRequire,
    module,
    module.exports
  );
  return module.exports;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBytes, data]);
  let crc = 0xffffffff;
  for (const byte of crcInput) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
  return chunk;
}

function createPng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) rows[y * (width * 4 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("credit tariffs accept documented boundaries and reject over-limit operations", () => {
  const pricing = loadTypeScriptModule("src/lib/pricing.ts");

  assert.equal(pricing.getSectionGenerationCost(799), 8);
  assert.equal(pricing.getSectionGenerationCost(800), 15);
  assert.equal(pricing.getSectionGenerationCost(2_000), 15);
  assert.equal(pricing.getSectionGenerationCost(2_001), 25);
  assert.equal(pricing.getSectionGenerationCost(4_000), 25);
  assert.throws(() => pricing.getSectionGenerationCost(4_001), RangeError);
  assert.equal(pricing.getSynthesisMatrixCost(2), 15);
  assert.equal(pricing.getSynthesisMatrixCost(5), 15);
  assert.throws(() => pricing.getSynthesisMatrixCost(1), RangeError);
});

test("Gemini token usage is converted to credits with model-specific pricing and markup", () => {
  const usage = loadTypeScriptModule("src/lib/ai-usage.ts", {
    "@/lib/pricing": {
      CREDIT_PACKAGES: { research: { priceUgx: 55_000, credits: 2_000 } },
    },
  });
  const flash = usage.getGeminiUsageLog("gemini-2.5-flash", {
    promptTokenCount: 1_000,
    candidatesTokenCount: 1_000,
    totalTokenCount: 2_000,
  });
  const pro = usage.getGeminiUsageLog("gemini-2.5-pro", {
    promptTokenCount: 1_000,
    candidatesTokenCount: 1_000,
    thoughtsTokenCount: 500,
    totalTokenCount: 2_500,
  });

  assert.equal(flash.estimatedCostUsd, 0.0028);
  assert.equal(flash.creditsCharged, 2);
  assert.equal(pro.estimatedCostUsd, 0.01625);
  assert.equal(pro.creditsCharged, 8);
  assert.equal(usage.getGeminiCreditsForTokenCounts("gemini-2.5-pro", 10_000, 8_192, 2_048), 56);
  assert.throws(
    () => usage.getGeminiCreditsForTokenCounts("gemini-unknown", 1, 1, 0),
    /Cannot estimate Gemini token budget/
  );
  assert.throws(
    () => usage.getGeminiCreditsForTokenCounts("gemini-2.5-flash", -1, 1, 0),
    /token counts must be non-negative whole numbers/
  );
  assert.throws(
    () => usage.getGeminiUsageLog("gemini-unknown", { promptTokenCount: 1, candidatesTokenCount: 1 }),
    /model pricing or provider token metadata is unavailable/
  );
  assert.throws(
    () => usage.getGeminiUsageLog("gemini-2.5-flash", {}),
    /model pricing or provider token metadata is unavailable/
  );
});

test("Gemini credit conversion validates its configured exchange rate", () => {
  const previousRate = process.env.GEMINI_USD_TO_UGX_RATE;
  const usage = loadTypeScriptModule("src/lib/ai-usage.ts", {
    "@/lib/pricing": {
      CREDIT_PACKAGES: { research: { priceUgx: 55_000, credits: 2_000 } },
    },
  });
  try {
    process.env.GEMINI_USD_TO_UGX_RATE = "4000";
    assert.equal(usage.getCreditsForGeminiCost(1), 524);
    process.env.GEMINI_USD_TO_UGX_RATE = "invalid";
    assert.throws(() => usage.getCreditsForGeminiCost(1), /must be a positive number/);
  } finally {
    if (previousRate === undefined) delete process.env.GEMINI_USD_TO_UGX_RATE;
    else process.env.GEMINI_USD_TO_UGX_RATE = previousRate;
  }
});

test("Gemini usage logs combine token cost before rounding the operation charge", () => {
  const usage = loadTypeScriptModule("src/lib/ai-usage.ts", {
    "@/lib/pricing": {
      CREDIT_PACKAGES: { research: { priceUgx: 55_000, credits: 2_000 } },
    },
  });
  const log = usage.combineGeminiUsageLogs([
    usage.getGeminiUsageLog("gemini-2.5-flash", {
      promptTokenCount: 1_000,
      candidatesTokenCount: 1_000,
      totalTokenCount: 2_000,
    }),
    usage.getGeminiUsageLog("gemini-2.5-flash", {
      promptTokenCount: 1_000,
      candidatesTokenCount: 1_000,
      totalTokenCount: 2_000,
    }),
  ]);

  assert.equal(log.estimatedCostUsd, 0.0056);
  assert.equal(log.creditsCharged, 3);
  assert.equal(log.promptTokens, 2_000);
  assert.equal(log.outputTokens, 2_000);
  assert.throws(() => usage.combineGeminiUsageLogs([]), /without successful Gemini usage metadata/);
});

test("API responses turn empty error bodies into actionable messages", async () => {
  const { readApiResponse } = loadTypeScriptModule("src/lib/client-api.ts");

  await assert.rejects(
    readApiResponse(new Response("", { status: 500 }), "We couldn't load your credits. Please try again."),
    /We couldn't load your credits\. Please try again\. \(HTTP 500\)\./
  );
  await assert.rejects(
    readApiResponse(new Response(JSON.stringify({ error: "Authentication required." }), { status: 401 }), "Request failed."),
    /Authentication required\./
  );
});

test("research document uploads extract valid DOCX text and reject invalid files", async () => {
  const docxModule = require("docx");
  const docxText = loadTypeScriptModule("src/lib/docx-text.ts");
  const documents = loadTypeScriptModule("src/lib/research-documents.ts", {
    "@/lib/docx-text": docxText,
  });
  const wordFile = await docxModule.Packer.toBuffer(new docxModule.Document({
    sections: [{
      children: [
        new docxModule.Paragraph({ text: "Digital public procurement" }),
        new docxModule.Paragraph({ text: "Research findings and methods" }),
      ],
    }],
  }));
  const parsed = await documents.parseResearchDocument(
    Buffer.from(wordFile),
    docxText.DOCX_MIME_TYPE
  );

  assert.match(parsed.text, /Digital public procurement/);
  assert.match(parsed.text, /Research findings and methods/);
  assert.equal(parsed.wordCount, 7);
  assert.equal(parsed.pageCount, 1);
  await assert.rejects(
    documents.parseResearchDocument(Buffer.from("not a docx"), docxText.DOCX_MIME_TYPE),
    /valid \.docx file/
  );
});

test("guideline formatting normalization accepts common AI value variations", () => {
  const { normalizeGuidelinesFormattingRules } = loadTypeScriptModule("src/lib/guidelines-profile.ts");

  assert.deepEqual(normalizeGuidelinesFormattingRules({
    fontSizePt: "12 pt",
    lineSpacing: "double",
    alignment: "Justified",
    marginsInches: { top: "1 inch", right: 1, bottom: 1, left: 1 },
    customNote: "Use numbered headings",
  }), {
    fontSizePt: 12,
    lineSpacing: 2,
    alignment: "justify",
    marginsInches: { top: 1, right: 1, bottom: 1, left: 1 },
    additionalRules: ["custom note: Use numbered headings"],
  });
  assert.deepEqual(
    normalizeGuidelinesFormattingRules("Use 12-point font and double spacing."),
    { additionalRules: ["Use 12-point font and double spacing."] }
  );
  assert.deepEqual(
    normalizeGuidelinesFormattingRules({ fontSizePt: "large" }),
    { additionalRules: ["Font size: large"] }
  );
  assert.deepEqual(
    normalizeGuidelinesFormattingRules({ margins: "1 inch all around" }),
    { marginsInches: { top: 1, right: 1, bottom: 1, left: 1 } }
  );
});

test("MarzSMS accepts the documented single-recipient response", async () => {
  const previousKey = process.env.MARZSMS_API_KEY;
  const previousSecret = process.env.MARZSMS_API_SECRET;
  const previousBase = process.env.MARZSMS_API_BASE;
  const previousFetch = global.fetch;
  process.env.MARZSMS_API_KEY = "test-key";
  process.env.MARZSMS_API_SECRET = "test-secret";
  process.env.MARZSMS_API_BASE = "https://sms.wearemarz.com/api/v1";
  global.fetch = async (url, options) => {
    assert.equal(String(url), "https://sms.wearemarz.com/api/v1/sms/send");
    assert.equal(
      options.headers.Authorization,
      `Basic ${Buffer.from("test-key:test-secret").toString("base64")}`
    );
    assert.deepEqual(JSON.parse(options.body), {
      recipient: "+256700000000",
      message: "Verification code",
    });
    return new Response(JSON.stringify({
      success: true,
      message: "SMS sent to 1/1 recipient(s)",
      data: {
        total_recipients: 1,
        successful: 1,
        failed: 0,
        total_cost: 50,
        currency: "UGX",
        remaining_balance: 9950,
        results: [{ recipient: "+256700000000", status: "sent" }],
      },
    }), { status: 200 });
  };

  try {
    const { sendMarzSms } = loadTypeScriptModule("src/lib/marz-sms.ts");
    await sendMarzSms("+256700000000", "Verification code");
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.MARZSMS_API_KEY;
    else process.env.MARZSMS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.MARZSMS_API_SECRET;
    else process.env.MARZSMS_API_SECRET = previousSecret;
    if (previousBase === undefined) delete process.env.MARZSMS_API_BASE;
    else process.env.MARZSMS_API_BASE = previousBase;
  }
});

test("MarzSMS advances on a successful provider acknowledgement without counters", async () => {
  const previousKey = process.env.MARZSMS_API_KEY;
  const previousSecret = process.env.MARZSMS_API_SECRET;
  const previousBase = process.env.MARZSMS_API_BASE;
  const previousFetch = global.fetch;
  process.env.MARZSMS_API_KEY = "test-key";
  process.env.MARZSMS_API_SECRET = "test-secret";
  process.env.MARZSMS_API_BASE = "https://sms.wearemarz.com/api/v1";
  global.fetch = async () => new Response(JSON.stringify({
    success: true,
    message: "SMS sent to 1/1 recipient(s)",
  }), { status: 200 });

  try {
    const { sendMarzSms } = loadTypeScriptModule("src/lib/marz-sms.ts");
    await sendMarzSms("+256700000000", "Verification code");
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.MARZSMS_API_KEY;
    else process.env.MARZSMS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.MARZSMS_API_SECRET;
    else process.env.MARZSMS_API_SECRET = previousSecret;
    if (previousBase === undefined) delete process.env.MARZSMS_API_BASE;
    else process.env.MARZSMS_API_BASE = previousBase;
  }
});

test("credit allocation spends earliest-expiring promo, trial, remaining promo, then purchased", () => {
  const credits = loadTypeScriptModule("src/lib/credits.ts", {
    "firebase-admin": {},
    "@/lib/firebase-admin": { getAdminDb: () => { throw new Error("Not used by this test."); } },
    "@/lib/phone-verification": { getPhoneClaimDocumentId: () => "test-claim" },
    "@/lib/terms": { CURRENT_TERMS_VERSION: "test" },
  });

  assert.deepEqual(
    credits.allocateCreditBuckets({
      amount: 40,
      trialCredits: 5,
      purchasedCredits: 100,
      promoLots: [
        { bucketId: "later", remainingCredits: 20, expiresAtMillis: 200 },
        { bucketId: "soon", remainingCredits: 10, expiresAtMillis: 100 },
        { bucketId: "non-expiring", remainingCredits: 3 },
      ],
    }),
    {
      trialCredits: 5,
      purchasedCredits: 2,
      promoLots: [
        { bucketId: "soon", credits: 10, expiresAtMillis: 100 },
        { bucketId: "later", credits: 20, expiresAtMillis: 200 },
        { bucketId: "non-expiring", credits: 3 },
      ],
    }
  );
  assert.equal(
    credits.allocateCreditBuckets({
      amount: 2,
      trialCredits: 1,
      purchasedCredits: 0,
      promoLots: [],
    }),
    null
  );
});

test("partial credit settlements return unused buckets and reject charges above the reservation", () => {
  const credits = loadTypeScriptModule("src/lib/credits.ts", {
    "firebase-admin": {},
    "@/lib/firebase-admin": { getAdminDb: () => { throw new Error("Not used by this test."); } },
    "@/lib/phone-verification": { getPhoneClaimDocumentId: () => "test-claim" },
    "@/lib/terms": { CURRENT_TERMS_VERSION: "test" },
  });
  const allocation = {
    trialCredits: 3,
    purchasedCredits: 10,
    promoLots: [
      { bucketId: "expiring", credits: 5, expiresAtMillis: 100 },
      { bucketId: "non-expiring", credits: 7 },
    ],
  };

  assert.deepEqual(credits.splitCreditAllocation(allocation, 12), {
    charged: {
      trialCredits: 3,
      purchasedCredits: 0,
      promoLots: [
        { bucketId: "expiring", credits: 5, expiresAtMillis: 100 },
        { bucketId: "non-expiring", credits: 4 },
      ],
    },
    returned: {
      trialCredits: 0,
      purchasedCredits: 10,
      promoLots: [{ bucketId: "non-expiring", credits: 3 }],
    },
  });
  assert.throws(() => credits.splitCreditAllocation(allocation, 26), /exceeds its reservation/);
});

test("legacy text conversion preserves headings, lists, and Markdown tables as editor nodes", () => {
  const editorContent = loadTypeScriptModule("src/lib/editor-content.ts");
  const document = editorContent.plainTextToEditorDocument(
    "# Study overview\n\n- First point\n- Second point\n\n1. First step\n2. Second step\n\n| Topic | Finding |\n| --- | --- |\n| Access | Improved |"
  );

  assert.deepEqual(
    document.content.map((node) => node.type),
    ["heading", "bulletList", "orderedList", "table"]
  );
  assert.equal(document.content[3].content[0].content[0].type, "tableHeader");
  assert.equal(document.content[3].content[1].content[0].type, "tableCell");
});

test("Tiptap DOCX conversion retains profile formatting and rejects unsafe images", async () => {
  const docx = require("docx");
  const converter = loadTypeScriptModule("src/lib/tiptapToDocx.ts", { docx });
  const blocks = await converter.tiptapToDocx({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Heading" }] },
      {
        type: "paragraph",
        attrs: { textAlign: "center", lineSpacing: 1.5, firstLineIndentInches: 0.25 },
        content: [{ type: "text", text: "Formatted text", marks: [{ type: "bold" }] }],
      },
      { type: "pageBreak" },
    ],
  }, {
    formatting: {
      fontFamily: "Arial",
      fontSizePt: 12,
      lineSpacing: 1.5,
      alignment: "justify",
      firstLineIndentInches: 0.25,
    },
  });
  assert.equal(converter.getDocxDefaultStyles({}), undefined);
  assert.deepEqual(converter.getDocxDefaultStyles({ fontFamily: "Arial", fontSizePt: 12, lineSpacing: 1.5 }), {
    default: {
      document: {
        run: { font: "Arial", size: 24 },
        paragraph: { spacing: { line: 360 } },
      },
    },
  });
  const docxStructure = JSON.stringify(blocks.map((block) => block.root));

  assert.equal(blocks.length, 3);
  assert.match(docxStructure, /w:ascii.*Arial/);
  assert.match(docxStructure, /w:val.*24/);
  assert.match(docxStructure, /w:line.*360/);
  assert.match(docxStructure, /w:val.*center/);
  assert.match(docxStructure, /w:firstLine.*360/);
  assert.match(docxStructure, /w:pageBreakBefore/);

  await assert.rejects(
    converter.tiptapToDocx({
      type: "doc",
      content: [{ type: "image", attrs: { src: "http://example.test/image.png" } }],
    }),
    converter.TiptapDocxConversionError
  );
});

test("basic editor shapes are exported as PNG drawings in DOCX", async () => {
  const docx = require("docx");
  const JSZip = require("jszip");
  const converter = loadTypeScriptModule("src/lib/tiptapToDocx.ts", { docx });
  const png = createPng(640, 400);
  const blocks = await converter.tiptapToDocx({
    type: "doc",
    content: [{
      type: "shape",
      attrs: { shape: "arrow", pngData: png.toString("base64") },
    }],
  });
  const document = new docx.Document({ sections: [{ children: blocks }] });
  const buffer = await docx.Packer.toBuffer(document);
  const zip = await JSZip.loadAsync(buffer);
  const mediaName = Object.keys(zip.files).find((name) => /^word\/media\/.+\.png$/.test(name));

  assert.ok(mediaName);
  assert.deepEqual(await zip.file(mediaName).async("nodebuffer"), png);
  await assert.rejects(
    converter.tiptapToDocx({ type: "doc", content: [{ type: "shape", attrs: { shape: "arrow" } }] }),
    converter.TiptapDocxConversionError
  );
});

test("document settings ignore legacy automatic page-number preferences", () => {
  const settings = loadTypeScriptModule("src/lib/document-settings.ts");
  assert.deepEqual(settings.normalizeDocumentSettings({
    headerText: "Research",
    footerText: "Draft",
    showPageNumbers: true,
    pageNumberStart: 5,
  }), {
    headerText: "Research",
    footerText: "Draft",
  });
});
