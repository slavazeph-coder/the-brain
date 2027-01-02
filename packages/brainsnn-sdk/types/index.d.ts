// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions

export type FactStatus = 'observed' | 'estimated' | 'unknown';
export type MeasureMethod = 'laser' | 'tape' | 'phone-scan' | 'photo-estimate';
export type ApprovalStatus = 'approved' | 'pending' | 'declined';
export type EvidenceStatus = 'documented' | 'partial' | 'missing';
export type ReviewStatus = 'not-reviewed' | 'reviewed';
export type PacketKind = 'water-loss';
export type LossFactKey = 'reported' | 'source' | 'category' | 'class' | 'stopped';
export type AffectedPart = 'ceiling' | 'walls' | 'floor';

export interface ObservedFact<T = string> {
  value: T;
  status: 'observed';
  by?: string;
  at?: string;
  evidence?: string;
  method?: Exclude<MeasureMethod, 'photo-estimate'>;
  tolerance?: string;
}

export interface EstimatedFact<T = string> {
  value: T;
  status: 'estimated';
  basis: string;
  method?: MeasureMethod;
  tolerance?: string;
}

export interface UnknownFact {
  value: null;
  status: 'unknown';
  next: string;
}

export type Fact<T = string> = ObservedFact<T> | EstimatedFact<T> | UnknownFact;

export interface PacketRoom {
  id: string;
  unit: string;
  name: string;
  size: Fact<string>;
  materials: string[];
  affected: Record<AffectedPart, Fact<string>>;
}

export interface MoistureReading {
  id: string;
  roomId: string;
  spot: string;
  at: string;
  value: number;
  dryStandard: number;
  material: string;
  meter: string;
  scale: string;
  status: 'observed' | 'estimated';
  by?: string;
  evidence?: string;
  basis?: string;
}

export interface PacketEquipment {
  id: string;
  type: string;
  count: number;
  roomId: string;
  placed: string;
  removed: string | null;
  status: 'observed' | 'estimated';
  evidence?: string;
  basis?: string;
}

export interface PacketEvidenceItem {
  id: string;
  item: string;
  status: EvidenceStatus;
  have: string[];
  need?: string;
}

export interface PacketReview {
  status: ReviewStatus;
  by?: string;
  at?: string;
  note?: string;
}

export interface WaterLossPacket {
  schema: 'xio.packet.v0';
  kind: PacketKind;
  id: string;
  placeId: string;
  demo: boolean;
  disclaimer?: string;
  title: string;
  timezone: string;
  units: string[];
  loss: Record<LossFactKey, Fact<string>> & { shutoffId: string | null };
  rooms: PacketRoom[];
  readings: MoistureReading[];
  equipment: PacketEquipment[];
  timeline: Record<string, unknown>[];
  approvals: Record<string, unknown>[];
  evidence: PacketEvidenceItem[];
  review: PacketReview;
}

export interface CreatePacketOptions {
  id?: string;
  placeId?: string;
  title?: string;
  timezone?: string;
  units?: string[];
  demo?: boolean;
  disclaimer?: string;
  loss?: Partial<WaterLossPacket['loss']>;
  rooms?: PacketRoom[];
  readings?: MoistureReading[];
  equipment?: PacketEquipment[];
  timeline?: Record<string, unknown>[];
  approvals?: Record<string, unknown>[];
  evidence?: PacketEvidenceItem[];
  review?: Partial<PacketReview>;
}

export interface ValidationResult {
  valid: boolean;
  schema: 'xio.packet.v0';
  errors: string[];
}

export interface OpenItem {
  section: string;
  id: string;
  text: string;
  next?: string;
}

export interface MoistureReadingGap {
  section: 'readings';
  id: string;
  roomId: string;
  roomName: string;
  spot: string;
  from: string;
  to: string;
  hours: number;
  thresholdHours: number;
  text: string;
  next: string;
}

export interface DocumentationGapsResult {
  total: number;
  items: OpenItem[];
  moistureReadingGaps: MoistureReadingGap[];
  bySection: Record<string, OpenItem[]>;
}

export interface LooseInputs {
  jobTxt?: string;
  roomsCsv?: string;
  readingsCsv?: string;
  equipmentCsv?: string;
  job?: Record<string, unknown>;
  rooms?: Record<string, unknown>[];
  readings?: Record<string, unknown>[];
  equipment?: Record<string, unknown>[];
}

export interface IngestIssue {
  source: string;
  row?: number;
  message: string;
  sample?: string;
}

export interface IngestResult {
  packet: WaterLossPacket;
  validation: ValidationResult;
  gaps: DocumentationGapsResult;
  issues: IngestIssue[];
}

export interface ReportOptions {
  allowInvalid?: boolean;
  maxGapHours?: number;
  generatedAt?: string;
}

export interface ReportSummary {
  schema: 'xio.packet.v0';
  generatedAt: string;
  disclaimer: string;
  packetId: string;
  title: string;
  placeId: string;
  demo: boolean;
  units: string[];
  review: PacketReview;
  counts: { observed: number; estimated: number; unknown: number };
  openItemsTotal: number;
  moistureReadingGapsTotal: number;
  moistureReadingGaps: MoistureReadingGap[];
  openItems: OpenItem[];
}

