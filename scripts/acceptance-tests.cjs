const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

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
        { bucketId: "soon", credits: 10 },
        { bucketId: "later", credits: 20 },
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
