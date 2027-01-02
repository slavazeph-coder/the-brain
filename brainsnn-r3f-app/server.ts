import express from "express";
import { createCompression, setStaticCacheHeaders } from "./src/server/staticDelivery.js";
import { securityHeaders, securityTxt } from "./src/server/securityHeaders.js";
import path from "path";
import { readFileSync } from "node:fs";
import crypto from "crypto";
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from "dotenv";
import { analyzeContentLocally } from "./src/lib/analysisEngine.js";
import {
  createAutopsyFromLayerStack,
  createRewriteFromLayerStack,
  getEngineStatusSnapshot,
  runLayerRouter
} from "./src/lib/layerRouter.js";
import { LAYER_CATALOG } from "./src/lib/layerCatalog.js";
import { SOLITON_PRESETS, computeSolitonPreset, exploreSolitonField } from "./src/lib/solitonLayer.js";
import { computeFirewall } from "./src/lib/firewallLayer.js";
import { computeAffect } from "./src/lib/affectLayer.js";
import { applyRouteMeta } from "./src/lib/routeMeta.js";
import { buildSitemap } from "./src/lib/sitemap.js";
import { pageStatus } from "./src/lib/pageStatus.js";
import { encodePng, fitInto } from "./src/lib/png.js";
import { PowderEngine } from "./src/features/powder/powderEngine.ts";
import { applyDecodedGrid, decodeGrid } from "./src/features/powder/share.ts";
import { renderGrid } from "./src/features/powder/renderGrid.ts";
import {
  createReplayNeuralInput,
  normalizeRemoteDecoderResponse,
  getNeuralGatewayCapabilities,
  deriveDecodeUncertainty,
} from "./src/lib/neuralInputGateway.js";
import { BODY_LIMITS, LIMITS, RateLimiter, SpendCeiling, resolveGeminiCeiling, routeTier } from "./src/lib/rateLimit.js";
import { formatEventLine, normalizeEvent } from "./src/lib/eventSink.js";
import { createNeuralApiRouter } from "./src/server/neuralApi.js";
import { createEventStore } from "./src/lib/eventStore.js";
import { spawn } from "node:child_process";
import { agentLabCacheMaxAge, createAgentLabFeed } from "./src/lib/agentLabFeed.js";
import { compareEngineInputs } from "./src/lib/engineComparison.js";
import { analyzeContentWithGpu, createGpuInferenceClient } from "./src/server/gpuInference.js";
import { createGpuBridge } from "./src/server/gpuBridge.js";
import { legacyRedirect } from "./src/app/legacyRoutes.js";
import { createArenaRouter } from "./src/server/arenaStatic.js";
import { createWorldWorkerProxy } from "./src/server/worldWorkerProxy.js";
import { createProjectReviewService } from "./src/server/projectReview.js";
import { createTradeReviewService } from "./src/server/tradeReview.js";
import { createApiWaitlist } from "./src/server/apiWaitlist.js";
import { createPlaceMcpEndpoint, createPrivatePlaceMcpEndpoint, unreadableBody } from "./src/server/placeMcp.js";
import { createPlaceConnectorStore, keepUsageTrimmed } from "./src/server/placeConnectorStore.js";
import { createPlaceConnectorAdmin } from "./src/server/placeConnectorAdmin.js";
import { createAppsChallenge } from "./src/server/appsChallenge.js";
import { connectHostHome, connectPageRoutes } from "./src/server/connectStatic.js";
import { CONNECT_HOST } from "./src/place/connectPages.js";
import { DEMO_PLACE } from "./src/place/demoPlace.js";
import { DEMO_PACKET } from "./src/place/demoPacket.js";
import { createRegistry, REGISTRY_ROUTE } from "./src/place/registry.js";
import { createWorldProjectService } from "./src/server/worldProjectService.js";
import { createWorldGraceService } from "./src/server/worldGraceService.js";
import { createWorldEngineService } from "./src/server/worldEngineService.js";
import { createProjectProcessingBridge } from "./src/server/projectProcessingBridge.js";
import { createRobotTaskDraftService } from "./src/server/robotTaskDraft.js";
import { createPaidAnalysisRouter } from "./arena-analysis/server.cjs";


dotenv.config();
const gpuBridge = createGpuBridge(process.env);
const gpuInference = createGpuInferenceClient(process.env, { transport: gpuBridge });

export const app = express();
// HSTS, same-origin framing, nosniff, referrer and permissions policies on every response (docs/enterprise-readiness.md).
app.use(securityHeaders());
app.get('/.well-known/security.txt', (_req, res) => { res.type('text/plain').setHeader('Cache-Control', 'public, max-age=86400'); res.send(securityTxt()); });
// ChatGPT app submission checks domain ownership here (src/server/appsChallenge.js); a 404 unless the token is set.
app.get('/.well-known/openai-apps-challenge', createAppsChallenge({ env: process.env }));
// Compressed text and long-lived hashed assets: see src/server/staticDelivery.js.
app.use(createCompression());
// The arena is a standalone application with relative assets. Keep both its
// documents and its missing-file responses ahead of Vite/the SPA catch-all.
app.use((req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method)) return next();
  const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  const redirect = legacyRedirect(req.path, query);
  if (redirect) return res.redirect(308, redirect);
  next();
});
const arenaRouter = createArenaRouter({
  directory: path.join(process.cwd(), process.env.NODE_ENV === 'production' ? 'dist/arena' : 'public/arena'),
});
// Isolated lab document and assets must never fall through to the React shell.
app.use('/lab/meshlets', createArenaRouter({
  label: 'Meshlets lab',
  directory: path.join(process.cwd(), process.env.NODE_ENV === 'production' ? 'dist/lab/meshlets' : 'public/lab/meshlets'),
}));
app.use('/arena', (req, res, next) => {
  // Curated synthetic tasks use the shared React shell; the robot arena stays standalone.
  if (req.path === '/tasks' || req.path.startsWith('/tasks/')) return next();
  return arenaRouter(req, res, next);
});
// Authenticate and bound worker bodies before the general JSON parser/limiter.
app.use('/api/gpu-worker', gpuBridge.handle);
// World Builder processing on this site: streamed 4 MiB upload chunks, so also ahead of the parser and limiter.
const worldProcessing = createWorldWorkerProxy(process.env);
// Named customer credentials and retained evidence have a separate, durable
// boundary from the existing anonymous/owner browser processing sessions.
// Both authenticate before reading bodies; uploads retain their 4 MiB cap.
const worldProjects = createWorldProjectService({ env: process.env });
const worldGrace = createWorldGraceService({ env: process.env, projects: worldProjects });
const worldEngine = createWorldEngineService({ env: process.env, projects: worldProjects });
const projectProcessing = createProjectProcessingBridge({ env: process.env, projects: worldProjects });
app.use('/api/world/v1/grace', worldGrace.handle);
app.use('/api/world/v1/engine', worldEngine.handle);
app.use('/api/world/v1/processing', projectProcessing.handle);
app.use('/api/world/v1', worldProjects.handle);
// Authenticate and bound review bodies before the general parser. The service
// is initialized below with the existing server-only model and spend ceiling.
app.use('/api/world/project-review', (req, res, next) => projectReview.handle(req, res, next));
app.use('/api/world/trade-review', (req, res, next) => tradeReview.handle(req, res, next));
app.post('/api/world/robot-task-draft', (req, res) => robotTaskDraft.handle(req, res));
app.use('/api/world', worldProcessing.handle);
const readAgentLabFeed = createAgentLabFeed();
app.get('/api/agent-lab/summary', async (_req, res) => {
  const feed = await readAgentLabFeed();
  res.setHeader('Cache-Control', `public, max-age=${agentLabCacheMaxAge(feed)}, must-revalidate`);
  res.json(feed);
});


// Railway terminates TLS at its edge and forwards, so without this every
// request arrives from the proxy's address and the rate limiter below would key
// every visitor to one bucket — one busy user would lock out the site. Trusting
// exactly one hop takes the address Railway itself appended, which a client
// cannot forge by sending its own X-Forwarded-For.
app.set("trust proxy", 1);

