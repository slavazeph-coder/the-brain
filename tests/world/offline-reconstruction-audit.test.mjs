import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const root=new URL('../../brainsnn-r3f-app/public/world/',import.meta.url);
test('the complete integrated shell can install without duplicate cache requests', async () => {
  let install;
  let installed = false;
  let activated = false;
  runInNewContext(readFileSync(new URL('sw.js', root), 'utf8'), {
    self: {
      addEventListener(name, handler) { if (name === 'install') install = handler; },
      skipWaiting() { activated = true; },
    },
    caches: {
      async open() {
        return { async addAll(paths) {
          const urls = Array.from(paths, path => new URL(path, root).href);
          assert.equal(new Set(urls).size, urls.length, 'Cache.addAll rejects duplicate request URLs');
          // This pre-build contract checks request identity. Generated renderer
          // bundles are produced by the application build and exercised by CI
          // browsers; source-file existence is checked in the asset tests below.
          installed = true;
        } };
      },
    },
  });
  let completion;
  install({ waitUntil(promise) { completion = promise; } });
  await completion;
  assert.equal(installed, true);
  assert.equal(activated, true);
});

test('the installed World Builder shell precaches every reconstruction audit import',()=>{
  const app=readFileSync(new URL('app.mjs',root),'utf8');
  const sw=readFileSync(new URL('sw.js',root),'utf8');
  const imported=[...app.matchAll(/from ['"]\.\/((?:reconstruction-|surface-review)[^'"]*\.mjs)['"]/g)].map(match=>match[1]);
  assert.ok(imported.includes('reconstruction-frame-audit.mjs'),'Expected frame audit in app import graph');
  for(const name of imported)assert.ok(sw.includes(`'./${name}'`),`Missing offline shell asset: ${name}`);
  assert.match(sw,/world-shell-front-door-workbenches-v125-slamer/,'Changes to precache need a new cache version');
  for (const asset of ['field-ar-camera.mjs', 'field-ar-marker.mjs', 'field-ar-model.mjs', 'field-ar-overlay.mjs', 'field-ar-pose.mjs', 'field-ar-review.mjs', 'field-ar-room.mjs', 'field-ar-tracker.mjs', 'field-ar-ui.mjs', 'field-ar.css', 'field-ar.html']) {
    assert.ok(sw.includes("'./"+asset+"'"), asset+' is available offline');
  }
  for (const asset of ['game-motion.mjs','fleet-replay.mjs','phone-measure-ui.mjs','phone-span.mjs','phone-xr.mjs','phone-room-span.mjs','fleet-history.html','fleet-history.css','fleet-history.mjs','fleet-history-example.mjs','fleet-history-ui.mjs',
    'embodied-control.mjs','embodied-evidence.mjs','embodied-physics.mjs','embodied-worker.mjs','embodied-ui.mjs','embodied-site.mjs','embodied-tools.mjs','embodied.css','embodied-fixture.xml',
    'reconstruction-quality.mjs','slamer-frame-review.mjs','slamer-review.html','slamer-review.css','slamer-review.mjs','examples/depth-anything3/reconstruction.ply','examples/depth-anything3/reconstruction.json']) {
    assert.ok(sw.includes(`'./${asset}'`), `${asset} must open offline`);
    assert.ok(readFileSync(new URL(asset,root)).length>0);
  }
  for (const asset of ['dimensional-inspection.mjs','dimensional-inspection-panel.mjs','dimensional-inspection.css',
    ...['cloud.json','reference.json','manifest.json','report.json'].map(name=>`examples/dimensional-inspection/${name}`)]) {
    assert.ok(sw.includes(`'./${asset}'`), `${asset} must open offline`);
    assert.ok(readFileSync(new URL(asset,root)).length>0);
  }
  for (const asset of ['warehouse-ui.mjs','warehouse-session.mjs','warehouse-core.mjs','warehouse-sample.mjs','warehouse-view.mjs','warehouse.css','operations-model.mjs','operations-simulator.mjs','operations-review.mjs','operations-tools.mjs','operations-worker.mjs','operations-view.mjs','operations-ui.mjs','operations.css']) {
    assert.ok(sw.includes(`'./${asset}'`), `${asset} must open offline`);
    assert.ok(readFileSync(new URL(asset,root)).length>0);
  }
  for (const asset of ['spatial-knowledge.html','spatial-knowledge.css','spatial-knowledge.mjs','spatial-knowledge-ui.mjs','spatial-knowledge-multisource.mjs','spatial-knowledge-multisource-ui.mjs','street/assets/reference/municipal-source-provenance.json','street/assets/reference/municipal-massing-2025.geojson']) {
    assert.ok(sw.includes(`'./${asset}'`));assert.ok(readFileSync(new URL(asset,root)).length>0);
  }
  for (const asset of ['spatial-intent.html','spatial-intent.css','spatial-intent.mjs','spatial-intent-ui.mjs']) {
    assert.ok(sw.includes(`'./${asset}'`));assert.ok(readFileSync(new URL(asset,root)).length>0);
  }
  for (const asset of ['motion-lab.html','motion-lab.css','motion-lab-core.mjs','motion-lab-example.mjs','motion-lab-ui.mjs','motion-lab-worker.mjs']) {
    assert.ok(sw.includes(`'./${asset}'`), `${asset} must open offline`);
    assert.ok(readFileSync(new URL(asset, root)).length > 0);
  }
  for (const asset of ["object-finishes.mjs","room-design.mjs","room-baked.mjs","room-baked-ui.mjs","multiview-recovery.mjs","multiview-recovery-ui.mjs","multiview-lab.html","multiview-lab.css","multiview-lab.mjs","multiview-evidence.mjs","multiview-example.mjs","multiview-sync.mjs","multiview-sync-worker.mjs"]) {
    assert.ok(sw.includes(`'./${asset}'`), `${asset} must open offline`);
    assert.ok(readFileSync(new URL(asset,root)).length>0);
  }
  for (const asset of ["engineering-lab.html","engineering-lab.css","engineering-lab.mjs","world-replay.html","world-replay.css","world-replay-core.mjs","world-replay-studies.mjs","world-replay-renderer.mjs","world-replay-ui.mjs","world-environment.mjs"]) {
    assert.ok(sw.includes(`'./${asset}'`),`${asset} must open offline`);assert.ok(readFileSync(new URL(asset,root)).length>0);
  }
  for (const asset of ['trade-plan-review.mjs', 'trade-plan-review-ui.mjs', 'operational-twin-physics.mjs', 'operational-twin-interactive-example.mjs']) {
    assert.ok(sw.includes(`'./${asset}'`), `${asset} must open offline`);
    assert.ok(readFileSync(new URL(asset, root)).length > 0);
  }
  for (const asset of ['native-intelligence.html','native-intelligence.css','native-intelligence.mjs']) {
    assert.ok(sw.includes(`'./${asset}'`));assert.ok(readFileSync(new URL(asset,root)).length>0);
  }
  for (const asset of ['live-map.html', 'live-map.css', 'live-map-ui.mjs', 'live-map-core.mjs', 'live-pose-graph.mjs', 'live-pose-graph-worker.mjs', 'sensor-preparation.mjs', 'site-fusion.html', 'site-fusion.css', 'site-fusion-ui.mjs', 'site-fusion-core.mjs', 'cabinet-placement.html', 'cabinet-placement.css', 'cabinet-placement.mjs', 'cabinet-placement-ui.mjs',
    'api-guide.css', 'forma/capture-kit.html', 'forma/capture-kit.css', 'forma/room-target.pdf',
    'forma/service-cabinet.glb', 'forma/service-cabinet.png',
    ...['landscape-cradle', 'accessory-bay'].flatMap(name => ['glb', '3mf', 'png'].map(ext => `forma/${name}.${ext}`))]) {
    assert.ok(sw.includes(`'./${asset}'`), `Missing offline fixture file: ${asset}`);
    assert.ok(readFileSync(new URL(asset, root)).length > 0);
  }
  for (const asset of readdirSync(root).filter(name => name.startsWith('survey-'))) {
    assert.ok(sw.includes(`'./${asset}'`), `${asset} must open offline`);
  }
  for (const workbench of ['impact-review', 'skill-training']) {
    for (const suffix of ['.html', '.css', '-data.mjs', '-ui.mjs', '-worker.mjs']) {
      const asset = workbench + suffix;
      assert.ok(sw.includes(`'./${asset}'`), `${asset} must open offline`);
      assert.ok(readFileSync(new URL(asset, root)).length > 0);
    }
  }
  assert.ok(sw.includes("'../walk/walk-zip.mjs'"), 'Lighting export needs the shared ZIP module on first offline load');
  assert.match(sw, /const SHARED = \[[^\]]*'\/walk\/walk-zip\.mjs'/, 'The installed worker must serve the cross-directory ZIP module offline');
  for (const name of ['shelf-inventory.html','shelf-inventory.css','shelf-inventory-ui.mjs','shelf-inventory-data.mjs','shelf-barcode.mjs','shelf-panorama.mjs','shelf-route.mjs','fixtures/shelf-inventory-example.svg','camera-capture-support.mjs','camera-capture-support-ui.mjs','factory-line.html', 'factory-line.css', 'factory-line.mjs', 'factory-oip.mjs']) {
    assert.ok(sw.includes(`'./${name}'`), `${name} must load offline`);
    assert.ok(readFileSync(new URL(name,root)).length > 0);
  }
  for (const name of ['work-schedule.mjs', 'work-schedule-events.mjs', 'work-schedule-ui.mjs', 'work-schedule.css', 'work-schedule-markers.mjs', 'work-schedule-geometry.mjs', 'facility.html', 'facility-page.mjs', 'fixtures/work-schedule.scene.json','fixtures/work-schedule.cloud.json','fixtures/work-schedule.csv', 'site-camera-route.mjs', 'site-camera-route-ui.mjs', 'site-camera-route.css', 'site-camera-zones.mjs', 'site-camera-ui.mjs', 'site-camera-processing.mjs', 'site-camera.css', 'fixtures/site-camera-example.json', 'fixtures/site-camera-zone.json', 'doorway-field.html', 'doorway-field.css', 'doorway-field.mjs',
    'qualification.html', 'qualification.css', 'qualification.mjs', 'depth-appearance.mjs', 'reconstructed-views-ui.mjs', 'mesh-sensor-data.mjs']) {
    assert.ok(sw.includes(`'./${name}'`), `Missing offline doorway or lighting asset: ${name}`);
  }
  for(const name of ['robot-capability.mjs','robot-capability-controller.mjs','robot-capability-physics.mjs','robot-capability-ui.mjs','robot-capability.css','robot-frames.mjs','robot-arm.mjs','robot-telemetry.mjs','robot-drive-analysis.mjs','bim-workbench.mjs','bim-workbench-ui.mjs','bim-workbench.css','trade-coordination.mjs','trade-coordination-ui.mjs','trade-coordination-worker.mjs','trade-coordination-export.mjs','trade-coordination.css','trade-design.mjs','trade-design-ui.mjs','trade-design-worker.mjs','depth-sequence.mjs','depth-workbench-ui.mjs','depth-workbench.css']) {
    assert.ok(sw.includes(`'./${name}'`),`${name} is part of the capability and building workbench shell`);
    assert.ok(readFileSync(new URL(name,root)).length>0);
  }
  for (const name of ['work-schedule-plan.mjs', 'work-schedule-plan-ui.mjs', 'work-schedule-plan-example.mjs']) {
    assert.ok(sw.includes(`'./${name}'`), `${name} must reopen with the offline schedule workspace`);
    assert.ok(readFileSync(new URL(name, root)).length > 0);
  }

  for (const name of ['recorded-views.mjs', 'recorded-views-ui.mjs', 'sense-trial.html', 'sense-trial-ui.mjs', 'sense-trial-worker.mjs',
    ...['amber','teal','purple','white'].map(color => `assets/sense-cart-${color}.jpg`),
    'sense-room.mjs', 'sense-policy.mjs', 'sense-trial.css', 'reviewed-map-run-ui.mjs', 'reviewed-map-episode.mjs', 'showroom-episode-policy.mjs', 'assets/showroom-driver.mjs', 'kitchen-pin-physics.mjs', 'kitchen-pin-ui.mjs', 'showroom-run-ui.mjs', 'showroom-episode-physics.mjs', 'showroom-episode-worker.mjs', 'showroom-episode-usd.mjs', 'showroom-walk.mjs', 'showroom-walk-ui.mjs', 'showroom-walk-appearance.mjs', 'assets/showroom-depth.mjs', 'showroom-entry.mjs', 'showroom-page.mjs', 'showroom-model.mjs', 'showroom-view.mjs',
    'showroom-host.css', 'showroom-view.css', 'assets/showroom-views.mjs', ...[1,2,3].map(i => `assets/showroom-camera-${i}.jpg`)]) {
    assert.ok(sw.includes(`'./${name}'`), `${name} is part of the showroom shell`);
    assert.ok(readFileSync(new URL(name,root)).length > 0);
  }
  for (const name of ['robot-task-panel.mjs', 'robot-task-authoring.mjs', 'robot-task-physics.mjs', 'robot-task-worker.mjs', 'robot-task.css', 'pancake-material.mjs', 'pancake-lab-ui.mjs', 'pancake-lab.css']) {
    assert.ok(sw.includes("'./" + name + "'"), name);
  }
  for (const name of ['stereo-export.mjs', 'stereo-export-data.mjs', 'stereo-depth-data.mjs', 'stereo-depth-tool.mjs',
    'stereo-photo.mjs', 'examples/stereo/left.png', 'examples/stereo/right.png', 'examples/stereo/calibration.json']) {
    assert.ok(sw.includes(`'./${name}'`), `${name} is part of the stereo depth shell`);
    assert.ok(readFileSync(new URL(name,root)).length > 0);
  }
  for(const name of ['projects.html','projects.css','projects-ui.mjs','projects-client.mjs','projects-sha256.mjs','projects-api.openapi.json'])assert.ok(sw.includes(`'./${name}'`),`${name} is part of the saved projects shell`);
  for (const name of ['clothed-template-tool.mjs','clothed-template-data.mjs','clothed-template-glb.mjs','clothed-template-worker.mjs','open4dgs-tool.mjs', 'open4dgs-data.mjs', 'open4dgs-player.mjs', 'open4dgs-trigs.mjs', 'open4d-capture.mjs', 'open4d-capture.css', 'examples/open4dgs/export_meta.json']) {
    assert.ok(sw.includes(`'./${name}'`), `${name} is part of the moving scene shell`);
  }
  for(const name of ['spatial-review-ui.mjs','spatial-review-map.mjs','spatial-review-data.mjs','spatial-review-worker.mjs','spatial-kernel.mjs','spatial-kernel-license.txt','gaussian-material-data.mjs','gaussian-material-ui.mjs','gaussian-material-worker.mjs','gaussian-material.css']) {
    assert.ok(sw.includes(`'./${name}'`),`${name} is part of the spatial and material review shell`);
    assert.ok(readFileSync(new URL(name,root)).length>0);
  }
  for (const name of ['field-recording.html', 'field-recording.css', 'field-recording-ui.mjs', 'field-recording-data.mjs', 'field-recording-worker.mjs',
    'site-timeline.html', 'site-timeline.css', 'site-timeline-ui.mjs', 'site-timeline.mjs',
    'mesh-readiness.html', 'mesh-readiness.css', 'mesh-readiness-ui.mjs', 'mesh-readiness-data.mjs', 'mesh-readiness-worker.mjs']) {
    assert.ok(sw.includes(`'./${name}'`), `${name} is part of the field review shell`);
    assert.ok(readFileSync(new URL(name, root)).length > 0);
  }
  for(const name of ['project-review.mjs','project-review-ui.mjs','project-review.css','review-page.mjs','review.html'])assert.ok(sw.includes(`'./${name}'`),`${name} is part of the project review shell`);
  for(const name of ['facility-review.mjs','facility-review-ui.mjs','facility-review.css','playground-help.mjs','playground-icons.mjs','playground-controls.mjs','robot-setup.mjs','world-layer-tools.mjs','world-layer-tools.css','layer-preview.mjs','layer-job-client.mjs','biomechanics-preview.mjs','biomechanics-tool.mjs', 'camera-calibration-tool.mjs', 'camera-calibration-data.mjs', 'examples/camera-calibration/camera-setup.toml', 'examples/camera-calibration/example-walk.trc','examples/biomechanics/authored-pendulum.osim','examples/biomechanics/authored-motion.mot','examples/biomechanics/kinematics-options.json'])assert.ok(sw.includes(`'./${name}'`),`${name} is part of the linked review shell`);
});

