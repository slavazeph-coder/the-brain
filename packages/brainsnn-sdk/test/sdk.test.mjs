// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PACKET_SCHEMA,
  createPacket,
  validatePacketRecord,
  listDocumentationGaps,
  findMoistureReadingGaps,
  ingestLooseInputs,
  generateReport,
  createMcpClient,
  BrainSnnMcpError,
} from '../src/index.mjs';
import { ingestDirectory } from '../src/node.mjs';
import { openItems } from '../engine/packet-record.mjs';

describe('xio.packet.v0 packet creation and validation', () => {
  it('creates a valid blank packet with unknown defaults', () => {
    const packet = createPacket({ id: 'loss-1', placeId: 'bldg-1', title: 'Basement leak', units: ['1A'] });
    assert.equal(packet.schema, PACKET_SCHEMA);
    assert.equal(packet.id, 'loss-1');
    assert.equal(packet.loss.source.status, 'unknown');
    const res = validatePacketRecord(packet);
    assert.equal(res.valid, true, `Unexpected errors: ${res.errors.join(', ')}`);
  });

  it('rejects a photo-estimate marked as observed', () => {
    const packet = createPacket({
      id: 'loss-2',
      placeId: 'bldg-1',
      units: ['1A'],
      rooms: [
        {
          id: 'rm-1',
          unit: '1A',
          name: 'Hallway',
          size: { value: '32 sq ft', status: 'observed', method: 'photo-estimate', by: 'Tech', at: '2027-01-01', evidence: 'p1.jpg' },
          materials: ['drywall'],
          affected: {
            ceiling: { value: null, status: 'unknown', next: 'Inspect ceiling.' },
            walls: { value: null, status: 'unknown', next: 'Inspect walls.' },
            floor: { value: null, status: 'unknown', next: 'Inspect floor.' },
          },
        },
      ],
    });
    const res = validatePacketRecord(packet);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => /photo-estimate|estimated/i.test(e)));
  });
});

describe('documentation gaps and 48h moisture-reading gap detection', () => {
  it('flags gaps over 48 hours at the same spot and ignores gaps <= 48 hours', () => {
    const packet = createPacket({
      id: 'loss-gap',
      placeId: 'bldg-1',
      units: ['2B'],
      rooms: [
        {
          id: 'kitchen',
          unit: '2B',
          name: 'Kitchen',
          size: { value: '120 sq ft', status: 'estimated', by: 'Tech A', at: '2027-01-01', basis: 'Rough tape check' },
          materials: ['drywall'],
          affected: {
            ceiling: { value: null, status: 'unknown', next: 'Check ceiling.' },
            walls: { value: null, status: 'unknown', next: 'Check walls.' },
            floor: { value: null, status: 'unknown', next: 'Check floor.' },
          },
        },
      ],
      readings: [
        { id: 'r1', roomId: 'kitchen', spot: 'North wall', at: '2027-01-01T08:00', by: 'Tech A', value: 26, dryStandard: 12, material: 'drywall', meter: 'Protimeter', scale: '%', status: 'estimated', basis: 'CSV' },
        { id: 'r2', roomId: 'kitchen', spot: 'North wall', at: '2027-01-03T08:00', by: 'Tech A', value: 20, dryStandard: 12, material: 'drywall', meter: 'Protimeter', scale: '%', status: 'estimated', basis: 'CSV' },
        { id: 'r3', roomId: 'kitchen', spot: 'North wall', at: '2027-01-06T12:00', by: 'Tech A', value: 14, dryStandard: 12, material: 'drywall', meter: 'Protimeter', scale: '%', status: 'estimated', basis: 'CSV' },
      ],
    });

    const validation = validatePacketRecord(packet);
    assert.equal(validation.valid, true, validation.errors.join('; '));

    const gaps48 = listDocumentationGaps(packet);
    assert.equal(gaps48.moistureReadingGaps.length, 1);
    assert.equal(gaps48.moistureReadingGaps[0].hours, 76);
    assert.ok(gaps48.items.some((i) => i.id === 'r3.gap'));

    const gaps24 = findMoistureReadingGaps(packet, { maxGapHours: 24 });
    assert.equal(gaps24.length, 2);
  });
  it('flags a 48h20m gap using exact elapsed time with maxGapHours 48', () => {
    const packetFor = (end) => createPacket({
      id: 'loss-exact-gap',
      placeId: 'bldg-1',
      title: 'Basement leak',
      units: ['1A'],
      rooms: [{ id: 'kitchen', unit: '1A', name: 'Kitchen' }],
      readings: [
        { id: 'r1', roomId: 'kitchen', spot: 'North wall', at: '2027-01-01T08:00Z', value: 26 },
        { id: 'r2', roomId: 'kitchen', spot: 'North wall', at: end, value: 24 },
      ],
    });

    const over = packetFor('2027-01-03T08:20Z');
    const gaps = findMoistureReadingGaps(over, { maxGapHours: 48 });
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].id, 'r2.gap');
    assert.equal(gaps[0].from, '2027-01-01T08:00Z');
    assert.equal(gaps[0].to, '2027-01-03T08:20Z');
    assert.equal(gaps[0].thresholdHours, 48);
    assert.equal(findMoistureReadingGaps(over).length, 1);

    const listed = listDocumentationGaps(over, { maxGapHours: 48 });
    assert.equal(listed.moistureReadingGaps.length, 1);
    assert.equal(listed.items.filter((item) => item.id === 'r2.gap').length, 1);
    assert.equal(openItems(over).filter((item) => item.id === 'r2.gap').length, 1);
    assert.equal(listDocumentationGaps(over, { maxGapHours: 47 }).moistureReadingGaps.length, 1);

    for (const end of ['2027-01-03T08:00Z', '2027-01-03T07:59Z']) {
      const within = packetFor(end);
      assert.equal(findMoistureReadingGaps(within, { maxGapHours: 48 }).length, 0);
      assert.equal(openItems(within).filter((item) => item.id === 'r2.gap').length, 0);
    }
  });

});