export interface GeneratedReport {
  summary: ReportSummary;
  markdown: string;
  html: string;
}

export interface McpClientOptions {
  endpoint?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
  clientInfo?: { name: string; version: string };
}

export interface McpToolDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface McpToolCallResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent: Record<string, unknown> | null;
  isError: boolean;
  raw: Record<string, unknown>;
}

export const PACKET_SCHEMA: 'xio.packet.v0';
export const PLACE_SCHEMA: 'xio.place.v1';
export const PACKET_KINDS: readonly PacketKind[];
export const FACT_STATUSES: readonly FactStatus[];
export const MEASURE_METHODS: readonly MeasureMethod[];
export const APPROVAL_STATUSES: readonly ApprovalStatus[];
export const EVIDENCE_STATUSES: readonly EvidenceStatus[];
export const REVIEW_STATUSES: readonly ReviewStatus[];
export const LOSS_FACTS: readonly LossFactKey[];
export const LOSS_LABELS: Readonly<Record<LossFactKey, string>>;
export const AFFECTED_PARTS: readonly AffectedPart[];
export const PACKET_LIMITS: Readonly<Record<string, number>>;
export const DEFAULT_MCP_ENDPOINT: string;
export const MCP_PROTOCOL_VERSION: string;

export function blankPacket(opts?: { placeId?: string; id?: string }): WaterLossPacket;
export function createPacket(options?: CreatePacketOptions): WaterLossPacket;
export function validatePacket(packet: unknown, place?: unknown): string[];
export function validatePacketRecord(packet: unknown, place?: unknown): ValidationResult;
export function openItems(packet: WaterLossPacket): OpenItem[];
export function describePacket(packet: WaterLossPacket): {
  packet: { id: string; title: string; placeId: string; demo: boolean; units: string[] };
  review: PacketReview;
  counts: { observed: number; estimated: number; unknown: number };
  [key: string]: unknown;
};
export function findMoistureReadingGaps(packet: WaterLossPacket, options?: { maxGapHours?: number }): MoistureReadingGap[];
export function listDocumentationGaps(packet: WaterLossPacket, options?: { maxGapHours?: number }): DocumentationGapsResult;

export function parseCsv(text: string): Array<Record<string, string>>;
export function parseKeyValueText(text: string, issues?: IngestIssue[], source?: string): Record<string, string>;
export function ingestLooseInputs(inputs?: LooseInputs): IngestResult;
export function ingestDirectory(dirPath: string): IngestResult;

export function generateReport(packet: WaterLossPacket, options?: ReportOptions): GeneratedReport;

export class BrainSnnMcpError extends Error {
  status?: number;
  code?: number;
  data?: unknown;
  constructor(message: string, opts?: { status?: number; code?: number; data?: unknown });
}

export class BrainSnnMcpClient {
  endpoint: string;
  headers: Record<string, string>;
  timeoutMs: number;
  sessionId: string | null;
  constructor(options?: McpClientOptions);
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  notify(method: string, params?: Record<string, unknown>): Promise<null>;
  initialize(): Promise<Record<string, unknown>>;
  listTools(): Promise<McpToolDefinition[]>;
  callTool(name: string, args?: Record<string, unknown>): Promise<McpToolCallResult>;
  listResources(): Promise<Array<Record<string, unknown>>>;
  readResource(uri: string): Promise<Record<string, unknown>>;
  getPlace(): Promise<McpToolCallResult>;
  findShutoff(args: { utility: 'water' | 'gas' | 'electric'; unit?: string }): Promise<McpToolCallResult>;
  findAsset(args: { query: string; unit?: string }): Promise<McpToolCallResult>;
  getHistory(args?: { asset_id?: string; unit?: string; limit?: number }): Promise<McpToolCallResult>;
  searchPlace(args: { query: string }): Promise<McpToolCallResult>;
  getClaimPacket(args?: { packet_id?: string }): Promise<McpToolCallResult>;
  getPlaceContext(args?: { offset?: number }): Promise<McpToolCallResult>;
  prepareVisit(args: { asset_id: string }): Promise<McpToolCallResult>;
  compareVisits(args: { asset_id: string }): Promise<McpToolCallResult>;
}

export function createMcpClient(options?: McpClientOptions): BrainSnnMcpClient;

export class PlaceQueryError extends Error {}
export function validatePlace(place: unknown): string[];
export function describePlace(place: unknown): Record<string, unknown>;
export function findShutoffs(place: unknown, query?: { utility?: string; unit?: string }, opts?: { verifiedSteps?: boolean }): unknown;
export function findAssets(place: unknown, query?: { query?: string; unit?: string }): unknown;
export function getHistory(place: unknown, query?: { assetId?: string; unit?: string; limit?: number }): unknown;
export function searchPlace(place: unknown, query: string): unknown;
export function coverage(place: unknown): { observed: number; estimated: number; unknown: number };
