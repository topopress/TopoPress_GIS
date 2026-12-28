# TopoPress GIS — Companion GitHub Pages Web Viewer

This standalone subproject is automatically published to GitHub Pages via `.github/workflows/deploy-viewer.yml`.

## Loading a Dropbox Project Manifest
1. In **TopoPress GIS**, choose **Export -> Save Project for Web** and save a `.topopress.json` manifest.
2. Upload the file to Dropbox and copy its share link (`...?dl=0`).
3. Paste the link into the viewer or append `?manifest=<encoded_dropbox_url>` to your GitHub Pages URL.
4. The viewer automatically normalizes `www.dropbox.com` + `dl=0` into `dl.dropboxusercontent.com` + `raw=1` and displays CORS/HTTP diagnostics if access is restricted.
