import { describe, expect, it } from '../test/tinyVitest.js';
import { workspaceHrefFor } from './workspaceLinks.js';

const here = (path) => new URL(path, 'https://www.brainsnn.com');
const link = (href, from = '/agent-lab') => workspaceHrefFor(new URL(href, here(from)), here(from));

describe('site links lead into the Workspace', () => {
  it('opens another tool in the Workspace', () => {
    expect(link('/evidence')).toBe('/world/?open=held-out-evidence');
    expect(link('/app')).toBe('/world/?open=creative-engine');
    expect(link('/arena/')).toBe('/world/?open=move-blocks-with-a-robot-arm');
    expect(link('/arena/#campaigns', '/')).toBe('/world/?open=robot-test-pricing');
    expect(link('/world/api.html#site-pilot', '/')).toBe('/world/?open=site-pilot');
  });
  it('leaves moves within the same tool alone', () => {
    expect(link('/app/compare', '/app')).toBe(null);
    expect(link('/lab/powder', '/lab')).toBe(null);
  });
  it('leaves queries, unknown fragments, unknown pages and other sites alone', () => {
    expect(link('/scan?use=video')).toBe(null);
    expect(link('/evidence#method')).toBe(null);
    expect(link('/arena/tasks/build')).toBe(null);
    expect(link('https://example.com/app')).toBe(null);
    expect(link('/world/?open=walk')).toBe(null);
  });
});