test('Site Rehearsal precaches its local module graph and generated renderer', () => {
  const sw = readFileSync(new URL('sw.js', root), 'utf8');
  const paths = runInNewContext(sw + '\nSHELL', { self: { addEventListener() {} } });
  const url = path => new URL(path, root).href;
  const shell = new Set(Array.from(paths, url));
  const assets = new Set([
  './phone-room.html', './phone-room.css', './phone-room.mjs', './phone-room-ui.mjs', './phone-room-drawing.mjs',
  './phone-room-pose.mjs', './phone-room-worker.mjs', './phone-room-studio.mjs', './phone-room-blender.mjs',
  './phone-room-tracks.mjs', './phone-room-video.mjs',
    './site-rehearsal.html', './site-rehearsal.css', './site-rehearsal-ui.mjs',
    './site-campaign.mjs', './site-lab-ui.mjs', './site-lab-worker.mjs', './site-video.mjs', './site-stereo.mjs', './site-capture-preview.mjs', './site-loads.mjs', './site-capture.mjs', './site-robot-bridge.mjs',
    './site-rehearsal.mjs', './site-assets.mjs', './process-network.mjs', './site-sensors.mjs'].map(url));
  const renderer = url('./vendor/site-rehearsal-3d.js');
  // Source tests run before the app build generates the 3D bundle.
  const build = readFileSync(new URL('../../scripts/build-twin-renderer.mjs', root), 'utf8');
  const phoneRenderer = url('./vendor/phone-room-3d.js');
  assert.ok(build.includes('public/world/vendor/phone-room-3d.js'));
  assert.ok(build.includes('public/world/vendor/site-rehearsal-3d.js'));
  for (const href of assets) {
    assert.ok(shell.has(href), 'Missing Site Rehearsal precache asset ' + href);
    if (href === renderer || href === phoneRenderer) continue;
    const source = readFileSync(new URL(href), 'utf8');
    assert.ok(source.length > 0, href);
    if (!href.endsWith('.mjs')) continue;
    for (const match of source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)["'](\.{1,2}\/[^"']+)["']/g)) {
      assets.add(new URL(match[1], href).href);
    }
  }
  assert.ok(assets.has(phoneRenderer), 'Expected the phone renderer in the local import graph');
  assert.ok(assets.has(renderer), 'Expected the 3D renderer in the local import graph');
});