app.use(connectHostHome);

app.use('/api/arena/analysis', createPaidAnalysisRouter());

app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), handleStripeWebhook);

// Body caps are per-route and mounted before the general parser, which then
// skips anything already parsed. The old single 2 MB cap applied to /api/analyze
// too, and that endpoint embeds the body in a Gemini prompt paid for with the
// operator's key — 2 MB is roughly 500,000 tokens of attacker-chosen text.
app.use("/api/analyze", express.json({ limit: BODY_LIMITS.analyze }));
app.use("/api/v1/multimodal/ingest", express.json({ limit: BODY_LIMITS.neural }));
app.use("/api/v1/neural/predict", express.json({ limit: BODY_LIMITS.neural }));
app.use("/api/engine/compare", (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
}, express.json({ limit: '64kb' }));

app.use("/api/events", express.json({ limit: BODY_LIMITS.events }));
// A waitlist sign-up is a handful of short fields.
app.use("/api/world/waitlist", express.json({ limit: '8kb' }));
// Validate a browser's Origin before parsing any MCP request body.
const APP_URL = process.env.APP_URL || process.env.PUBLIC_APP_URL || "https://www.brainsnn.com";
// Origins beyond the assistants and this site: XIO Connect's own address, whose
// pages call /mcp themselves, then any in the setting, comma-separated, for a
// staging host or a property-management portal that calls it from a page.
const XIO_CONNECT_ORIGINS = [`https://${CONNECT_HOST}`, process.env.XIO_CONNECT_ALLOWED_ORIGINS || ""].join(",");
const placeMcp = createPlaceMcpEndpoint({ place: DEMO_PLACE, packets: [DEMO_PACKET], siteUrl: APP_URL, allowedOrigins: XIO_CONNECT_ORIGINS });
// Real buildings, each behind its own secret link (docs/xio-connect-private.md).
// Off unless a database is configured; XIO_CONNECT_PRIVATE_ENABLED=0 turns it off.
const placeConnectorStore = createPlaceConnectorStore({ env: process.env });
const privateMcp = placeConnectorStore.enabled
  ? createPrivatePlaceMcpEndpoint({ store: placeConnectorStore, siteUrl: APP_URL, allowedOrigins: XIO_CONNECT_ORIGINS })
  : null;
// One Origin check covers /mcp and every /mcp/p/<link> under it.
app.use("/mcp", placeMcp.validateOrigin, express.json({ limit: BODY_LIMITS.mcp }), unreadableBody);
// A building record can run to 256 KiB of JSON; the store enforces that exact limit.
app.use("/api/xio-connect", express.json({ limit: "1mb" }));
app.use(express.json({ limit: BODY_LIMITS.general }));

const PORT = Number(process.env.PORT) || 3000;
const STRIPE_API_BASE = "https://api.stripe.com/v1";
/** Shown to a visitor whenever a lead could not be delivered, so the trail never dead-ends. */
const LEADS_FALLBACK_EMAIL = process.env.LEADS_FALLBACK_EMAIL || "hello@brainsnn.com";
const tribeResearchEnabled = () => String(process.env.ENABLE_TRIBE_RESEARCH || "").toLowerCase() === "true";

// Initialize Gemini safely
let ai: GoogleGenAI | null = null;
const apiKey = process.env.GEMINI_API_KEY;

// Global memory for storing Gemini quota-limited state (e.g., when 429 quota limits are hit)
let isGeminiQuotaLimited = false;
let lastQuotaCheckTime = 0;

if (apiKey && apiKey !== "MY_GEMINI_API_KEY" && apiKey !== "") {
  try {
    ai = new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
    console.log("Gemini API initialized successfully via process.env.GEMINI_API_KEY");
  } catch (error) {
    console.error("Failed to initialize Gemini API:", error);
  }
} else {
  console.log("No valid Gemini API key found. Defaulting to local physical SNN wave-equation simulation.");
}

// ----------------------------------------------------
// Deterministic High-Fidelity Local SNN Simulation Fallback
// ----------------------------------------------------
function runLocalSimulation(content: string, type: string): any {
  const localResult = (analyzeContentLocally as any)({ content, contentType: type, forceFallback: true });
  const baseResult = {
    ...localResult,
    riskRating: localResult.gaugeGapScore >= 70 ? "High" : localResult.gaugeGapScore >= 48 ? "Medium" : "Low",
  };
  return (runLayerRouter as any)({
    content,
    contentType: type,
    baseResult,
    providerTrace: [
      { stage: "Local fallback", status: "completed", note: "Deterministic BrainSNN local layer stack used because primary model was unavailable." }
    ],
    engineStatus: getEngineStatusSnapshot(process.env),
  });
}

// Helper function to call Gemini with robust exponential backoff retry for transient errors.
//
// maxRetries was 2, and the caller loops over two models, so one HTTP request
// could bill six calls. It is now 1: two models × two attempts, and the loop
// stops on quota rather than trying the second model with the same exhausted
// project. Every attempt is charged against the process-wide spend ceiling
// first, so the count is of calls actually paid for, not requests received.
async function callGeminiWithRetry(aiClient: GoogleGenAI, options: any, maxRetries = 1, delayMs = 600): Promise<any> {
  let attempt = 0;
  while (true) {
    try {
      if (!geminiCeiling.tryConsume()) throw new GeminiCeilingReached("Gemini hourly ceiling reached.");
      return await aiClient.models.generateContent(options);
    } catch (error: any) {
      if (error instanceof GeminiCeilingReached) throw error;
      attempt++;
      const errorStr = String(error?.message || error || "");
      
      // If the error represents hard quota exhaustion, we fail-fast immediately
      const isQuotaLimit = errorStr.toLowerCase().includes("quota") || 
                           errorStr.toLowerCase().includes("exhausted") ||
                           errorStr.toLowerCase().includes("billing") ||
                           errorStr.toLowerCase().includes("limit") ||
                           errorStr.toLowerCase().includes("resource_exhausted");

      const isTransient = (errorStr.includes("503") || 
                           errorStr.includes("502") || 
                           (errorStr.includes("429") && !isQuotaLimit) ||
                           errorStr.toLowerCase().includes("unavailable") || 
                           errorStr.toLowerCase().includes("high demand") ||
                           (errorStr.toLowerCase().includes("rate limit") && !isQuotaLimit));
      
      if (attempt <= maxRetries && isTransient) {
        console.log(`Gemini API returned transient congestion error (attempt ${attempt}/${maxRetries}): ${errorStr.substring(0, 80)}. Retrying in ${delayMs}ms...`);
        await new Promise(resolve => setTimeout(resolve, delayMs));
        delayMs *= 2;
        continue;
      }
      throw error;
    }
  }
}

function verifyStripeSignature(rawBody: Buffer, signatureHeader = "", secret = "") {
  if (!rawBody || !signatureHeader || !secret) return false;
  const parts = Object.fromEntries(signatureHeader.split(",").map((part) => {
    const [key, ...value] = part.split("=");
    return [key, value.join("=")];
  }));
  const timestamp = parts.t;
  const signature = parts.v1;
  if (!timestamp || !signature) return false;
  const payload = `${timestamp}.${rawBody.toString("utf8")}`;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signature, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function handleStripeWebhook(req: express.Request, res: express.Response) {
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(501).json({ error: "Stripe webhook secret is not configured." });
  }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
  const signature = req.header("stripe-signature") || "";
  if (!verifyStripeSignature(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET)) {
    return res.status(400).json({ error: "Invalid Stripe signature." });
  }
  let event: any;
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Invalid Stripe event JSON." });
  }
  const trackedEvents = new Set([
    "checkout.session.completed",
    "customer.subscription.created",
    "customer.subscription.updated",
    "customer.subscription.deleted",
  ]);
  if (trackedEvents.has(event.type)) {
    console.log(`[Stripe] ${event.type}`, {
      id: event.id,
      customer: event.data?.object?.customer,
      subscription: event.data?.object?.subscription || event.data?.object?.id,
      status: event.data?.object?.status,
    });
  }
  return res.json({ received: true });
}

