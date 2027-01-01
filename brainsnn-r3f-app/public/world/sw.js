// World Builder shell worker. Network first, cache as an offline fallback for the app shell only.
// Remote models, worker-API calls, uploads and cross-origin requests are never cached: fresh code and
// fresh evidence always win; the cache only stores the app shell and its bundled authored example.
const CACHE = 'world-shell-front-door-workbenches-v125-slamer';
const SHELL = ['./index.html', './world.css', './app.mjs', './sandbox-ui.mjs', './sandbox-session.mjs', './core.mjs', './catalog.mjs', './renderer.mjs', './hero-demo.mjs', './playground-help.mjs', './playground-icons.mjs', './playground-controls.mjs', './robot-setup.mjs', './unified-workspace-ui.mjs', './scene-workspace.mjs', './workspace-results.mjs', './drawing-review-ui.mjs', './drawing-review.css', './world-layer-tools.mjs', './world-layer-tools.css', './layer-preview.mjs', './layer-job-client.mjs', './biomechanics-tool.mjs', './biomechanics-preview.mjs', './camera-calibration-tool.mjs', './camera-calibration-data.mjs', './examples/camera-calibration/camera-setup.toml', './examples/camera-calibration/example-walk.trc', './examples/biomechanics/authored-pendulum.osim', './examples/biomechanics/authored-motion.mot', './examples/biomechanics/kinematics-options.json', './photo-locator.mjs', './share-video.mjs', './demo-replay-ui.mjs', './review-questions.mjs', './visual-viewer.mjs',
  './field-ar-camera.mjs', './field-ar-marker.mjs', './field-ar-model.mjs', './field-ar-overlay.mjs', './field-ar-pose.mjs', './field-ar-review.mjs', './field-ar-room.mjs', './field-ar-tracker.mjs', './field-ar-ui.mjs', './field-ar.css', './field-ar.html',
  './object-scene.mjs', './object-finishes.mjs', './room-design.mjs', './room-baked.mjs', './room-baked-ui.mjs', './multiview-recovery.mjs', './multiview-recovery-ui.mjs',
  './objects.html', './objects.css', './vendor/object-studio.js', './vendor/object-worker.js',
  './spatial-review-ui.mjs', './spatial-review-map.mjs', './spatial-review-data.mjs', './spatial-review-worker.mjs', './spatial-kernel.mjs', './spatial-kernel-license.txt',
  './gaussian-material-data.mjs', './gaussian-material-ui.mjs', './gaussian-material-worker.mjs', './gaussian-material.css',
  './appearance-repair.mjs', './appearance-repair-example.mjs', './appearance-repair-ui.mjs', './appearance-repair-worker.mjs', './appearance-repair.css',
  './work-schedule-plan.mjs', './work-schedule-plan-ui.mjs', './work-schedule-plan-example.mjs',
  './field-recording.html', './field-recording.css', './field-recording-ui.mjs', './field-recording-data.mjs', './field-recording-worker.mjs',
  './cabinet-placement.html', './cabinet-placement.css', './cabinet-placement.mjs', './cabinet-placement-ui.mjs',
  './api-guide.css', './forma/capture-kit.html', './forma/capture-kit.css', './forma/room-target.pdf',
  './forma/service-cabinet.glb', './forma/service-cabinet.png',
  './forma/landscape-cradle.3mf', './forma/landscape-cradle.glb', './forma/landscape-cradle.png',
  './forma/accessory-bay.3mf', './forma/accessory-bay.glb', './forma/accessory-bay.png',
  './site-fusion.html', './site-fusion.css', './site-fusion-ui.mjs', './site-fusion-core.mjs', './live-map.html', './live-map.css', './live-map-ui.mjs', './live-map-core.mjs', './live-pose-graph.mjs', './live-pose-graph-worker.mjs', './sensor-preparation.mjs',
  './survey-review.html', './survey-review.css', './survey-review-ui.mjs', './survey-review-worker.mjs',
  './dimensional-inspection.mjs', './dimensional-inspection-panel.mjs', './dimensional-inspection.css',
  './survey-semantic.mjs', './survey-semantic-panel.mjs',
  './survey-export.mjs', './survey-grid.mjs', './survey-geometry.mjs', './survey-wall-runs.mjs', './survey-control-panel.mjs',
  './survey-control.mjs', './survey-denoise.mjs', './survey-denoise-client.mjs', './survey-denoise-worker.mjs', './survey-denoise-panel.mjs',
  './examples/semantic-room/cloud.json', './examples/semantic-room/instances.json', './examples/semantic-room/frame-masks.json',
  './examples/semantic-room/views.json', './examples/semantic-room/view-0.jpg', './examples/semantic-room/view-1.jpg',
  './examples/semantic-room/view-2.jpg', './examples/semantic-room/view-3.jpg',
  './fixtures/asbuilt-source.cloud.json',
  './examples/dimensional-inspection/cloud.json', './examples/dimensional-inspection/report.json', './examples/dimensional-inspection/manifest.json', './examples/dimensional-inspection/reference.json',
  './site-timeline.html', './site-timeline.css', './site-timeline-ui.mjs', './site-timeline.mjs',
  './mesh-readiness.html', './mesh-readiness.css', './mesh-readiness-ui.mjs', './mesh-readiness-data.mjs', './mesh-readiness-worker.mjs',
  './impact-review.html', './impact-review.css', './impact-review-data.mjs', './impact-review-ui.mjs', './impact-review-worker.mjs',
  './skill-training.html', './skill-training.css', './skill-training-data.mjs', './skill-training-ui.mjs', './skill-training-worker.mjs',
  './motion-lab.html', './motion-lab.css', './motion-lab-core.mjs', './motion-lab-example.mjs', './motion-lab-ui.mjs', './motion-lab-worker.mjs', './motion-touch-review.mjs', './residual-policy.mjs',
  './touch-lab.html', './touch-lab.css', './touch-lab.mjs', './touch-core.mjs', './touch-evidence.mjs', './touch-review-tools.mjs',
  './embodied-control.mjs', './embodied-evidence.mjs', './embodied-physics.mjs', './embodied-worker.mjs', './embodied-ui.mjs', './embodied-site.mjs', './embodied-tools.mjs', './embodied.css', './embodied-fixture.xml',
  './dense-object-review.html', './dense-object-review.css', './dense-object-review.mjs', './dense-object-review-ui.mjs',
  './spatial-refine.html', './spatial-refine.css', './spatial-refine-ui.mjs', './spatial-refine-core.mjs', './spatial-refine-evidence.mjs', './spatial-refine-worker.mjs',
  './clothed-template-tool.mjs', './clothed-template-data.mjs', './clothed-template-glb.mjs', './clothed-template-worker.mjs',
  './industrial-planning.html', './industrial-planning.css', './industrial-planning-core.mjs', './industrial-planning-evaluator.mjs', './industrial-planning-review.mjs', './industrial-planning-worker.mjs', './industrial-planning-ui.mjs',
  './phone-measure-ui.mjs', './phone-span.mjs', './phone-xr.mjs', './phone-room-span.mjs',
  './fleet-history.html', './fleet-history.css', './fleet-history.mjs', './fleet-history-example.mjs', './fleet-history-ui.mjs',
  './phone-room.html', './phone-room.css', './phone-room.mjs', './phone-room-ui.mjs', './phone-room-drawing.mjs',
  './phone-room-pose.mjs', './phone-room-worker.mjs', './phone-room-studio.mjs', './phone-room-blender.mjs',
  './phone-room-tracks.mjs', './phone-room-video.mjs', './vendor/phone-room-3d.js',
  './site-rehearsal.html', './site-rehearsal.css', './site-rehearsal-ui.mjs', './site-campaign.mjs', './site-lab-ui.mjs', './site-capture-preview.mjs', './site-lab-worker.mjs', './site-video.mjs', './site-stereo.mjs', './site-loads.mjs', './site-capture.mjs', './site-robot-bridge.mjs',
    './site-rehearsal.mjs', './site-assets.mjs', './process-network.mjs', './site-sensors.mjs', './vendor/site-rehearsal-3d.js',
  './warehouse-ui.mjs', './warehouse-session.mjs', './warehouse-core.mjs', './warehouse-sample.mjs', './warehouse-view.mjs', './warehouse.css', './vendor/warehouse-3d.js',
  './operations-model.mjs', './operations-simulator.mjs', './operations-review.mjs', './operations-tools.mjs', './operations-worker.mjs', './operations-view.mjs', './operations-ui.mjs', './operations.css',
  './dock.css', './dock-setup.css', './dock-ui.mjs', './dock-setup.mjs', './dock-view.mjs', './dock-tracker.mjs',
  './dock-fit.mjs', './dock-analysis.mjs', './dock-example.mjs', './dock-worker.mjs',
  './factory-line.html', './factory-line.css', './factory-line.mjs', './factory-oip.mjs',
  './refill-bay.html', './robot-handshake/refill.css', './robot-handshake/refill-ui.mjs', './robot-handshake/refill-policy.mjs', './robot-handshake/refill-trials.mjs', './robot-handshake/refill-handoff.mjs',
  './shelf-inventory.html', './shelf-inventory.css', './shelf-inventory-ui.mjs', './shelf-inventory-data.mjs', './shelf-barcode.mjs', './shelf-panorama.mjs', './shelf-route.mjs', './fixtures/shelf-inventory-example.svg',
  './camera-capture-support.mjs', './camera-capture-support-ui.mjs',
  './robot-handshake.html', './robot-handshake/lab.css', './robot-handshake/tag.js', './robot-handshake/handshake.js',
  './robot-handshake/evidence.js', './robot-handshake/evidence-ui.js', './robot-handshake/handshake-ui.js', './robot-handshake/monitor.js', './robot-handshake/app.js',
  './recorded-views.mjs', './recorded-views-ui.mjs', './sense-trial.html', './sense-trial-ui.mjs', './sense-trial.css', './sense-trial-worker.mjs', './sense-room.mjs', './sense-policy.mjs',
  './reviewed-map-run-ui.mjs', './reviewed-map-episode.mjs', './showroom-episode-policy.mjs', './assets/showroom-driver.mjs', './kitchen-pin-physics.mjs', './kitchen-pin-ui.mjs', './showroom-run-ui.mjs', './showroom-episode-physics.mjs', './showroom-episode-worker.mjs', './showroom-episode-usd.mjs', './showroom-walk.mjs', './showroom-walk-ui.mjs', './showroom-walk-appearance.mjs', './assets/showroom-depth.mjs', './showroom-entry.mjs', './showroom-page.mjs', './showroom-view.mjs', './showroom-model.mjs', './showroom-view.css', './showroom-host.css',
  './assets/sense-cart-amber.jpg', './assets/sense-cart-teal.jpg', './assets/sense-cart-purple.jpg', './assets/sense-cart-white.jpg',
  './assets/showroom-views.mjs', './assets/showroom-camera-1.jpg', './assets/showroom-camera-2.jpg', './assets/showroom-camera-3.jpg',
  './robot-capability.mjs', './robot-capability-controller.mjs', './robot-capability-physics.mjs', './robot-capability-ui.mjs', './robot-capability.css', './robot-frames.mjs', './robot-arm.mjs', './robot-telemetry.mjs', './robot-drive-analysis.mjs', './bim-workbench.mjs', './bim-workbench-ui.mjs', './bim-workbench.css', './building-coordination.mjs', './building-coordination-ui.mjs', './building-coordination-worker.mjs', './trade-coordination.mjs', './trade-coordination-ui.mjs', './trade-coordination-worker.mjs', './trade-coordination-export.mjs', './trade-coordination.css', './trade-design.mjs', './trade-design-ui.mjs', './trade-design-worker.mjs', './trade-plan-review.mjs', './trade-plan-review-ui.mjs', './depth-sequence.mjs', './depth-workbench-ui.mjs', './depth-appearance.mjs', './depth-workbench.css',
  './robot-task-panel.mjs', './robot-task-authoring.mjs', './robot-task-physics.mjs', './robot-task-worker.mjs', './robot-task.css', './pancake-material.mjs', './pancake-lab-ui.mjs', './pancake-lab.css',
  './showcase.mjs', './showcase.css', './showcase-features.mjs', './studio.mjs', './tour.mjs', './tour.css', './room-renderer.js', './genesis-export.mjs', './nav2-export.mjs', './game.html', './game.css', './game.mjs', './game-core.mjs', './game-motion.mjs', './fleet-replay.mjs', './wire.html', './wire.css', './wire.mjs', './wire-core.mjs', './wire-export.mjs', './space.mjs', './space-bar.mjs', './space-bar.css', './spatial-intent.html', './spatial-intent.css', './spatial-intent.mjs', './spatial-intent-ui.mjs', './native-intelligence.html', './native-intelligence.css', './native-intelligence.mjs', './engineering-lab.html', './engineering-lab.css', './engineering-lab.mjs', './world-replay.html', './world-replay.css', './world-replay-core.mjs', './world-replay-studies.mjs', './world-replay-renderer.mjs', './world-replay-ui.mjs', './world-environment.mjs', './spatial-knowledge.html', './spatial-knowledge.css', './spatial-knowledge.mjs', './spatial-knowledge-ui.mjs', './street/assets/reference/municipal-massing-2025.geojson', './playground-catalog.mjs', './doorway.mjs', './doorway-field.html', './doorway-field.css', './doorway-field.mjs', './qualification.html', './qualification.css', './qualification.mjs', './studio.css', './missions.mjs', './workspace-surface.css', './playground-library.css', './media/showcase-poster.jpg', './media/showcase-captions.vtt', './multiview-lab.html', './multiview-lab.css', './multiview-lab.mjs', './multiview-evidence.mjs', './multiview-example.mjs', './multiview-sync.mjs', './multiview-sync-worker.mjs', './spatial-knowledge-multisource.mjs', './spatial-knowledge-multisource-ui.mjs', './street/assets/reference/municipal-source-provenance.json',
  './splat.html', './splat.mjs', './slamer-frame-review.mjs', './mesh-viewer.mjs', './scan-workspace.mjs', './scan-workshop.css', './scan-examples.mjs',
  './slamer-review.html', './slamer-review.css', './slamer-review.mjs',
  './objectify-region.mjs', './portable-object.mjs', './portable-object-ui.mjs', './splat-lamp.mjs', './splat-lamp.css',
  './stereo-export.mjs', './stereo-export-data.mjs', './stereo-depth-data.mjs', './stereo-depth-tool.mjs', './stereo-photo.mjs',
  './examples/stereo/left.png', './examples/stereo/right.png', './examples/stereo/calibration.json',
  './open4dgs-tool.mjs', './open4dgs-data.mjs', './open4dgs-player.mjs', './open4dgs-trigs.mjs', './open4d-capture.mjs', './open4d-capture.css',
  './examples/open4dgs/export_meta.json', ...Array.from({length: 16}, (_, i) => './examples/open4dgs/frame_' + String(i).padStart(6, '0') + '.ply'),
  './visual-geometry.mjs', './worker-client.mjs', './artifact-review.mjs', './depth-client.mjs', './depth-worker.mjs', './import-world.mjs', './observation-ui.mjs', './observations.mjs',
  './facility.html', './facility-page.mjs', './work-schedule.mjs', './work-schedule-ui.mjs', './work-schedule-events.mjs', './work-schedule.css', './work-schedule-geometry.mjs', './work-schedule-markers.mjs', './fixtures/work-schedule.scene.json', './fixtures/work-schedule.cloud.json', './fixtures/work-schedule.csv', './site-camera-route.mjs', './site-camera-route-ui.mjs', './site-camera-route.css', './site-camera-zones.mjs', './site-camera-ui.mjs', './site-camera-processing.mjs', './site-camera.css', './fixtures/site-camera-example.json', './fixtures/site-camera-zone.json',
  './dimension-review.mjs', './bim-workflow-ui.mjs', './facility-review.mjs', './facility-review-ui.mjs', './facility-review.css', './operational-twin.mjs', './operational-twin-physics.mjs', './operational-twin-interactive-example.mjs', './operational-twin-ui.mjs', './operational-twin-view.mjs', './operational-twin.css', './asbuilt-core.mjs', './asbuilt-ui.mjs', './asbuilt-hosted-ui.mjs', './asbuilt-worker.mjs', './asbuilt.css', './omniverse-ui.mjs', './fragments-ui.mjs', './foothold-focus.mjs', './foothold-ui.mjs', './measurement-ui.mjs', './measurement-evidence.mjs', './planner-worker.mjs', './capture-client.mjs', './video-metadata.mjs', './capture-handoff.mjs', './reconstruction-recovery.mjs', './reconstruction-frame-audit.mjs', './reconstruction-quality.mjs', './examples/depth-anything3/reconstruction.ply', './examples/depth-anything3/reconstruction.json', './native-capture.mjs', './reconstruction-map.mjs', './what-if.mjs', './route-receipt.mjs', './capture-report.mjs', './capture-path.mjs',
  './detections.mjs', './detect-client.mjs', './detect-worker.mjs', './surface-review-ui.mjs', './reconstructed-views-ui.mjs', './mesh-sensor-data.mjs', './camera-path.mjs', './camera-tour-director.mjs', './camera-tour-director.css', './camera-tour-script.mjs', './camera-tour-review.mjs', './camera-tour-ui.mjs', './camera-tour-video.mjs', './camera-tour-encoder.mjs', './objectify-core.mjs', './objectify-ui.mjs', './objectify.css',
  './project-review.mjs', './project-review-ui.mjs', './project-review.css', './review-page.mjs', './review.html',
  '../arena/site-renderer.js',
  './projects.html', './projects.css', './projects-ui.mjs', './grace-project-ui.mjs', './projects-client.mjs', './projects-sha256.mjs', './projects-api.openapi.json',
  './engine.html', './spatial-engine.css', './spatial-engine.mjs', './spatial-engine-ui.mjs', './spatial-engine-worker.mjs', './spatial-engine.openapi.json',
  './operations-crew.html', './operations-crew.css', './operations-crew.mjs', './operations-crew-ui.mjs', './operations-crew-browser-worker.mjs',
  './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', '../arena/site-core.js', '../walk/walk-zip.mjs',
  '../brand/brand.css', '../brand/brand-3d.mjs', '../brand/fonts/newsreader-latin-300-normal.woff2', '../brand/fonts/newsreader-latin-400-normal.woff2', '../brand/fonts/inter-latin-wght-normal.woff2'];
