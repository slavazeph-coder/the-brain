"""Local Cesium 3D Tiles viewer for an explicitly selected, checked export."""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import mimetypes
from pathlib import Path
from urllib.parse import urlparse, unquote
from .city import tile_inventory
from .contracts import require

HTML="""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BrainSNN Native City</title><link rel="stylesheet" href="/cesium/Widgets/widgets.css"><link rel="stylesheet" href="/viewer.css">
<script src="/cesium/Cesium.js"></script><script src="/viewer.js" defer></script></head>
<body><header><strong>BrainSNN · Native City</strong> <span id="status" role="status">Loading local 3D Tiles…</span><button id="fit">Fit city</button></header>
<main id="city" aria-label="Local CityGML 3D Tiles view"></main><aside>Reference geometry · no live map, external basemap, sensor or as-built validation.</aside></body></html>"""
CSS="""*{box-sizing:border-box}body{margin:0;color:#e7edf4;background:#101822;font:15px system-ui}header{min-height:60px;padding:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}#city{height:calc(100vh - 110px);min-height:220px}aside{padding:10px;font-size:13px;color:#b9c7d7}button{background:#273e54;color:inherit;border:1px solid #536b80;border-radius:6px;padding:8px}#status{font-size:13px}"""
JS="""'use strict';
(async()=>{
  const status=document.getElementById('status');
  let viewer,tiles;
  try{
    window.CESIUM_BASE_URL='/cesium/';
    // No ion key or default imagery, terrain, geocoder, external sky textures.
    Cesium.Ion.defaultAccessToken='';
    viewer=new Cesium.Viewer('city',{baseLayer:false,globe:false,skyBox:false,skyAtmosphere:false,
      geocoder:false,animation:false,timeline:false,baseLayerPicker:false,homeButton:false,
      navigationHelpButton:false,sceneModePicker:false,fullscreenButton:false,infoBox:false,
      selectionIndicator:false,scene3DOnly:true,requestRenderMode:true});
    viewer.scene.backgroundColor=Cesium.Color.fromCssColorString('#172533');
    tiles=await Cesium.Cesium3DTileset.fromUrl('/tiles/tileset.json');
    viewer.scene.primitives.add(tiles);
    let loaded=0;
    tiles.tileLoad.addEventListener(()=>{loaded++;status.textContent='Local 3D Tiles loaded ('+loaded+' content loads)';document.body.dataset.tilesLoaded=String(loaded);viewer.scene.requestRender();});
    tiles.tileFailed.addEventListener(()=>{status.textContent='Tile load failed';document.body.dataset.tileError='true';});
    const fit=()=>viewer.zoomTo(tiles,new Cesium.HeadingPitchRange(0,-.6,Math.max(10,tiles.boundingSphere.radius*2.8)));
    document.getElementById('fit').onclick=fit;
    await fit();viewer.scene.requestRender();
    if(!loaded)status.textContent='Tileset ready; loading local tile content…';
    document.body.dataset.viewerReady='true';
    window.addEventListener('pagehide',()=>viewer&&!viewer.isDestroyed()&&viewer.destroy(),{once:true});
  }catch(e){status.textContent='Local Cesium view failed: '+String(e.message||e);document.body.dataset.tileError='true';}
})();
"""


def make_server(tiles_dir, cesium_dir, port=8770):
    tiles=Path(tiles_dir).resolve(strict=True)
    inv=tile_inventory(tiles)
    cesium=Path(cesium_dir).resolve(strict=True)
    require((cesium/"Cesium.js").is_file() and (cesium/"Widgets/widgets.css").is_file(),"Use a local installed Cesium Build/Cesium directory")
    allowed={"tileset.json",*inv["contents"]}
    require(type(port) is int and (port==0 or 1024<=port<=65535),"Invalid port")

    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*_):pass
        def do_GET(self):
            if self.headers.get("Host","") not in (f"127.0.0.1:{self.server.server_port}",f"localhost:{self.server.server_port}"):
                self.send_error(403);return
            p=unquote(urlparse(self.path).path)
            if p in ("/","/viewer.css","/viewer.js"):
                content,mime={"/":(HTML,"text/html; charset=utf-8"),"/viewer.css":(CSS,"text/css"),"/viewer.js":(JS,"application/javascript")}[p]
                self.send_bytes(content.encode(),mime);return
            if p.startswith("/tiles/"):
                name=p.removeprefix("/tiles/")
                if name not in allowed:self.send_error(404);return
                root=tiles
            elif p.startswith("/cesium/"):
                name=p.removeprefix("/cesium/");root=cesium
            else:self.send_error(404);return
            try:
                require(name and "\\" not in name and all(part not in (".","..","") for part in name.split("/")),"Unsafe path")
                path=root/name
                require(path.resolve().is_relative_to(root) and path.is_file() and not path.is_symlink() and path.stat().st_size<=256*1024**2,"Missing or invalid asset")
                data=path.read_bytes()
                if root==tiles:
                    from .contracts import digest
                    expected=inv["tileset"] if name=="tileset.json" else inv["contents"][name]
                    require(len(data)==expected["bytes"] and digest(data)==expected["sha256"],"Tile changed after verification")
                self.send_bytes(data,mimetypes.guess_type(path.name)[0] or "application/octet-stream")
            except (OSError,ValueError):self.send_error(404)

        def send_bytes(self,data,mime):
            self.send_response(200);self.send_header("Content-Type",mime);self.send_header("Content-Length",str(len(data)))
            self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Content-Security-Policy","default-src 'self' blob: data:; script-src 'self' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'")
            self.end_headers();self.wfile.write(data)
    return ThreadingHTTPServer(("127.0.0.1",port),Handler)


def serve(tiles_dir, cesium_dir, port):
    server=make_server(tiles_dir,cesium_dir,port)
    print(f"Local city viewer: http://127.0.0.1:{server.server_port}/",flush=True)
    try:server.serve_forever()
    finally:server.server_close()