// ----------------------------------------------------
// RATE LIMITING
// ----------------------------------------------------
//
// The logic lives in src/lib/rateLimit.js with unit tests and an injected clock;
// this is only the wiring. See that file for why the endpoints below are the
// risky ones and why an in-memory limiter is per-process.

const limiters = {
  analyze: new RateLimiter(LIMITS.analyze),
  neural: new RateLimiter(LIMITS.neural),
  magicLink: new RateLimiter(LIMITS.magicLink),
  general: new RateLimiter(LIMITS.general),
  events: new RateLimiter(LIMITS.events),
  waitlist: new RateLimiter(LIMITS.waitlist),
  mcp: new RateLimiter(LIMITS.mcp),
};

/** Bounds what the process can spend on Gemini however many callers ask.
 *  Tune with GEMINI_HOURLY_CEILING; 0 stops paid calls without removing the key. */
const geminiCeiling = new SpendCeiling(resolveGeminiCeiling(process.env));
const robotTaskDraft = createRobotTaskDraftService({
  authorize: req => worldProcessing.ownerSession(req),
  tryConsume: () => geminiCeiling.tryConsume(),
  apiKey,
});

/** Marks the one error the analyze handler must answer with the local engine. */
class GeminiCeilingReached extends Error {}

// A finite design-review team. Geometry and money are computed by the shared
// deterministic tools; the provider can propose references and commentary only.
const projectReviewModel = process.env.WORLD_REVIEW_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const projectReview = createProjectReviewService({
  authorize: (req: express.Request) => worldProcessing.ownerSession(req),
  enabled: process.env.WORLD_REVIEW_ENABLED !== '0' && !!ai && worldProcessing.status().passcode,
  model: projectReviewModel,
  provider: 'google-gemini',
  generate: async ({system, prompt, signal, maxOutputTokens}: {
    role: string; system: string; prompt: string; signal: AbortSignal; maxOutputTokens: number;
  }) => {
    if (!ai) throw new Error('The project review provider is unavailable.');
    signal.throwIfAborted();
    // No hidden retries: each team stage uses one counted, bounded model call.
    const response = await callGeminiWithRetry(ai, {
      model: projectReviewModel,
      contents: prompt,
      config: {
        systemInstruction: system,
        responseMimeType: 'application/json',
        temperature: 0.2,
        maxOutputTokens,
        abortSignal: signal,
        httpOptions: {timeout: 30000, retryOptions: {attempts: 1}},
      },
    }, 0);
    signal.throwIfAborted();
    return {text: response.text || '', model: response.modelVersion || projectReviewModel};
  },
});

// Each trade-team stage makes one real, counted model request. Both application
// and SDK retries are disabled so the receipt's call count matches the attempts.
const tradeReviewModel = process.env.WORLD_TRADE_REVIEW_MODEL || process.env.WORLD_REVIEW_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const tradeReview = createTradeReviewService({
  authorize: (req: express.Request) => worldProcessing.ownerSession(req),
  enabled: !/^(0|false|off)$/i.test(process.env.WORLD_TRADE_REVIEW_ENABLED || '') && !!ai && worldProcessing.status().passcode,
  model: tradeReviewModel,
  provider: 'google-gemini',
  tryConsume: () => geminiCeiling.tryConsume(),
  generate: async ({system, prompt, signal, maxOutputTokens}: {
    role: string; system: string; prompt: string; signal: AbortSignal; maxOutputTokens: number;
  }) => {
    if (!ai) throw new Error('The trade review provider is unavailable.');
    signal.throwIfAborted();
    const response = await ai.models.generateContent({
      model: tradeReviewModel,
      contents: prompt,
      config: {
        systemInstruction: system,
        responseMimeType: 'application/json',
        temperature: 0.2,
        maxOutputTokens,
        abortSignal: signal,
        httpOptions: {timeout: 30000, retryOptions: {attempts: 1}},
      },
    });
    signal.throwIfAborted();
    return {text: response.text || '', model: response.modelVersion || tradeReviewModel};
  },
});

// Keys are attacker-supplied, so the maps are swept rather than left to grow.
// unref() so this timer never holds the process open by itself.
setInterval(() => {
  for (const limiter of Object.values(limiters)) limiter.sweep();
}, 5 * 60 * 1000).unref();

function limit(name: keyof typeof limiters, keyOf?: (req: express.Request) => string) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = keyOf ? `${req.ip}|${keyOf(req)}` : String(req.ip);
    const result = limiters[name].consume(key);
    res.setHeader("X-RateLimit-Limit", String(limiters[name].limit));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    if (result.allowed) return next();
    res.setHeader("Retry-After", String(result.retryAfterSeconds));
    return res.status(429).json({
      error: "Too many requests. Please wait a moment and try again.",
      retryAfter: result.retryAfterSeconds,
    });
  };
}

// Stable CPU-first Neural Mirror API. The router owns only V1 multimodal and
// neural routes; legacy decoded-communication endpoints below remain separate.
const neuralApi = createNeuralApiRouter({
  env: process.env,
  fetchImpl: globalThis.fetch,
  limiter: limit("neural"),
});
app.use("/api/v1", neuralApi.router);

// ----------------------------------------------------
// API ENDPOINTS
// ----------------------------------------------------

// Health check endpoint for container orchestrators (Railway healthcheckPath).
// Declared before the limiter so a throttled instance never fails its own health
// check and gets restarted for being popular.
app.get("/healthz", (_req, res) => {
  res.status(200).json({ status: "ok" });
});

// The sitemap, built from the same route table that decides what each URL's
// title and social card say. robots.txt points here. Declared above the API
// limiter for the same reason as the health check: it is cheap, it is public,
// and a crawler that gets a 429 on it may not come back for a while.
app.get("/sitemap.xml", (_req, res) => {
  res.type("application/xml").send(buildSitemap(APP_URL));
});

// Floor under every API route that does not declare its own tier. Routes that
// do are skipped here and limited once, at their own mount — see DEDICATED_ROUTES
// in rateLimit.js for why stacking the two was wrong rather than cautious.
const generalLimit = limit("general");
app.use("/api", (req, res, next) => {
  // Inside a mounted middleware req.path is relative to "/api", so the full
  // path has to be reassembled before it can be matched against the table.
  if (routeTier(req.originalUrl.split("?")[0]) !== "general") return next();
  return generalLimit(req, res, next);
});

// API access waitlist. Shares the World Projects database; the owner reads it
// with the existing World passcode session, never with a public route.
const apiWaitlist = createApiWaitlist({ env: process.env });
app.post("/api/world/waitlist", limit("waitlist"), apiWaitlist.submit);

// The public registry behind /connect/verified/: anyone can look up a record's
// Verified status by id. It lists only the records given here, the made-up
// Maple Court building and its packet, and never reads the private building
// store, so a private building answers exactly like an unknown id. Limited by
// the general API floor above.
const publicRegistry = createRegistry({ places: [DEMO_PLACE], packets: [DEMO_PACKET] });
app.get(REGISTRY_ROUTE, publicRegistry.handle);