test('the offline shell includes the handshake lab and directed tour modules', () => {
  const sw = readFileSync(new URL('sw.js', root), 'utf8');
  const shell = runInNewContext(sw + '\nnew Set(SHELL)', { self: { addEventListener() {} } });
  const assets = new Set([...['camera-tour-ui.mjs', 'camera-tour-review.mjs', 'camera-tour-director.css'].map(file => new URL(file, root).href)]);
  for (const filename of ['robot-handshake.html', 'refill-bay.html']) {
    const page = new URL(filename, root);
    assets.add(page.href);
    const html = readFileSync(page, 'utf8');
    for (const match of html.matchAll(/<(?:link|script)\b[^>]*?\b(?:href|src)=["'](\.\/[^"']+)["']/g)) {
      assets.add(new URL(match[1], page).href);
    }
  }
  assert.ok(assets.has(new URL('robot-handshake/app.js', root).href), 'Expected the lab entry module');
  for (const href of assets) {
    const path = './' + href.slice(root.href.length);
    assert.ok(shell.has(path), `Missing robot handshake precache asset: ${path}`);
    const source = readFileSync(new URL(href), 'utf8');
    assert.ok(source.length > 0, `Expected a nonempty file at ${path}`);
    if (!/\.m?js$/.test(href)) continue;
    for (const match of source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)["'](\.{1,2}\/[^"']+)["']/g)) {
      assets.add(new URL(match[1], href).href);
    }
  }
});

