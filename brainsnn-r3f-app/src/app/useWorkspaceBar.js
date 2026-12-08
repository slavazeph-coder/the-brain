import { useEffect } from 'react';

// The one thin bar every standalone tool page opens with (public/world/space-bar.mjs): the brand mark, this app's
// name and a way back to the Workspace. The app keeps its own controls in the row below it. The bar is a static file
// loaded at run time, so every surface runs the same copy; inside the Workspace's tool frame it stays out, like the
// site headers do there (docs/one-product-audit.md, finding 6).
const BAR_MODULE = '/world/space-bar.mjs';

export function useWorkspaceBar(app) {
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    let bar = null;
    let unmount = null;
    let left = false;
    import(/* @vite-ignore */ BAR_MODULE)
      .then((module) => {
        if (left) return;
        bar = module.mountSpaceBar({ mode: 'app', app });
        unmount = module.unmountSpaceBar;
      })
      .catch(() => { /* offline or blocked: the app's own header still leads home */ });
    return () => {
      left = true;
      if (bar && unmount) unmount(bar);
    };
  }, [app]);
}