// The remote MCP connector people add to Claude or ChatGPT by URL
// (docs/mcp-connector.md). Read-only, one place per connection, and for now
// that place is the Maple Court demo building. Declared here, ahead of the
// static files and the SPA catch-all, so GET /mcp is a 405 for MCP clients
// rather than the app's HTML.
app.post(["/mcp", "/mcp/"], limit("mcp"), placeMcp.handle);
app.all(["/mcp", "/mcp/"], placeMcp.methodNotAllowed);
// The same demo under the address each app's directory listing uses; the
// path only labels the logs (CLIENT_PATHS in src/server/placeMcp.js).
app.post(["/mcp/:client(chatgpt|claude)", "/mcp/:client(chatgpt|claude)/"], limit("mcp"), placeMcp.handle);
app.all(["/mcp/:client(chatgpt|claude)", "/mcp/:client(chatgpt|claude)/"], placeMcp.methodNotAllowed);
// One real building per secret link. Without a database there are no links,
// so every address answers as an inactive link would.
app.post(["/mcp/p/:token", "/mcp/p/:token/"], limit("mcp"), privateMcp ? privateMcp.handle : (_req: express.Request, res: express.Response) => {
  res.status(404).json({ jsonrpc: "2.0", error: { code: -32001, message: "This XIO Connect link is not active. Ask the building manager for a current link." }, id: null });
});
app.all(["/mcp/p/:token", "/mcp/p/:token/"], placeMcp.methodNotAllowed);
// Owner-only management of those buildings and links, with the World passcode
// session; scripts/xio-connect-admin.mjs does the same from a shell.
app.use("/api/xio-connect", createPlaceConnectorAdmin({
  store: placeConnectorStore,
  authorize: (req: express.Request) => worldProcessing.ownerSession(req),
  siteUrl: APP_URL,
  onRevoke: () => privateMcp?.forget(),
  waitlist: apiWaitlist,
}));
app.get("/api/world/waitlist/entries", apiWaitlist.exporter((req: express.Request) => worldProcessing.ownerSession(req)));

app.get("/api/layers", (_req, res) => {
  const status = getEngineStatusSnapshot(process.env);
  res.json({
    totalLayers: LAYER_CATALOG.length,
    coreLayers: status.coreLayers,
    layers: LAYER_CATALOG,
  });
});

// ----------------------------------------------------
// SOCIAL CARD FOR A SHARED CIRCUIT
// ----------------------------------------------------
//
// The share button says the link "carries the whole grid, no server involved",
// and it does — but the preview everyone sees before deciding whether to open it
// was the same generic site card as every other URL. A shared circuit is the one
// thing on this site whose preview can show what was actually shared.
//
// So the card is drawn from the link: decode the grid, load it into a real
// engine, and render it with the same function the browser canvas uses, which
// means the preview cannot drift from what opening the link shows.
const OG_WIDTH = 1200;
const OG_HEIGHT = 630;

app.get("/api/og/lab", (req, res) => {
  const share = typeof req.query.grid === "string" ? req.query.grid : "";
  const grid = decodeGrid(share);
  // decodeGrid already bounds the string length and the dimensions, and returns
  // null for anything it does not fully understand.
  if (!grid) return res.status(404).json({ error: "not_a_grid" });

  const engine = new PowderEngine({ width: grid.width, height: grid.height });
  if (!applyDecodedGrid(engine, grid)) return res.status(404).json({ error: "not_a_grid" });

  const pixels = { data: new Uint8ClampedArray(engine.size * 4) };
  // No neuro layer: a card is one still frame of the drawn circuit, not a run of
  // it, so nothing is firing and weights come from the link itself.
  renderGrid(engine, null, pixels);

  const framed = fitInto(
    { width: grid.width, height: grid.height, data: pixels.data },
    OG_WIDTH,
    OG_HEIGHT,
  );

  // The whole grid is in the URL, so the response is a pure function of it and
  // can be cached forever. A different circuit is a different URL.
  res.type("image/png");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  return res.send(encodePng(OG_WIDTH, OG_HEIGHT, framed));
});

app.get("/api/engines/status", async (_req, res) => {
  const status = getEngineStatusSnapshot(process.env);
  res.setHeader('Cache-Control', 'no-store');
  status.engines.gpu = await gpuInference.health();
  if (status.engines.tribe.configured && status.engines.tribe.enabled) {

    try {
      const health = await fetch(`${process.env.TRIBE_API_URL}/health`, { signal: AbortSignal.timeout(2500) }).then((r) => r.json());
      status.engines.tribe = { ...status.engines.tribe, status: "online", modelLoaded: Boolean(health.model_loaded) };
    } catch {
      status.engines.tribe = { ...status.engines.tribe, status: "unreachable" };
    }
  }
  res.json(status);
});

app.get("/api/engines/tribe/health", async (_req, res) => {
  if (!tribeResearchEnabled()) {
    return res.status(403).json({
      error: "TRIBE research access is disabled (set ENABLE_TRIBE_RESEARCH=true explicitly).",
      status: "disabled",
      researchOnly: true,
      commercialUse: false,
    });
  }
  if (!process.env.TRIBE_API_URL) {
    return res.status(501).json({ error: "TRIBE_API_URL is not configured.", status: "not_configured", researchOnly: true, commercialUse: false });
  }
  try {
    const response = await fetch(`${process.env.TRIBE_API_URL}/health`, { signal: AbortSignal.timeout(4000) });
    const body = await response.json();
    return res.status(response.ok ? 200 : response.status).json({
      ...body,
      provider: "TRIBE v2 reference",
      researchOnly: true,
      commercialUse: false,
    });
  } catch (error: any) {
    return res.status(503).json({ error: error?.message || "TRIBE health check failed.", status: "unreachable" });
  }
});

app.get("/api/engines/tribe/scenarios", async (_req, res) => {
  if (!tribeResearchEnabled()) {
    return res.status(403).json({
      error: "TRIBE research access is disabled (set ENABLE_TRIBE_RESEARCH=true explicitly).",
      status: "disabled",
      scenarios: [],
      researchOnly: true,
      commercialUse: false,
    });
  }
  if (!process.env.TRIBE_API_URL) {
    return res.status(501).json({ error: "TRIBE_API_URL is not configured.", status: "not_configured", scenarios: [], researchOnly: true, commercialUse: false });
  }
  try {
    const response = await fetch(`${process.env.TRIBE_API_URL}/scenarios`, { signal: AbortSignal.timeout(5000) });
    const body = await response.json();
    return res.status(response.ok ? 200 : response.status).json({
      ...body,
      provider: "TRIBE v2 reference",
      researchOnly: true,
      commercialUse: false,
    });
  } catch (error: any) {
    return res.status(503).json({ error: error?.message || "TRIBE scenarios unavailable.", scenarios: [] });
  }
});

// Runs two bounded local scans. The general API limiter applies; no paid model,
// persistence, acceptance or promotion action is available through this route.
app.post('/api/engine/compare', (req, res) => {
  try {
    return res.json(compareEngineInputs(req.body, { revision: process.env.RAILWAY_GIT_COMMIT_SHA || null }));
  } catch (error) {
    return res.status(error instanceof TypeError ? 400 : 500).json({
      error: error instanceof TypeError ? error.message : 'The local comparison could not complete.',
    });
  }
});

app.post("/api/rewrite", (req, res) => {
  const { content, goal } = req.body || {};
  if (!content || String(content).trim().length < 12) {
    return res.status(400).json({ error: "Content is required for rewrite." });
  }
  const rewrite = createRewriteFromLayerStack(content, goal || "trust");
  const comparison = (runLayerRouter as any)({
    content: rewrite.content,
    contentType: "text",
    baseResult: (analyzeContentLocally as any)({ content: rewrite.content, contentType: "text", forceFallback: true }),
    providerTrace: [{ stage: "Rewrite layer stack", status: "completed", note: "Counter-Draft, Refutation, Tone Shifter and Persona Simulator generated the rewrite." }],
    engineStatus: getEngineStatusSnapshot(process.env),
  });
  return res.json({ ...rewrite, comparison });
});

app.post("/api/autopsy", (req, res) => {
  const { leftContent, rightContent, left, right } = req.body || {};
  const resolvedLeft = leftContent || left;
  const resolvedRight = rightContent || right;
  if (!resolvedLeft || !resolvedRight) {
    return res.status(400).json({ error: "Both leftContent and rightContent are required." });
  }
  return res.json(createAutopsyFromLayerStack(resolvedLeft, resolvedRight));
});