// The module graph imports one file outside /world/ (RoomPlan/Arena import); without it the shell cannot start offline.
const TASK_RUNTIME = [
  '/world/examples/embodied/mujoco-study.json', '/world/examples/embodied/sorosim-study.json', '/world/vendor/embodied-view.mjs', '/world/vendor/embodied-fixture.xml',
  '/arena/deformable/rope-physics.js', '/arena/deformable/vendor/mujoco.js', '/arena/deformable/vendor/mujoco.wasm', '/world/vendor/robot-task-zip.mjs', '/world/vendor/robot-task-3d.mjs',
];
const SHARED = ['/arena/site-core.js', '/arena/site-renderer.js', '/walk/walk-zip.mjs'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const oldShells = keys.filter(key => key.startsWith('world-shell-') && key !== CACHE);
    await Promise.all(oldShells.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'GET' && url.origin === location.origin && TASK_RUNTIME.includes(url.pathname)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(e.request);
        if (response.status === 200 && !response.headers.get('Content-Type')?.includes('text/html')) {
          await cache.put(e.request, response.clone()).catch(() => {});
        }
        return response;
      } catch {
        return (await cache.match(e.request)) || Response.error();
      }
    })());
    return;
  }
  // The optional film streams directly so browsers can use native byte-range requests.
  if (['/world/media/world-builder-showcase.mp4', '/world/media/robot-task-comparison.mp4'].includes(url.pathname)) return;
  // In production /world/ is the outer site shell, whose bundles live outside this cache: never store it, and open the
  // World document instead when offline.
  if (e.request.method === 'GET' && url.origin === location.origin && url.pathname === '/world/') {
    e.respondWith(fetch(e.request).catch(() => caches.match('./index.html'))); return;
  }
  // /brand/ holds the shared brand layer the World imports (brand.css, fonts, brand-3d.mjs): served from the cache offline too.
  if (e.request.method !== 'GET' || url.origin !== location.origin || !(url.pathname.startsWith('/world/') || url.pathname.startsWith('/brand/') || SHARED.includes(url.pathname))) return;
  const network = fetch(e.request);
  e.waitUntil(network.then(response => {
    if (!response.ok || response.status === 206) return;
    // Clone before giving the client the body, even if opening the cache takes time.
    const copy = response.clone();
    return caches.open(CACHE).then(cache => cache.put(e.request, copy));
  }).catch(() => {}));
  e.respondWith(network
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(hit => hit || caches.match('./index.html'))));
});