test('a consumed field importer response is still available offline after a delayed cache write', async () => {
  const location = new URL('https://world.test/world/');
  const request = new Request(new URL('field-recording-data.mjs', location));
  const entries = new Map();
  let allowCache;
  const cacheReady = new Promise(resolve => { allowCache = resolve; });
  let online = true;
  let handleFetch;
  runInNewContext(readFileSync(new URL('sw.js', root), 'utf8'), {
    URL, location,
    self: { addEventListener(name, fn) { if (name === 'fetch') handleFetch = fn; } },
    async fetch() {
      if (!online) throw new TypeError('Offline');
      return new Response('export const importer = 81;');
    },
    caches: {
      open: () => cacheReady,
      match: async key => entries.get(key.url)?.clone(),
    },
  });
  function dispatch() {
    let response;
    const lifetime = [];
    handleFetch({
      request,
      respondWith(promise) { response = promise; },
      waitUntil(promise) { lifetime.push(promise); },
    });
    return { response, lifetime };
  }

  const first = dispatch();
  const source = await (await first.response).text();
  assert.equal(source, 'export const importer = 81;');
  assert.equal(first.lifetime.length, 1, 'The worker must stay alive to refresh its cache');
  allowCache({ put: async (key, value) => entries.set(key.url, new Response(await value.text())) });
  await Promise.all(first.lifetime);

  online = false;
  const next = dispatch();
  assert.equal(await (await next.response).text(), source);
  await Promise.all(next.lifetime);
});