// Layer 103 — 39 Hz Soliton Field. Deterministic microtubule ionic-soliton /
// gamma-synchrony model. Runs fully offline (no model key required).
app.post("/api/soliton", (req, res) => {
  try {
    const { content, type, contentType } = req.body || {};
    const inputType = type || contentType || "text";
    if (!content || String(content).trim().length < 4) {
      return res.status(400).json({ error: "Content is required for the 39 Hz soliton field." });
    }
    const routed = (runLayerRouter as any)({
      content,
      contentType: inputType,
      baseResult: (analyzeContentLocally as any)({ content, contentType: inputType, forceFallback: true }),
      providerTrace: [
        { stage: "L103 39 Hz Soliton Field", status: "completed", note: "Microtubule ionic-soliton gamma model evaluated locally." }
      ],
      engineStatus: getEngineStatusSnapshot(process.env),
    });
    return res.json({
      solitonField: routed.solitonField,
      affectProfile: routed.affectProfile,
      firewallSignals: routed.firewallSignals,
      receipt: routed.receipt,
    });
  } catch (error: any) {
    console.error("Error evaluating 39 Hz soliton field:", error?.message || error);
    return res.status(500).json({ error: "Failed to evaluate the 39 Hz soliton field." });
  }
});

// Layer 4 — Cognitive Firewall. Deterministic manipulation-pressure profile
// (categories, per-sentence heatmap, grade, tactics). Offline, no model key.
app.post("/api/firewall", (req, res) => {
  try {
    const { content, type, contentType } = req.body || {};
    const inputType = type || contentType || "text";
    if (!content || String(content).trim().length < 4) {
      return res.status(400).json({ error: "Content is required for the Cognitive Firewall." });
    }
    const base = (analyzeContentLocally as any)({ content, contentType: inputType, forceFallback: true });
    const firewall = (computeFirewall as any)({ content, metrics: base.metrics, isFallback: true });
    return res.json({ firewall, metrics: base.metrics });
  } catch (error: any) {
    console.error("Error evaluating Cognitive Firewall:", error?.message || error);
    return res.status(500).json({ error: "Failed to evaluate the Cognitive Firewall." });
  }
});

// Layer 29 — Affective Decoder. Deterministic affect taxonomy on Russell's
// valence×arousal circumplex + per-sentence trajectory. Offline, no model key.
app.post("/api/affect", (req, res) => {
  try {
    const { content, type, contentType } = req.body || {};
    const inputType = type || contentType || "text";
    if (!content || String(content).trim().length < 4) {
      return res.status(400).json({ error: "Content is required for the Affective Decoder." });
    }
    const base = (analyzeContentLocally as any)({ content, contentType: inputType, forceFallback: true });
    const firewall = (computeFirewall as any)({ content, metrics: base.metrics, isFallback: true });
    const affect = (computeAffect as any)({ content, metrics: base.metrics, firewallSignals: firewall });
    return res.json({ affect, metrics: base.metrics });
  } catch (error: any) {
    console.error("Error evaluating Affective Decoder:", error?.message || error);
    return res.status(500).json({ error: "Failed to evaluate the Affective Decoder." });
  }
});

// Layer 19 — Neural decoder integration. Runs an authorized decoded-text
// envelope through the full deterministic stack and surfaces the decoder's
// confidence as an uncertainty label. Analyzes decoded text only — no raw
// signals, no model keys. A real external decoder plugs in via NEURAL_DECODER_URL.
function analyzeNeuralEnvelope(envelope: any) {
  const content = envelope.decodedText;
  const baseResult = (analyzeContentLocally as any)({ content, contentType: "text", forceFallback: true });
  const result = (runLayerRouter as any)({
    content,
    contentType: "text",
    baseResult,
    providerTrace: [
      { stage: "L19 Neural Input Gateway", status: "completed", note: `Decoded transcript via ${envelope.provenance?.decoder || "decoder"} (${Math.round((envelope.confidence || 0) * 100)}% confidence).` },
    ],
    engineStatus: getEngineStatusSnapshot(process.env),
  });
  return { neuralInput: envelope, uncertainty: (deriveDecodeUncertainty as any)(envelope), result };
}

app.get("/api/neural/capabilities", (_req, res) => {
  return res.json((getNeuralGatewayCapabilities as any)(process.env));
});

app.post("/api/neural/analyze", (req, res) => {
  let envelope: any;
  try {
    envelope = (createReplayNeuralInput as any)(req.body || {});
  } catch (error: any) {
    return res.status(400).json({ error: error?.message || "Could not import the decoded transcript." });
  }
  try {
    return res.json(analyzeNeuralEnvelope(envelope));
  } catch (error: any) {
    console.error("Error analyzing decoded transcript:", error?.message || error);
    return res.status(500).json({ error: "Failed to analyze the decoded transcript." });
  }
});

app.post("/api/neural/decode", limit("neural"), async (req, res) => {
  const decoderUrl = process.env.NEURAL_DECODER_URL;
  if (!decoderUrl) {
    return res.status(501).json({ error: "No external neural decoder configured (set NEURAL_DECODER_URL).", status: "not_configured" });
  }
  try {
    const request = req.body || {};
    const upstream = await fetch(decoderUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.NEURAL_DECODER_KEY ? { Authorization: `Bearer ${process.env.NEURAL_DECODER_KEY}` } : {}),
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      return res.status(502).json({ error: `Neural decoder returned ${upstream.status}.` });
    }
    const decoded = await upstream.json();
    const envelope = (normalizeRemoteDecoderResponse as any)(decoded, request);
    return res.json(analyzeNeuralEnvelope(envelope));
  } catch (error: any) {
    console.error("Error calling neural decoder:", error?.message || error);
    return res.status(502).json({ error: error?.message || "Neural decoder request failed." });
  }
});

// Named soliton presets and their fields — lets agents/UI preview archetypes
// (high-pressure / trustful / mixed / baseline) without a content scan. Offline.
app.get("/api/soliton/presets", (_req, res) => {
  try {
    const presets = Object.keys(SOLITON_PRESETS).map((name) => (computeSolitonPreset as any)(name));
    return res.json({ presets });
  } catch (error: any) {
    console.error("Error building soliton presets:", error?.message || error);
    return res.status(500).json({ error: "Failed to build soliton presets." });
  }
});

// Deterministic sensitivity sweep of one driver axis (e.g. pressure) so the
// coherence/binding response curve can be charted without a full scan. Offline.
app.post("/api/soliton/explore", (req, res) => {
  try {
    const { axis, steps, base, contentType } = req.body || {};
    return res.json((exploreSolitonField as any)({ axis, steps, base, contentType }));
  } catch (error: any) {
    console.error("Error exploring soliton field:", error?.message || error);
    return res.status(500).json({ error: "Failed to explore the 39 Hz soliton field." });
  }
});

// Limited per IP *and* per email address: without the second key one mailbox
// could be bombed from many addresses, which is the abuse that gets a sending
// domain flagged. Supabase is unset today, so this endpoint returns 501 — the
// cap goes in now, while it is still theoretical.
app.post("/api/auth/magic-link", limit("magicLink", (req) => String(req.body?.email || "").toLowerCase()), async (req, res) => {
  const { email } = req.body || {};
  if (!email || !String(email).includes("@")) {
    return res.status(400).json({ error: "A valid email is required." });
  }
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) {
    return res.status(501).json({ error: "Supabase Auth is not configured.", status: "not_configured" });
  }
  try {
    const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: process.env.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${process.env.SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({
        email,
        create_user: true,
        options: { email_redirect_to: `${APP_URL}/app/` },
      }),
    });
    if (!response.ok) {
      return res.status(response.status).json(await response.json().catch(() => ({ error: "Supabase sign-in failed." })));
    }
    return res.json({ ok: true, status: "magic_link_sent" });
  } catch (error: any) {
    return res.status(502).json({ error: error?.message || "Supabase sign-in failed." });
  }
});

