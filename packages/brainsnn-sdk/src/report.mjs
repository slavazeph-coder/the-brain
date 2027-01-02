// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions
import {
  PACKET_SCHEMA,
  describePacket,
  validatePacketRecord,
  listDocumentationGaps,
} from './packet.mjs';

const DISCLAIMER =
  'Documentation aid only — not an estimate, quote, appraisal, inspection, or legal or insurance advice. Dimensions are as entered and unverified unless checked against a known length.';

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generate machine-readable summary, Markdown audit report, and standalone
 * print-to-PDF HTML evidence packet from a validated xio.packet.v0 packet.
 */
export function generateReport(packet, options = {}) {
  const { allowInvalid = false, maxGapHours = 48, generatedAt = new Date().toISOString() } = options;

  const validation = validatePacketRecord(packet);
  if (!validation.valid && !allowInvalid) {
    const err = new Error(`Packet validation failed (${validation.errors.length} errors): ${validation.errors.join('; ')}`);
    err.validationErrors = validation.errors;
    throw err;
  }

  const desc = describePacket(packet);
  const gaps = listDocumentationGaps(packet, { maxGapHours });

  const summary = {
    schema: PACKET_SCHEMA,
    generatedAt,
    disclaimer: DISCLAIMER,
    packetId: desc.packet.id,
    title: desc.packet.title,
    placeId: desc.packet.placeId,
    demo: Boolean(desc.packet.demo),
    units: desc.packet.units,
    review: desc.review,
    counts: desc.counts,
    openItemsTotal: gaps.total,
    moistureReadingGapsTotal: gaps.moistureReadingGaps.length,
    moistureReadingGaps: gaps.moistureReadingGaps,
    openItems: gaps.items,
  };

  const mdLines = [
    `# Water-Loss Evidence Packet — ${desc.packet.title}`,
    '',
    `> ${DISCLAIMER}`,
    '',
    `- **Schema:** \`${PACKET_SCHEMA}\``,
    `- **Packet ID:** \`${desc.packet.id}\``,
    `- **Place ID:** \`${desc.packet.placeId}\``,
    `- **Units:** ${desc.packet.units.length ? desc.packet.units.join(', ') : 'None recorded'}`,
    `- **Estimator Review:** ${desc.review.status}${desc.review.by ? ` by ${desc.review.by}` : ''}${desc.review.at ? ` on ${desc.review.at}` : ''}`,
    `- **Generated:** ${generatedAt}`,
    '',
    '## Fact Coverage',
    '',
    `| Observed | Estimated | Unknown | Open Items | Moisture Gaps (>${maxGapHours}h) |`,
    '|---:|---:|---:|---:|---:|',
    `| ${desc.counts.observed} | ${desc.counts.estimated} | ${desc.counts.unknown} | ${gaps.total} | ${gaps.moistureReadingGaps.length} |`,
    '',
  ];

  if (gaps.moistureReadingGaps.length > 0) {
    mdLines.push(`## Moisture-Reading Gaps (>${maxGapHours} hours)`, '');
    for (const gap of gaps.moistureReadingGaps) {
      mdLines.push(`- **${gap.roomName} (${gap.spot}):** ${gap.hours}h between ${gap.from} and ${gap.to}. *Next:* ${gap.next}`);
    }
    mdLines.push('');
  }

  mdLines.push(`## Open Documentation Items (${gaps.total})`, '');
  if (gaps.items.length === 0) {
    mdLines.push('No open documentation items detected.');
  } else {
    for (const item of gaps.items) {
      mdLines.push(`- **[${item.section}]** ${item.text}${item.next ? ` — *Next:* ${item.next}` : ''}`);
    }
  }
  mdLines.push('');

  if (Array.isArray(packet.rooms) && packet.rooms.length > 0) {
    mdLines.push(`## Rooms (${packet.rooms.length})`, '');
    for (const room of packet.rooms) {
      mdLines.push(`- **${room.name}** (Unit ${room.unit}, id \`${room.id}\`) — size: ${room.size?.value ?? 'unknown'} [${room.size?.status ?? 'unknown'}]`);
    }
    mdLines.push('');
  }

  const markdown = mdLines.join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(desc.packet.title)} — Water-Loss Evidence Packet</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #111827; max-width: 880px; margin: 24px auto; padding: 0 20px; line-height: 1.5; }
  h1 { margin: 0 0 8px; font-size: 1.6rem; }
  h2 { margin: 28px 0 10px; font-size: 1.15rem; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; }
  .disclaimer { background: #f9fafb; border-left: 4px solid #6b7280; padding: 10px 14px; font-size: 0.9rem; color: #374151; margin: 12px 0 20px; }
  .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; background: #f3f4f6; padding: 12px; border-radius: 8px; font-size: 0.9rem; }
  .kpis { display: flex; gap: 12px; flex-wrap: wrap; margin: 16px 0; }
  .kpi { flex: 1 1 120px; border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; }
  .kpi strong { display: block; font-size: 1.35rem; }
  .kpi span { font-size: 0.82rem; color: #4b5563; }
  ul { padding-left: 20px; }
  li { margin: 6px 0; }
  .tag { display: inline-block; font-size: 0.75rem; padding: 2px 6px; border-radius: 4px; background: #e5e7eb; text-transform: uppercase; font-weight: 600; margin-right: 6px; }
  .tag.gap { background: #fee2e2; color: #991b1b; }
  @media print { body { margin: 0; } }
</style>
</head>
<body>
  <h1>${escHtml(desc.packet.title)}</h1>
  <div class="disclaimer">${escHtml(DISCLAIMER)}</div>
  <div class="meta">
    <div><strong>Schema:</strong> ${escHtml(PACKET_SCHEMA)}</div>
    <div><strong>Packet ID:</strong> ${escHtml(desc.packet.id)}</div>
    <div><strong>Place ID:</strong> ${escHtml(desc.packet.placeId)}</div>
    <div><strong>Review:</strong> ${escHtml(desc.review.status)}</div>
    <div><strong>Generated:</strong> ${escHtml(generatedAt)}</div>
  </div>
  <div class="kpis">
    <div class="kpi"><strong>${desc.counts.observed}</strong><span>Observed facts</span></div>
    <div class="kpi"><strong>${desc.counts.estimated}</strong><span>Estimated facts</span></div>
    <div class="kpi"><strong>${desc.counts.unknown}</strong><span>Unknown facts</span></div>
    <div class="kpi"><strong>${gaps.total}</strong><span>Open items</span></div>
    <div class="kpi"><strong>${gaps.moistureReadingGaps.length}</strong><span>Moisture gaps (&gt;${maxGapHours}h)</span></div>
  </div>
  ${
    gaps.moistureReadingGaps.length > 0
      ? `<h2>Moisture-Reading Gaps (&gt;${maxGapHours} hours)</h2><ul>${gaps.moistureReadingGaps
          .map(
            (g) =>
              `<li><span class="tag gap">${g.hours}h gap</span><strong>${escHtml(g.roomName)} (${escHtml(g.spot)})</strong>: ${escHtml(g.from)} to ${escHtml(g.to)}. <em>${escHtml(g.next)}</em></li>`,
          )
          .join('')}</ul>`
      : ''
  }
  <h2>Open Documentation Items (${gaps.total})</h2>
  ${
    gaps.items.length === 0
      ? '<p>No open documentation items detected.</p>'
      : `<ul>${gaps.items
          .map(
            (item) =>
              `<li><span class="tag">${escHtml(item.section)}</span>${escHtml(item.text)}${item.next ? ` <em>Next: ${escHtml(item.next)}</em>` : ''}</li>`,
          )
          .join('')}</ul>`
  }
</body>
</html>
`;

  return { summary, markdown, html };
}
