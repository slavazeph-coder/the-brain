// Each pose must describe the exact raster being shown. Never extrapolate a
// camera transform onto a later image when the marker leaves the field of view.
export function siteCamera({onFrame, onStall, onError}) {
  let epoch = 0, stream, video, request, watchdog;
  function stop() {
    ++epoch;
    clearTimeout(watchdog);
    if (video) {
      if (video.requestVideoFrameCallback) video.cancelVideoFrameCallback(request);
      else cancelAnimationFrame(request);
      video.pause();
      video.srcObject = null;
    }
    stream?.getTracks().forEach(track => track.stop());
    stream = video = null;
  }
  async function start() {
    stop();
    const turn = epoch;
    const fail = error => {
      if (turn !== epoch) return;
      stop();
      onError(error);
    };
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Error('Use HTTPS and a browser with camera access, or add a photo.');
      const incoming = await navigator.mediaDevices.getUserMedia({
        video: {facingMode: {ideal: 'environment'}, width: {ideal: 1280}, height: {ideal: 720}},
        audio: false
      });
      if (turn !== epoch) { incoming.getTracks().forEach(t => t.stop()); return; }
      stream = incoming;
      stream.getVideoTracks()[0].onended = () => fail(Error('Camera closed. Start it again or add a photo.'));
      video = document.createElement('video');
      video.muted = video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      if (turn !== epoch) return;
      let previousTime = -1, last = -Infinity;
      const next = () => video.requestVideoFrameCallback
        ? video.requestVideoFrameCallback(read) : requestAnimationFrame(read);
      function read(now, meta) {
        if (turn !== epoch) return;
        const time = meta?.mediaTime ?? video.currentTime;
        if (time !== previousTime && video.readyState >= 2 && video.videoWidth && now - last >= 50) {
          previousTime = time;
          last = now;
          clearTimeout(watchdog);
          watchdog = setTimeout(() => { if (turn === epoch) onStall(); }, 650);
          try { onFrame(video); } catch (error) { fail(error); return; }
        }
        if (turn === epoch) request = next();
      }
      request = next();
    } catch (error) { fail(error); }
  }
  return {start, stop};
}

export function fitRaster(source, canvas, limit = 1280) {
  const w = source.videoWidth || source.width, h = source.videoHeight || source.height;
  if (!w || !h || w * h > 50000000 || Math.max(w / h, h / w) > 8) throw Error('Choose a conventional image up to 50 megapixels.');
  const scale = Math.min(1, limit / Math.max(w, h));
  const width = Math.round(w * scale), height = Math.round(h * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  canvas.getContext('2d', {willReadFrequently: true}).drawImage(source, 0, 0, width, height);
}

// Account for contain-fit letterboxing, especially portrait photos on desktop.
export function imagePixel(clientX, clientY, {left,top,width,height}, w, h) {
  const fit = Math.min(width / w, height / h);
  const u = (clientX - left - width / 2) / fit + w / 2;
  const v = (clientY - top - height / 2) / fit + h / 2;
  return u >= 0 && u < w && v >= 0 && v < h ? [u,v] : null;
}