// ----------------------------------------------------
// ANALYTICS SINK
// ----------------------------------------------------
//
// track() forwards to VITE_ANALYTICS_URL, which was unset, so every call site
// fed a function that sent nothing anywhere. Pointing it here fixed delivery
// but not retention: the handler logged one JSON line per event to stdout and
// returned. Railway retains those lines, but nothing aggregates them, so no
// question about which features people actually use could be answered — and a
// hundred catalogued layers were built without ever being able to ask.
//
// Events now land in Postgres. The log line remains as the fallback when no
// DATABASE_URL is configured, which is the default locally.
//
// psql is shelled out to rather than adding a driver, matching how the mission
// marketplace already talks to the same database.
//
// Validation lives in src/lib/eventSink.js and is re-applied here rather than
// trusted from the client, because this endpoint is public — see that file.
// 204 regardless of whether the event was kept: a rejected event is not the
// visitor's problem, and sendBeacon ignores the body anyway.
const EVENT_PSQL_TIMEOUT_MS = 8_000;

function runEventSql(sql: string, variables: Record<string, string> = {}): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return Promise.reject(new Error("DATABASE_URL is not configured"));
  const args = ["--no-psqlrc", "--set=ON_ERROR_STOP=1"];
  for (const [key, value] of Object.entries(variables)) args.push("-v", `${key}=${value}`);
  args.push("-Atq", databaseUrl);

  return new Promise((resolve, reject) => {
    const child = spawn("psql", args, { stdio: ["pipe", "ignore", "pipe"], timeout: EVENT_PSQL_TIMEOUT_MS });
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    child.on("error", finish);
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8").slice(0, 2000); });
    child.on("close", (code) => finish(code === 0 ? null : new Error(stderr.trim().slice(0, 300) || `psql exited ${code}`)));
    child.stdin.on("error", (error: any) => { if (error?.code !== "EPIPE") finish(error); });
    child.stdin.end(`${sql}\n`);
  });
}

// Read once at boot: this decides whether events are buffered for the database
// or logged, and flipping it mid-process would strand a partly-filled buffer.
const EVENTS_CONFIGURED = Boolean(process.env.DATABASE_URL);

const eventStore = createEventStore({
  execute: runEventSql,
  // One warning line per failed batch, not per event, so an outage does not
  // bury the log it is trying to report.
  onError: (error: any) => console.warn(`[Warn] Event batch not stored: ${error?.message || error}`),
});

// A timer rather than a per-request flush: a beacon must return immediately,
// and batching is the whole point. unref() keeps it from holding the process
// open during a shutdown.
const eventTimer = EVENTS_CONFIGURED ? setInterval(() => { void eventStore.flush(); }, 5_000) : null;
eventTimer?.unref?.();

if (EVENTS_CONFIGURED) {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      // Railway restarts containers routinely. Without this the last few
      // seconds of events are lost on every deploy.
      void Promise.allSettled([eventStore.flush({ force: true }), worldGrace.close()]).finally(() => process.exit(0));
    });
  }
}

app.post("/api/events", limit("events"), (req, res) => {
  const record = normalizeEvent(req.body, { path: req.path });
  if (record) {
    if (EVENTS_CONFIGURED) {
      eventStore.record(record);
      // Fire-and-forget: the beacon gets its 204 either way. An analytics write
      // must never be able to fail the page it is measuring.
      void eventStore.flush();
    } else {
      // No destination configured — the log line is the only visibility, and is
      // what local development sees. Buffering here instead would retry a write
      // that cannot succeed and warn once per tick forever.
      console.log(formatEventLine(record));
    }
  }
  return res.status(204).end();
});

// Operational counter, not a dashboard: says whether events are reaching the
// database at all, which is the first thing to check when a funnel looks empty.
app.get("/api/events/status", (_req, res) => {
  res.json({ configured: EVENTS_CONFIGURED, ...eventStore.stats() });
});

// ----------------------------------------------------
// LEAD CAPTURE
// ----------------------------------------------------
//
// The only conversion mechanism this product had was a bare
// `mailto:hello@brainsnn.com`, which does nothing visible for anyone on mobile
// or webmail — so an unknown share of people who wanted to buy simply bounced.
//
// The hard rule here, and the reason this endpoint exists at all: it must never
// report success for a lead that was not delivered. The pricing page used to
// tell people "You're on the Pro list" while storing nothing anywhere, and that
// is the exact failure this replaces. When no destination is configured it
// returns 501 like every other unconfigured integration in this file, and the
// UI is required to show the mailto fallback rather than a confirmation.
const LEAD_SEGMENTS = new Set([
  "schools", "publishers", "brands", "research", "self-serve", "other",
]);

/** Trim, cap and drop anything empty so one long paste cannot fill the log. */
function leadField(value: unknown, max = 2000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

app.post("/api/leads", async (req, res) => {
  const body = req.body || {};
  const email = leadField(body.email, 320);
  if (!email || !email.includes("@")) {
    return res.status(400).json({ error: "A valid email is required." });
  }

  const segment = LEAD_SEGMENTS.has(body.segment) ? body.segment : "other";
  const lead = {
    email,
    segment,
    name: leadField(body.name, 200),
    audience: leadField(body.audience),
    concept: leadField(body.concept),
    outcome: leadField(body.outcome),
    timeline: leadField(body.timeline, 200),
    receivedAt: new Date().toISOString(),
  };

  const webhook = process.env.LEADS_WEBHOOK_URL;
  if (!webhook) {
    // No destination: say so plainly rather than swallowing the lead.
    return res.status(501).json({
      error: "Lead capture is not configured.",
      status: "not_configured",
      fallbackEmail: LEADS_FALLBACK_EMAIL,
    });
  }

  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.LEADS_WEBHOOK_TOKEN
          ? { Authorization: `Bearer ${process.env.LEADS_WEBHOOK_TOKEN}` }
          : {}),
      },
      body: JSON.stringify(lead),
    });
    if (!response.ok) {
      // Upstream rejected it, so it is not captured. Do not claim otherwise.
      return res.status(502).json({
        error: "Lead could not be delivered.",
        status: "delivery_failed",
        fallbackEmail: LEADS_FALLBACK_EMAIL,
      });
    }
    return res.json({ ok: true, status: "received" });
  } catch (error: any) {
    return res.status(502).json({
      error: error?.message || "Lead could not be delivered.",
      status: "delivery_failed",
      fallbackEmail: LEADS_FALLBACK_EMAIL,
    });
  }
});

app.post("/api/billing/checkout", async (req, res) => {
  const { plan = "basic", email } = req.body || {};
  const priceId = plan === "pro" ? process.env.STRIPE_PRICE_PRO : process.env.STRIPE_PRICE_BASIC;
  if (!process.env.STRIPE_SECRET_KEY || !priceId) {
    return res.status(501).json({ error: "Stripe Checkout is not configured.", status: "not_configured" });
  }
  try {
    const params = new URLSearchParams();
    params.set("mode", "subscription");
    params.set("success_url", `${APP_URL}/app/?checkout=success&plan=${encodeURIComponent(plan)}`);
    params.set("cancel_url", `${APP_URL}/app/?checkout=cancelled`);
    params.set("line_items[0][price]", priceId);
    params.set("line_items[0][quantity]", "1");
    params.set("allow_promotion_codes", "true");
    if (email) params.set("customer_email", String(email));
    params.set("metadata[product]", "brainsnn");
    params.set("metadata[plan]", String(plan));
    const response = await fetch(`${STRIPE_API_BASE}/checkout/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    });
    const body = await response.json();
    if (!response.ok) return res.status(response.status).json(body);
    return res.json({ url: body.url, id: body.id });
  } catch (error: any) {
    return res.status(502).json({ error: error?.message || "Stripe Checkout failed." });
  }
});

app.post("/api/billing/portal", async (req, res) => {
  const { customerId } = req.body || {};
  if (!process.env.STRIPE_SECRET_KEY) {
    return res.status(501).json({ error: "Stripe customer portal is not configured.", status: "not_configured" });
  }
  if (!customerId) return res.status(400).json({ error: "customerId is required." });
  try {
    const params = new URLSearchParams();
    params.set("customer", String(customerId));
    params.set("return_url", `${APP_URL}/app/`);
    const response = await fetch(`${STRIPE_API_BASE}/billing_portal/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    });
    const body = await response.json();
    if (!response.ok) return res.status(response.status).json(body);
    return res.json({ url: body.url, id: body.id });
  } catch (error: any) {
    return res.status(502).json({ error: error?.message || "Stripe portal failed." });
  }
});

