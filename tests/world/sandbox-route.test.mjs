import test from 'node:test';
import assert from 'node:assert/strict';
import {appRoute, worldDocumentSource} from '../../brainsnn-r3f-app/src/world/worldRoute.js';
import {routeSelection} from '../../brainsnn-r3f-app/public/world/sandbox-session.mjs';

test('the home/world wrapper forwards the requested street scene and tool', () => {
  const path = worldDocumentSource('?sandbox=street&scene=green-gardens&tool=simulate');
  assert.deepEqual(routeSelection(path), {workspace:'street', sceneId:'green-gardens', tool:'simulate'});
  assert.equal(worldDocumentSource(''), '/world/index.html');
});
test('public scene routes never forward worker credentials or source URLs', () => {
  const path = worldDocumentSource('?sandbox=street&token=secret&passcode=secret&source=https%3A%2F%2Fprivate.example%2Ffile&install=1');
  assert.equal(path, '/world/index.html?sandbox=street&install=1');
  assert.equal(worldDocumentSource('?sandbox=street&sandbox=map&tool=delete&scene=https://evil.example'), '/world/index.html');
});

test('the public wrapper opens named playground activities without forwarding private fragments', () => {
  for (const hash of ['#workspace', '#world-examples', '#showroom', '#showroom-run', '#showroom-walk', '#rolling-pin',
    '#pancake-lab', '#showcase-motion', '#layer-tab-robottask']) {
    assert.equal(worldDocumentSource('?nosw=1&token=private', hash), '/world/index.html?nosw=1' + hash);
  }
  for (const hash of ['#handoff=secret', '#token=private', '#https://example.org', '#showroom?token=secret',
    '#showcase-unknown', '#layer-tab-unknown', '#pancake-lab%3Fpasscode%3Dsecret']) {
    assert.equal(worldDocumentSource('?token=private', hash), '/world/index.html');
  }
});
test('the public DA3 example link reaches the native workspace without arbitrary input URLs', () => {
  assert.equal(worldDocumentSource('?da3Example=1&token=private&source=https://private.example/photo'), '/world/index.html?da3Example=1');
  for(const query of ['?da3Example=https://example.org','?da3Example=1&da3Example=1','?da3Example=2']) {
    assert.equal(worldDocumentSource(query),'/world/index.html');
  }
});
test('the root is the three-door homepage, and old World Builder links still open World Builder', () => {
  assert.equal(appRoute('/', ''), 'home');
  assert.equal(appRoute('', ''), 'home');
  assert.equal(appRoute('/', '?utm_source=linkedin'), 'home');
  assert.equal(appRoute('/world', ''), 'world');
  assert.equal(appRoute('/world/', '?sandbox=street'), 'world');
  // Links shared while World Builder was the homepage.
  assert.equal(appRoute('/', '?sandbox=street&scene=green-gardens'), 'world');
  assert.equal(appRoute('/', '?tool=simulate'), 'world');
  assert.equal(appRoute('/', '?install=1'), 'world');
  assert.equal(appRoute('/', '', '#showcase'), 'world');
  // A fragment World Builder does not publish is not a reason to leave the homepage.
  assert.equal(appRoute('/', '', '#handoff=abc'), 'home');
  assert.equal(appRoute('/', '?classic=1'), 'shell');
  assert.equal(appRoute('/', '?classic=1&sandbox=street'), 'shell');
  for (const path of ['/lab', '/office', '/scan', '/arena/tasks/x', '/worlds']) assert.equal(appRoute(path, ''), 'shell');
});

test('a deep link names one playground tool and nothing else passes through', async () => {
  const { worldDocumentSource } = await import('../../brainsnn-r3f-app/src/world/worldRoute.js');
  assert.equal(worldDocumentSource('?open=agent-lab'), '/world/index.html?open=agent-lab');
  assert.equal(worldDocumentSource('?open=walk', '#workspace'), '/world/index.html?open=walk#workspace');
  for (const bad of ['?open=../app', '?open=a&open=b', '?open=' + 'x'.repeat(60), '?open=Agent%20Lab', '?open=javascript:alert(1)']) {
    assert.equal(worldDocumentSource(bad), '/world/index.html', bad);
  }
});

test('the site nav can open a workspace area, and only a known one', async () => {
  const { worldDocumentSource } = await import('../../brainsnn-r3f-app/src/world/worldRoute.js');
  assert.equal(worldDocumentSource('?area=renovation'), '/world/index.html?area=renovation');
  assert.equal(worldDocumentSource('?area=robotics'), '/world/index.html?area=robotics');
  for (const bad of ['?area=admin', '?area=renovation&area=robotics', '?area=Renovation']) assert.equal(worldDocumentSource(bad), '/world/index.html', bad);
});

test('a robot game room code reaches the Workspace document; anything else in that key does not', () => {
  const code = 'eyJ2IjoxLCJsIjoiZmlyc3QiLCJtIjpbXSwiciI6MH0';
  assert.equal(worldDocumentSource(`?room=${code}`), `/world/index.html?room=${code}`);
  assert.equal(worldDocumentSource(`?room=${code}&open=factory-line`), `/world/index.html?open=factory-line&room=${code}`);
  for (const bad of ['?room=short', '?room=has%20space1234', `?room=${code}&room=${code}`, `?room=${'a'.repeat(2001)}`, '?room=https://evil.example/x'])
    assert.equal(worldDocumentSource(bad), '/world/index.html', bad);
});
