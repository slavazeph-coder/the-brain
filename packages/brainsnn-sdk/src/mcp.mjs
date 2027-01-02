// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions

export const DEFAULT_MCP_ENDPOINT = 'https://www.brainsnn.com/mcp';
export const MCP_PROTOCOL_VERSION = '2025-03-26';

export class BrainSnnMcpError extends Error {
  constructor(message, { status, code, data } = {}) {
    super(message);
    this.name = 'BrainSnnMcpError';
    if (status !== undefined) this.status = status;
    if (code !== undefined) this.code = code;
    if (data !== undefined) this.data = data;
  }
}

function parseSseJson(text) {
  const messages = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    if (dataLines.length > 0) {
      messages.push(JSON.parse(dataLines.join('\n')));
    }
  }
  return messages;
}

/**
 * Lightweight MCP Streamable HTTP (JSON-RPC 2.0) client for the BrainSNN MCP endpoint.
 * Works with the public demo endpoint (https://www.brainsnn.com/mcp) and private
 * building connector links (https://www.brainsnn.com/mcp/p/<token>).
 */
export class BrainSnnMcpClient {
  constructor(options = {}) {
    this.endpoint = options.endpoint ?? DEFAULT_MCP_ENDPOINT;
    this.headers = { ...(options.headers ?? {}) };
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.clientInfo = options.clientInfo ?? { name: '@brainsnn/sdk', version: '0.1.0' };
    this.sessionId = null;
    this._nextId = 1;

    if (typeof this.fetchImpl !== 'function') {
      throw new BrainSnnMcpError('No fetch implementation available. Pass options.fetch or use Node 20+.');
    }
  }

  async request(method, params = {}) {
    const id = this._nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    return this._post(payload, { expectResponse: true, id });
  }

  async notify(method, params = {}) {
    const payload = { jsonrpc: '2.0', method, params };
    return this._post(payload, { expectResponse: false });
  }

  async _post(payload, { expectResponse, id }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...this.headers,
      };
      if (this.sessionId) headers['mcp-session-id'] = this.sessionId;

      const res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const returnedSession = res.headers?.get?.('mcp-session-id');
      if (returnedSession) this.sessionId = returnedSession;

      if (!expectResponse && (res.status === 202 || res.status === 204)) {
        return null;
      }

      const contentType = res.headers?.get?.('content-type') || '';
      const rawText = await res.text();

      if (!res.ok) {
        let errMessage = `MCP HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(rawText);
          if (parsed?.error?.message) errMessage = parsed.error.message;
        } catch {
          if (rawText) errMessage += `: ${rawText.slice(0, 200)}`;
        }
        throw new BrainSnnMcpError(errMessage, { status: res.status });
      }

      if (!expectResponse || !rawText.trim()) return null;

      let envelope;
      if (contentType.includes('text/event-stream')) {
        const msgs = parseSseJson(rawText);
        envelope = msgs.find((m) => m.id === id) ?? msgs[msgs.length - 1];
      } else {
        envelope = JSON.parse(rawText);
      }

      if (!envelope) {
        throw new BrainSnnMcpError('Empty MCP response envelope.');
      }
      if (envelope.error) {
        throw new BrainSnnMcpError(envelope.error.message || 'MCP JSON-RPC error', {
          code: envelope.error.code,
          data: envelope.error.data,
        });
      }
      return envelope.result;
    } catch (err) {
      if (err instanceof BrainSnnMcpError) throw err;
      if (err?.name === 'AbortError') {
        throw new BrainSnnMcpError(`MCP request timed out after ${this.timeoutMs}ms`);
      }
      throw new BrainSnnMcpError(err?.message || String(err));
    } finally {
      clearTimeout(timer);
    }
  }

  /** Perform the MCP initialize handshake. */
  async initialize() {
    const result = await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: this.clientInfo,
    });
    try {
      await this.notify('notifications/initialized', {});
    } catch {
      // Stateless endpoints may ignore or reject notifications; handshake still succeeded.
    }
    return result;
  }

  /** List available tools from the MCP endpoint. */
  async listTools() {
    const result = await this.request('tools/list', {});
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  /** Call a named MCP tool with arguments. */
  async callTool(name, args = {}) {
    if (!name || typeof name !== 'string') {
      throw new BrainSnnMcpError('Tool name must be a non-empty string.');
    }
    const result = await this.request('tools/call', { name, arguments: args });
    return {
      content: Array.isArray(result?.content) ? result.content : [],
      structuredContent: result?.structuredContent ?? null,
      isError: Boolean(result?.isError),
      raw: result,
    };
  }

  /** List resources exposed by the MCP endpoint. */
  async listResources() {
    const result = await this.request('resources/list', {});
    return Array.isArray(result?.resources) ? result.resources : [];
  }

  /** Read a resource by URI from the MCP endpoint. */
  async readResource(uri) {
    return this.request('resources/read', { uri });
  }

  // Convenience helpers for standard BrainSNN XIO Connect tools
  getPlace() { return this.callTool('get_place', {}); }
  findShutoff(args) { return this.callTool('find_shutoff', args); }
  findAsset(args) { return this.callTool('find_asset', args); }
  getHistory(args = {}) { return this.callTool('get_history', args); }
  searchPlace(args) { return this.callTool('search_place', args); }
  getClaimPacket(args = {}) { return this.callTool('get_claim_packet', args); }
  getPlaceContext(args = {}) { return this.callTool('get_place_context', args); }
  prepareVisit(args) { return this.callTool('prepare_visit', args); }
  compareVisits(args) { return this.callTool('compare_visits', args); }
}

export function createMcpClient(options = {}) {
  return new BrainSnnMcpClient(options);
}