describe('loose-input ingestion and directory intake', () => {
  it('ingests job.txt and CSVs while preserving provenance and reporting issues', () => {
    const out = ingestLooseInputs({
      jobTxt: [
        'id: job-99',
        'title: Condo 3C laundry overflow',
        'placeId: tower-east',
        'units: 3C',
        'bad line without colon',
        'source: Washer drain hose popped off',
        'source_status: observed',
        'source_by: Maya',
        'source_at: 2027-01-01',
        'source_evidence: img-01.jpg',
      ].join('\n'),
      roomsCsv: 'id,unit,name,size,size_method,materials\nlaundry,3C,Laundry,45 sq ft,photo-estimate,tile;drywall',
      readingsCsv: [
        'roomId,spot,at,value,dryStandard,material,meter,scale,status,by,evidence',
        'laundry,East wall,2027-01-01T10:00Z,30,12,drywall,Delmhorst,%,observed,Maya,r1.jpg',
        'laundry,East wall,2027-01-04T12:00Z,18,12,drywall,Delmhorst,%,observed,Maya,r2.jpg',
        'laundry,Bad row,2027-01-04T12:00Z,notanumber,12,drywall,Delmhorst,%,observed,Maya,r3.jpg',
      ].join('\n'),
      equipmentCsv: 'type,count,roomId,placed,removed,status,evidence\nDehumidifier,1,laundry,2027-01-01T11:00Z,,observed,eq1.jpg',
    });

    assert.equal(out.validation.valid, true, out.validation.errors.join('; '));
    assert.equal(out.packet.loss.source.status, 'observed');
    assert.equal(out.packet.loss.category.status, 'unknown');
    assert.equal(out.packet.rooms[0].size.status, 'estimated');
    assert.equal(out.packet.rooms[0].size.method, 'photo-estimate');
    assert.equal(out.gaps.moistureReadingGaps.length, 1);
    assert.equal(out.gaps.moistureReadingGaps[0].hours, 74);
    assert.equal(out.issues.length, 2);
  });

  it('ingests a folder from disk via ingestDirectory', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brainsnn-sdk-'));
    try {
      fs.writeFileSync(path.join(tmp, 'job.txt'), 'id: dir-job\ntitle: Dir Test\nplaceId: p1\nunits: 101\n');
      fs.writeFileSync(path.join(tmp, 'rooms.csv'), 'id,unit,name,size\nbath,101,Bath,60 sq ft\n');
      const res = ingestDirectory(tmp);
      assert.equal(res.validation.valid, true);
      assert.equal(res.packet.id, 'dir-job');
      assert.equal(res.packet.rooms.length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('report generation', () => {
  it('generates summary, markdown, and HTML with documentation-aid disclaimer', () => {
    const { packet } = ingestLooseInputs({
      job: { id: 'rep-1', title: 'Report Test', placeId: 'b1', units: ['1A'] },
      readings: [
        { roomId: 'living', spot: 'South', at: '2027-01-01T00:00Z', value: 25, dryStandard: 12 },
        { roomId: 'living', spot: 'South', at: '2027-01-04T02:00Z', value: 15, dryStandard: 12 },
      ],
    });
    const report = generateReport(packet);
    assert.equal(report.summary.schema, PACKET_SCHEMA);
    assert.equal(report.summary.moistureReadingGapsTotal, 1);
    assert.match(report.markdown, /Documentation aid only/);
    assert.match(report.markdown, /74h/);
    assert.match(report.html, /<!doctype html>/i);
    assert.match(report.html, /Documentation aid only/);
  });

  it('fails closed on invalid packets unless allowInvalid is true', () => {
    assert.throws(() => generateReport({ schema: 'wrong' }), /Packet validation failed/);
  });
});

describe('BrainSnnMcpClient (mock HTTP transport)', () => {
  it('supports initialize, listTools, callTool, SSE responses, and error handling', async () => {
    const seen = [];
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      seen.push({ url, method: body.method, headers: init.headers });

      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'xio-connect', version: '0.5.0' } } }),
          { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-123' } },
        );
      }
      if (body.method === 'notifications/initialized') {
        return new Response('', { status: 202 });
      }
      if (body.method === 'tools/list') {
        return new Response(
          'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'get_place', title: 'Building overview' }] } }) + '\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (body.method === 'tools/call' && body.params.name === 'get_place') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'Maple Court' }], structuredContent: { place: { name: 'Maple Court', demo: true } } } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Unknown tool' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const client = createMcpClient({ endpoint: 'https://example.test/mcp', fetch: mockFetch });
    const init = await client.initialize();
    assert.equal(init.serverInfo.name, 'xio-connect');
    assert.equal(client.sessionId, 'sess-123');

    const tools = await client.listTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, 'get_place');

    const place = await client.getPlace();
    assert.equal(place.structuredContent.place.name, 'Maple Court');
    assert.equal(seen[2].headers['mcp-session-id'], 'sess-123');

    await assert.rejects(() => client.callTool('does_not_exist'), BrainSnnMcpError);
  });
});
