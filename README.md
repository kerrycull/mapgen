# Mapgen

Paste a Google Maps pin and render a 4K satellite zoom: a hold on the globe, country, or region, a fast whoosh into the local area, then a slow zoom with a spotlight.

The video has no logo and no watermark. The moving shot stays on NASA for the globe and one Copernicus satellite photograph after that, so the zoom does not flip between different aerial surveys. Paste the credit lines shown in the app into the video description. The close view is limited to about 10 m per pixel, which is the sharpest worldwide photograph that can play as a continuous zoom.

## Setup

- Node 20+
- ffmpeg (`brew install ffmpeg`)

```bash
npm install
npm run dev
```

Open http://127.0.0.1:5173. The first globe render downloads the NASA image into `data/` and reuses it.
