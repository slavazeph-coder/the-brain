// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions
import { createMcpClient, DEFAULT_MCP_ENDPOINT } from '../src/index.mjs';

const endpoint = process.env.BRAINSNN_MCP_URL || DEFAULT_MCP_ENDPOINT;
const client = createMcpClient({ endpoint });

console.log('Connecting to:', endpoint);
const init = await client.initialize();
console.log('Server:', init?.serverInfo?.name, init?.serverInfo?.version);

const tools = await client.listTools();
console.log(`Available tools (${tools.length}):`, tools.map((t) => t.name).join(', '));

const place = await client.getPlace();
console.log('Demo place:', place.structuredContent?.place?.name, '| demo:', place.structuredContent?.place?.demo);

const packet = await client.getClaimPacket();
console.log('Claim packet title:', packet.structuredContent?.packet?.title);
