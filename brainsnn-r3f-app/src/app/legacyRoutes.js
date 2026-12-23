// Shared by the server and SPA so old bookmarks have one destination.
export function legacyRedirect(pathname, search = '') {
  const path = pathname.replace(/\/+$/, '') || '/';
  const query = new URLSearchParams(search);
  let target;
  // /app is the Creative Engine again (restored Nov 2026); it no longer redirects to Review.
  if (path === '/engine' || path.startsWith('/engine/')) {
    query.set('tab', 'drafts'); target = '/office';
  } else if (path === '/reconstruct' || path.startsWith('/reconstruct/')) {
    query.set('tab', 'claims'); target = '/office';
  } else if (path === '/missions') {
    target = '/arena/';
  } else if (path.startsWith('/missions/')) {
    target = `/arena/tasks/${path.slice('/missions/'.length)}`;
  } else if (path.startsWith('/m/')) {
    target = `/arena/tasks/published/${path.slice(3)}`;
  } else if (path === '/lab' && [...query.keys()].some((key) => ['grid'].includes(key))) {
    target = '/lab/powder';
  } else if (path === '/connect/xio-connect.jpg') {
    // Shared links and saved previews still ask for the picture and tour under their old names.
    target = '/connect/maple-court.jpg';
  } else if (path === '/connect/xio-connect.mp4') {
    target = '/connect/maple-court-tour.mp4';
  }
  if (!target) return null;
  return `${target}${query.size ? `?${query}` : ''}`;
}