app.post("/api/analyze", limit("analyze"), async (req, res) => {
  const { content, type, contentType } = req.body || {};
  const inputType = type || contentType || "text";

  if (typeof content !== 'string' || !content.trim()) {
    return res.status(400).json({ error: "Content must be a non-empty string." });
  }
  if (typeof inputType !== 'string' || inputType.length > 80) {
    return res.status(400).json({ error: "Content type must be a string of at most 80 characters." });
  }

  // The dedicated GPU is the first provider when opted in. Outage, saturation,
  // timeout and invalid output all fall back locally within one bounded call.
  // Keep /api/engine/compare deterministic and independent of remote providers.
  if (gpuInference.enabled) {
    return res.json(await analyzeContentWithGpu({
      client: gpuInference, content, contentType: inputType,
      engineStatus: getEngineStatusSnapshot(process.env),
    }));
  }

  const now = Date.now();
  // If we had a quota error within the last 5 minutes, go straight to fallback simulation to avoid log warning storms
  if (isGeminiQuotaLimited && (now - lastQuotaCheckTime < 5 * 60 * 1000)) {
    console.log("[Quota Memory Status] Gemini is currently flagged as quota-limited of the free tier. Bypassing slow retries to run local SNN simulation instantly.");
    const localResult = runLocalSimulation(content, inputType);
    return res.json(localResult);
  }

  // If Gemini is not set up, go straight to fallback simulation
  if (!ai) {
    console.log("No Gemini API connection. Executing SNN local simulation...");
    const localResult = runLocalSimulation(content, inputType);
    return res.json(localResult);
  }

  try {
    const prompt = `
      You are BrainSNN's content decision engine. Estimate how the content may affect attention, trust, manipulation risk, and brand safety. Do not claim literal human brain measurement.

      Analyze this content and map it to a complex Spiking Neural Network simulation result:
      ---
      Content Type: ${inputType}
      Content Body: "${content}"
      ---

      Analyze and return a JSON object aligning with this schema exactly. Make sure values range from 0 to 100 where requested:
      {
        "title": "A short, punchy content classification title for this analysis",
        "fear": 0-100 score indicating panic, FOMO, risk warnings, or safety concerns,
        "anger": 0-100 score indicating aggression, indignation, or high emotional charge,
        "urgency": 0-100 score indicating scarcity, direct commands, immediacy,
        "trust": 0-100 score indicating factual tone, transparency, credibility,
        "excitement": 0-100 score indicating narrative energy, sensory burst, entertainment value,
        "empathy": 0-100 score indicating warm tone, connection, community focus,
        "firingRate": 20-120 range (representing simulated SNN mean firing rate in Hz),
        "plasticity": 10-100 range (representing simulated neuromodulation adaptability),
        "attentionCurve": An array of EXACTLY 10 integer numbers (0 to 100) representing audience interest over time ticks 0 to 9,
        "riskRating": Must be one of "Low", "Medium", "High", "Critical",
        "riskDescription": A precise explanation of any brand-safety risks or manipulation mechanisms,
        "viralScore": 0-100 predicting virality based on emotional multipliers (high excitement, urgency, and outrage fuel virality),
        "gaugeGapScore": A score (-50 to +50) indicating the deviation of this message's tone from an objective, fair, baseline tone,
        "summary": "A 2-3 sentence overview describing the emotional waveform, primary triggers, and underlying psychological effect.",
        "insights": [
          "An array of 3 unique, plain-English content and audience-response insights concerning this piece of content."
        ],
        "recommendations": [
          "An array of 3 distinct, actionable editing or brand safety optimization recommendations."
        ],
        "payloadType": "Pick one of: 'Sensory Burst', 'Fear Cascade', 'Emotional Salience', 'Organic Baseline', 'Outrage Vortex', 'Sustained Baseline'",
        "confidence": 0-100 rating indicating model certainty
      }

      CRITICAL: You MUST write ONLY valid parsable JSON. Do not write any markdown codeblock wraps like \`\`\`json. Return only raw json.
    `;

    const modelsToTry = ["gemini-3.5-flash", "gemini-3.1-flash-lite"];
    let response = null;
    let selectedModel = "";
    let lastError = null;

    for (const model of modelsToTry) {
      try {
        console.log(`Submitting content to Gemini API (${model})...`);
        response = await callGeminiWithRetry(ai, {
          model: model,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            temperature: 1.0,
            systemInstruction: "You are the cognitive backend of BrainSNN.com, decoding affective content triggers utilizing SNN wave architecture."
          }
        });
        selectedModel = model;
        console.log(`Successfully completed analysis using model: ${model}`);
        // Reset quota state
        isGeminiQuotaLimited = false;
        break;
      } catch (err: any) {
        lastError = err;
        const errMsg = err?.message || String(err);

        // The hourly spend ceiling is not a model problem, so trying the second
        // model would just be a second refusal. Serve the local engine instead —
        // which is already what runs when no key is set, so this is the
        // well-travelled path rather than an error nobody has seen.
        if (err instanceof GeminiCeilingReached) {
          console.warn("[Warn] Gemini hourly ceiling reached. Serving the local SNN engine.");
          const localResult = runLocalSimulation(content, inputType);
          return res.json(localResult);
        }

        // Check for quota
        const isQuota = errMsg.toLowerCase().includes("quota") ||
                        errMsg.toLowerCase().includes("exhausted") ||
                        errMsg.toLowerCase().includes("limit") ||
                        errMsg.toLowerCase().includes("billing") ||
                        err?.status === "RESOURCE_EXHAUSTED";

        if (isQuota) {
          isGeminiQuotaLimited = true;
          lastQuotaCheckTime = Date.now();
          console.warn(`[Warn] Quota-limit hit for model ${model}. Flagging Gemini as quota-limited.`);
          // Both models bill the same exhausted project, so the fallback model
          // would only add a second charge for the same refusal.
          break;
        }
        console.warn(`[Warn] Attempt with model ${model} failed:`, errMsg);
      }
    }

    if (!response) {
      throw lastError || new Error("All cascade models failed.");
    }

    let textOutput = response.text?.trim() || "";
    if (textOutput.startsWith("```")) {
      textOutput = textOutput.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
    }
    const parsedData = JSON.parse(textOutput);

    // Map JSON parameters safely to full AnalysisResult format
    const outputResult = {
      id: "sc_" + Math.random().toString(36).substring(2, 11),
      timestamp: new Date().toISOString(),
      title: parsedData.title || "Affective Analysis Decoded",
      rawContent: content,
      contentType: inputType,
      metrics: {
        fear: Number(parsedData.fear) || 15,
        anger: Number(parsedData.anger) || 10,
        urgency: Number(parsedData.urgency) || 20,
        trust: Number(parsedData.trust) || 50,
        excitement: Number(parsedData.excitement) || 40,
        empathy: Number(parsedData.empathy) || 30,
        firingRate: Number(parsedData.firingRate) || 60,
        plasticity: Number(parsedData.plasticity) || 55
      },
      attentionCurve: (parsedData.attentionCurve || [30, 45, 50, 60, 55, 45, 52, 70, 65, 60]).map((lvl: number, idx: number) => ({
        second: idx * 3,
        level: lvl
      })),
      riskRating: parsedData.riskRating || "Low",
      riskDescription: parsedData.riskDescription || "No brand safety risks detected.",
      viralScore: Number(parsedData.viralScore) || 50,
      gaugeGapScore: Number(parsedData.gaugeGapScore) || 0,
      summary: parsedData.summary || "Content analyzed successfully with SNN cognitive filters.",
      insights: parsedData.insights || ["No specific insights generated."],
      recommendations: parsedData.recommendations || ["Consider regular engagement with audiences."],
      payloadType: parsedData.payloadType || "Organic Baseline",
      confidence: Number(parsedData.confidence) || 90,
      crumbModelStats: {
        wavesDamping: 0.12,
        wavesFrequency: 5.2,
        attentionComplexity: "O(N log N) wave-equation core",
        perplexityDelta: -16.8
      },
      isFallback: false
    };

    return res.json((runLayerRouter as any)({
      content,
      contentType: inputType,
      baseResult: outputResult,
      providerTrace: [
        { stage: "Gemini Deep Analysis", status: "completed", provider: selectedModel, note: "Primary model returned the base AnalysisResult payload." }
      ],
      engineStatus: getEngineStatusSnapshot(process.env),
    }));

  } catch (error: any) {
    const errorMsg = error?.message || String(error);
    console.log("[Info] Gemini API returned temporary rate limit/congestion. Swapped seamlessly to local SNN physical emulator fallback.", errorMsg);
    const localResult = runLocalSimulation(content, inputType);
    return res.json(localResult);
  }
});

