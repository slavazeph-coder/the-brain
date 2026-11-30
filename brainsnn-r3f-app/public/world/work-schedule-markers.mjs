// Screen-space controls for scheduled components. The renderer owns the camera and source frame.
const glyphs = {working:'●', waiting:'▲', blocked:'■', complete:'✓', scheduled:'◇', overdue:'!', unknown:'?'};

export function createWorkfaceMarkers(stage, parts, getRenderer, onInspect) {
  const layer = document.createElement('div');
  layer.className = 'facility-workface-markers';
  layer.setAttribute('role', 'group');
  layer.setAttribute('aria-label', 'Simulated activity status by work area');
  stage.after(layer);
  const byId = new Map(parts.map(part => [part.componentId, part]));
  let markers = [], visibleIds = null, clip = null, frame = 0;

  function positionMarkers() {
    const renderer = getRenderer();
    for (const {button, part} of markers) {
      const permitted = (!visibleIds || visibleIds.has(part.componentId))
        && (!clip || part.centre.every((v, i) => v >= clip.min[i] && v <= clip.max[i]));
      const point = permitted && renderer?.projectPoint?.(part.centre);
      const visible = point && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
      button.hidden = !visible;
      if (visible) {
        button.style.left = (point.x * 100) + '%';
        button.style.top = (point.y * 100) + '%';
      }
    }
  }

  function refresh() {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; positionMarkers(); });
  }

  function setStatuses(statuses) {
    markers = [];
    for (const [id, info] of statuses) {
      const part = byId.get(id);
      if (!part?.centre || !Object.hasOwn(glyphs, info.status)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.hidden = true;
      button.dataset.workfaceComponent = id;
      button.dataset.status = info.status;
      button.textContent = glyphs[info.status];
      button.title = [part.label, info.label || info.status, info.reason].filter(Boolean).join(' · ');
      button.setAttribute('aria-label', button.title);
      markers.push({button, part});
    }
    layer.replaceChildren(...markers.map(item => item.button));
    // An embedded WebKit view may suspend animation frames while the planner is above the model.
    positionMarkers();
  }

  function inspect(event) {
    const id = event.target.closest('button')?.dataset.workfaceComponent;
    if (id) onInspect(id);
  }
  layer.addEventListener('click', inspect);
  const resize = new ResizeObserver(refresh);
  resize.observe(stage);
  return {
    refresh, setStatuses,
    setVisibility(ids, section) { visibleIds = ids ? new Set(ids) : null; clip = section; positionMarkers(); },
    dispose() { cancelAnimationFrame(frame); resize.disconnect(); layer.removeEventListener('click', inspect); layer.remove(); },
  };
}