test('integrated tactile, motion and spatial workbenches are precached',()=>{const sw=readFileSync(new URL('sw.js',root),'utf8');for(const name of ["motion-lab.html","motion-lab.css","motion-lab-core.mjs","motion-lab-example.mjs","motion-lab-ui.mjs","motion-lab-worker.mjs","motion-touch-review.mjs","residual-policy.mjs","touch-lab.html","touch-lab.css","touch-lab.mjs","touch-core.mjs","touch-evidence.mjs","touch-review-tools.mjs","spatial-refine.html","spatial-refine.css","spatial-refine-ui.mjs","spatial-refine-core.mjs","spatial-refine-evidence.mjs","spatial-refine-worker.mjs"]){assert.ok(sw.includes("'./"+name+"'"),name);assert.ok(readFileSync(new URL(name,root)).length>0,name);}});
test('dense object review assets are available offline',()=>{const sw=readFileSync(new URL('sw.js',root),'utf8');for(const n of ['dense-object-review.html','dense-object-review.css','dense-object-review.mjs','dense-object-review-ui.mjs']){assert.ok(sw.includes("'./"+n+"'"));assert.ok(readFileSync(new URL(n,root)).length>0);}});

test('industrial planning assets are available offline',()=>{const sw=readFileSync(new URL('sw.js',root),'utf8');for(const name of ["industrial-planning.html","industrial-planning.css","industrial-planning-core.mjs","industrial-planning-evaluator.mjs","industrial-planning-review.mjs","industrial-planning-worker.mjs","industrial-planning-ui.mjs"]){assert.ok(sw.includes("'./"+name+"'"),name);assert.ok(readFileSync(new URL(name,root)).length>0,name);}});