// Body-parser failures happen before a route handler runs. Return the same
// bounded, machine-readable error shape as the V1 handlers instead of
// Express's default HTML page (which may include implementation detail).
app.use((error: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!req.originalUrl.startsWith("/api/")) return next(error);
  if (error?.type === "entity.too.large" || error?.status === 413) {
    return res.status(413).json({
      schemaVersion: "brainsnn.error.v1",
      error: "payload_too_large",
      message: "The request exceeds the bounded input size for this endpoint.",
    });
  }
  if (error instanceof SyntaxError || error?.type === "entity.parse.failed") {
    return res.status(400).json({
      schemaVersion: "brainsnn.error.v1",
      error: "invalid_json",
      message: "The request body must be valid JSON.",
    });
  }
  return next(error);
});


// ----------------------------------------------------
// VITE DEV SERVER / STATIC FILE SERVING MIDDLEWARE
// ----------------------------------------------------

// Keep the app importable for real HTTP integration tests. Production and the
// normal dev command still start automatically; tests opt out with the single
// explicit environment flag below and listen on an ephemeral port themselves.
export async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    // Dynamically load Vite to avoid loading client-side dependencies in production bundle
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    
    // Vite's SPA fallback would serve the React homepage for /connect/ and /connect/replay/.
    app.use(connectPageRoutes(path.join(process.cwd(), 'public')));
    app.get(['/sdk', '/sdk/'], (req, res) => {
      const [pathname, search = ''] = req.originalUrl.split('?');
      if (pathname !== '/sdk/') return res.redirect(301, `/sdk/${search ? `?${search}` : ''}`);
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(process.cwd(), 'public', 'sdk', 'index.html'));
    });
    // Bind Vite's middleware
    app.use(vite.middlewares);
    console.log("Mounted Vite development middleware");
  } else {
    const distPath = path.join(process.cwd(), "dist");
    // `index: false` matters more than it looks. By default express.static
    // answers "/" with dist/index.html straight off disk, so the homepage — the
    // most-linked URL on the site — was the one route that never reached
    // applyRouteMeta below. It looked correct only because the baked-in tags in
    // index.html happen to be the homepage's own. Anything the server computes
    // per route, including the content a crawler reads, was silently skipped
    // there. Letting "/" fall through to the catch-all fixes that.
    // public/lab now contains a standalone sub-lab. Preserve the existing /lab
    // SPA URL instead of express.static redirecting it just because a directory exists.
    app.get(['/lab', '/lab/'], (req, res) => {
      const [pathname, search = ''] = req.originalUrl.split('?');
      const html = readFileSync(path.join(distPath, 'index.html'), 'utf8');
      res.type('html').send(applyRouteMeta(html, pathname, search, APP_URL.replace(/\/$/, '')));
    });
    // BrainSNN Walk is a standalone installable page. Its modules load by
    // relative URL, so /walk must become /walk/ before the page is served.
    app.get(['/walk', '/walk/'], (req, res) => {
      const [pathname, search = ''] = req.originalUrl.split('?');
      if (!pathname.endsWith('/')) return res.redirect(301, `/walk/${search ? `?${search}` : ''}`);
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'walk', 'index.html'));
    });
    // The developer platform is a standalone page too; its modules also load by relative URL.
    app.get(['/platform', '/platform/'], (req, res) => {
      const [pathname, search = ''] = req.originalUrl.split('?');
      if (!pathname.endsWith('/')) return res.redirect(301, `/platform/${search ? `?${search}` : ''}`);
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'platform', 'index.html'));
    });
    // Security and trust: a standalone page with relative assets (docs/enterprise-readiness.md).
    app.get(['/trust', '/trust/', '/security', '/security/'], (req, res) => {
      const [pathname, search = ''] = req.originalUrl.split('?');
      if (pathname !== '/trust/') return res.redirect(301, `/trust/${search ? `?${search}` : ''}`);
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'trust', 'index.html'));
    });
    // Status: checks public health endpoints from the visitor's browser.
    app.get(['/status', '/status/'], (req, res) => {
      const [pathname, search = ''] = req.originalUrl.split('?');
      if (pathname !== '/status/') return res.redirect(301, `/status/${search ? `?${search}` : ''}`);
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'status', 'index.html'));
    });
    // BrainSNN SDK docs and commercial/pro page.
    app.get(['/sdk', '/sdk/'], (req, res) => {
      const [pathname, search = ''] = req.originalUrl.split('?');
      if (pathname !== '/sdk/') return res.redirect(301, `/sdk/${search ? `?${search}` : ''}`);
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'sdk', 'index.html'));
    });
    // For companies: the one page for the API, the pilot, the sandbox, security and status (docs/robot-game.md).
    app.get(['/companies', '/companies/', '/business', '/business/'], (req, res) => {
      const [pathname, search = ''] = req.originalUrl.split('?');
      if (pathname !== '/companies/') return res.redirect(301, `/companies/${search ? `?${search}` : ''}`);
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'companies', 'index.html'));
    });
    // The robot game lives in the World shell (public/world/game.html); /game is the short link people share.
    app.get(['/game', '/game/'], (req, res) => {
      const search = req.originalUrl.split('?')[1];
      res.redirect(302, `/world/game.html${search ? `?${search}` : ''}`);
    });
    // XIO Connect pages are folders too: every one under public/connect/ (src/server/connectStatic.js).
    app.use(connectPageRoutes(distPath));
    app.use(express.static(distPath, { index: false, setHeaders: setStaticCacheHeaders }));

    // Every route used to be served the identical index.html, so a shared
    // /lab?grid=... link, a challenge link and the homepage all previewed as
    // the same generic card. Social scrapers do not run JavaScript, so the
    // client cannot fix this — the tags have to be right in the HTML we send.
    const indexHtml = readFileSync(path.join(distPath, "index.html"), "utf8");
    // An API path nobody handled is a client error, not a page: answer JSON 404 rather
    // than the SPA's HTML with a 200, which callers would try to parse as data.
    app.all(["/api", "/api/*"], (req, res) => {
      res.status(404).json({ error: "Not found.", path: req.originalUrl.split("?")[0] });
    });
    app.get("*", (req, res) => {
      const [pathname, search = ""] = req.originalUrl.split("?");
      const origin = APP_URL.replace(/\/$/, "");
      // An address the app has no page for is a 404, not the homepage with a 200
      // (src/lib/pageStatus.js). The body is still the app, which shows its own
      // "not found" view with the way back.
      const status = pageStatus(pathname, search);
      res.status(status).type("html").send(applyRouteMeta(indexHtml, pathname, search, origin, { notFound: status === 404 }));
    });
    console.log(`Serving static distribution assets from ${distPath}`);
  }

  // Daily counts are deleted on time even when no assistant calls (/connect/privacy/).
  keepUsageTrimmed(placeConnectorStore);

  return app.listen(PORT, "0.0.0.0", () => {
    console.log(`BrainSNN Engine running on http://0.0.0.0:${PORT}`);
  });
}

if (process.env.BRAINSNN_SKIP_START !== "1") {
  startServer();
}
