import { describe, expect, it } from '../test/tinyVitest.js';
import { legacyRedirect } from './legacyRoutes.js';

describe('public route migration', () => {
  it('preserves attribution and input queries while selecting the appropriate Review tab', () => {
    expect(legacyRedirect('/engine', '?src=old-link')).toBe('/office?src=old-link&tab=drafts');
    expect(legacyRedirect('/engine', '?tab=bad')).toBe('/office?tab=drafts');
    expect(legacyRedirect('/reconstruct')).toBe('/office?tab=claims');
  });
  it('keeps curated tasks and published identifiers addressable inside Arena', () => {
    expect(legacyRedirect('/missions')).toBe('/arena/');
    expect(legacyRedirect('/missions/navigation-baseline')).toBe('/arena/tasks/navigation-baseline');
    expect(legacyRedirect('/m/example-42')).toBe('/arena/tasks/published/example-42');
    expect(legacyRedirect('/missions/build')).toBe('/arena/tasks/build');
  });
  it('opens old powder grids without stealing ordinary Lab index links', () => {
    expect(legacyRedirect('/lab', '?grid=abc&s=lab')).toBe('/lab/powder?grid=abc&s=lab');
    expect(legacyRedirect('/lab', '?src=nav')).toBe(null);
    expect(legacyRedirect('/lab/powder', '?grid=abc')).toBe(null);
  });
  it('keeps the picture and tour in already shared building-record links', () => {
    expect(legacyRedirect('/connect/xio-connect.jpg')).toBe('/connect/maple-court.jpg');
    expect(legacyRedirect('/connect/xio-connect.mp4')).toBe('/connect/maple-court-tour.mp4');
    for (const path of ['/connect', '/connect/', '/connect/maple-court.jpg', '/connect/maple-court-tour.mp4']) expect(legacyRedirect(path)).toBe(null);
  });
  it('never redirects API paths or already canonical destinations', () => {
    for (const path of ['/api/missions', '/office', '/arena/tasks/build', '/play', '/evidence']) expect(legacyRedirect(path)).toBe(null);
  });
  it('serves the Creative Engine at /app instead of sending it to Review', () => {
    for (const path of ['/app', '/app/', '/app/improve', '/app/research']) expect(legacyRedirect(path, '?checkout=success')).toBe(null);
  });
});
