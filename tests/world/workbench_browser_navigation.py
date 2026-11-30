"""Check the document loaded by an embedded World Builder tool."""
from urllib.parse import urlsplit


def wait_for_workbench_document(page, target):
    page.wait_for_function("""target => {
      const frame = document.getElementById('studio-workbench-frame');
      const expected = new URL(target, location.href);
      if (expected.pathname !== '/scan' && new URLSearchParams(location.search).get('nosw') === '1') {
        expected.searchParams.set('nosw', '1');
      }
      try {
        const actual = frame.contentWindow.location;
        return actual.origin === expected.origin && actual.pathname === expected.pathname &&
               actual.search === expected.search && frame.contentDocument.readyState === 'complete';
      } catch { return false; }
    }""", arg=target)
    return urlsplit(target)
